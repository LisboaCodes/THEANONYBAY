// Espelhos de backup: além dos super nós, a rede inteira é copiada periodicamente para
// armazenamentos externos. Se todos os nós caírem, um nó novo se reconstrói a partir de um espelho.
//
//   S3 (AWS S3, DigitalOcean Spaces, Magalu Cloud, Oracle Object Storage, Cloudflare R2…)
//     S3_ENDPOINT=https://s3.amazonaws.com  S3_REGION=us-east-1  S3_BUCKET=anonybay
//     S3_ACCESS_KEY=…  S3_SECRET_KEY=…  [S3_PATH_STYLE=false para virtual-host]
//   Firebase Realtime Database
//     FIREBASE_DB_URL=https://seu-projeto-default-rtdb.firebaseio.com  FIREBASE_DB_SECRET=…
//   BACKUP_KEY=senha longa  (cifra a parte privada; sem ela o backup só traz o catálogo público)
//   BACKUP_INTERVAL_MIN=60
//
// O snapshot tem: eventos públicos (já são assinados, não precisam de sigilo) + dados privados
// (contas, e-mails, senhas, passkeys, ratio, denúncias, .torrent, capas) cifrados com AES-256-GCM.
import fs from 'node:fs'
import path from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync } from 'node:crypto'
import { db, torrentsDir, coversDir } from './db.js'
import { serverIdentity, store } from './p2p.js'
import { exportChanges, importChanges } from './nodesync.js'

const env = process.env
const now = () => Math.floor(Date.now() / 1000)

// ---------- Cifra da parte privada ----------

function encrypt (buf, passphrase) {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = scryptSync(passphrase, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(buf), cipher.final()])
  return { salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }
}

function decrypt (box, passphrase) {
  const key = scryptSync(passphrase, Buffer.from(box.salt, 'base64'), 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'))
  decipher.setAuthTag(Buffer.from(box.tag, 'base64'))
  try {
    return Buffer.concat([decipher.update(Buffer.from(box.data, 'base64')), decipher.final()])
  } catch {
    throw new Error('BACKUP_KEY incorreta: não foi possível abrir a parte privada do backup.')
  }
}

// ---------- Snapshot ----------

export function createSnapshot () {
  const publicEvents = db.prepare('SELECT json FROM events ORDER BY created_at').all().map(r => JSON.parse(r.json))
  let privateBox = null
  if (env.BACKUP_KEY) {
    const priv = exportChanges(0)
    const files = {}
    for (const [kind, dir] of [['torrents', torrentsDir], ['covers', coversDir]]) {
      files[kind] = Object.fromEntries((priv.files[kind] || []).map(name => [name, fs.readFileSync(path.join(dir, name)).toString('base64')]))
    }
    privateBox = encrypt(Buffer.from(JSON.stringify({ ...priv, fileData: files })), env.BACKUP_KEY)
  }
  const snapshot = { format: 'theanonybay-backup', version: 1, createdAt: now(), node: serverIdentity.publicKey, publicEvents, private: privateBox }
  return gzipSync(Buffer.from(JSON.stringify(snapshot)))
}

export function restoreSnapshot (gz, { passphrase = env.BACKUP_KEY } = {}) {
  const snapshot = JSON.parse(gunzipSync(gz).toString())
  if (snapshot.format !== 'theanonybay-backup') throw new Error('Arquivo não é um backup do TheAnonyBay.')
  let events = 0
  // Certificados e bans primeiro, para a confiança já estar montada quando o resto entrar
  const order = { cert: 0, ban: 1, post: 2 }
  for (const e of snapshot.publicEvents.sort((a, b) => (order[a.kind] ?? 3) - (order[b.kind] ?? 3) || a.created_at - b.created_at)) {
    if (store.add(e)) events++
  }
  let users = 0
  if (snapshot.private) {
    if (!passphrase) throw new Error('Defina BACKUP_KEY para restaurar a parte privada (contas, e-mails, ratio).')
    const priv = JSON.parse(decrypt(snapshot.private, passphrase).toString())
    importChanges(priv)
    for (const [kind, dir] of [['torrents', torrentsDir], ['covers', coversDir]]) {
      for (const [name, b64] of Object.entries(priv.fileData?.[kind] || {})) {
        if (/^[a-f0-9]{24,40}\.(torrent|png|jpg|webp)$/.test(name)) fs.writeFileSync(path.join(dir, name), Buffer.from(b64, 'base64'))
      }
    }
    for (const { infohash } of db.prepare('SELECT infohash FROM torrents WHERE has_file = 0').all()) {
      if (fs.existsSync(path.join(torrentsDir, `${infohash}.torrent`))) db.prepare('UPDATE torrents SET has_file = 1 WHERE infohash = ?').run(infohash)
    }
    users = priv.users.length
  }
  return { createdAt: snapshot.createdAt, events, users }
}

// ---------- Espelho S3 (assinatura AWS SigV4, sem SDK) ----------

const sha256hex = (data) => createHash('sha256').update(data).digest('hex')
const hmac = (key, data) => createHmac('sha256', key).update(data).digest()

function s3Request (method, key, body = null) {
  const endpoint = new URL(env.S3_ENDPOINT)
  const pathStyle = env.S3_PATH_STYLE !== 'false'
  const host = pathStyle ? endpoint.host : `${env.S3_BUCKET}.${endpoint.host}`
  const encodedKey = key.split('/').map(encodeURIComponent).join('/')
  const canonicalPath = pathStyle ? `/${env.S3_BUCKET}/${encodedKey}` : `/${encodedKey}`
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '')
  const date = amzDate.slice(0, 8)
  const region = env.S3_REGION || 'us-east-1'
  const payloadHash = sha256hex(body || '')
  const headers = { host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate }
  const names = Object.keys(headers).sort()
  const signedHeaders = names.join(';')
  const canonicalHeaders = names.map(h => `${h}:${headers[h]}\n`).join('')
  // Método, caminho, query (vazia), cabeçalhos canônicos (terminam em \n), cabeçalhos assinados, hash do corpo
  const canonical = `${method}\n${canonicalPath}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`
  const scope = `${date}/${region}/s3/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonical)].join('\n')
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${env.S3_SECRET_KEY}`, date), region), 's3'), 'aws4_request')
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex')
  return fetch(`${endpoint.protocol}//${host}${canonicalPath}`, {
    method,
    body,
    headers: {
      ...headers,
      authorization: `AWS4-HMAC-SHA256 Credential=${env.S3_ACCESS_KEY}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
    },
    signal: AbortSignal.timeout(120_000)
  })
}

// ---------- Espelho Firebase Realtime Database (REST) ----------
// Strings no RTDB têm limite de 10 MB, então o backup vai em pedaços.

const FIREBASE_CHUNK = 4 * 1024 * 1024
const firebaseUrl = (p) => `${env.FIREBASE_DB_URL.replace(/\/$/, '')}/anonybay/${p}.json?auth=${encodeURIComponent(env.FIREBASE_DB_SECRET)}`

async function firebasePut (p, value) {
  const res = await fetch(firebaseUrl(p), { method: 'PUT', body: JSON.stringify(value), headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(120_000) })
  if (!res.ok) throw new Error(`Firebase respondeu ${res.status}`)
}

// ---------- Destinos configurados ----------

export const mirrors = {
  s3: {
    enabled: () => !!(env.S3_ENDPOINT && env.S3_BUCKET && env.S3_ACCESS_KEY && env.S3_SECRET_KEY),
    async upload (gz) {
      for (const key of ['backups/latest.json.gz', `backups/${new Date().toISOString().slice(0, 10)}.json.gz`]) {
        const res = await s3Request('PUT', key, gz)
        if (!res.ok) throw new Error(`S3 respondeu ${res.status}: ${(await res.text()).slice(0, 200)}`)
      }
    },
    async download () {
      const res = await s3Request('GET', 'backups/latest.json.gz')
      if (!res.ok) throw new Error(`S3 respondeu ${res.status}`)
      return Buffer.from(await res.arrayBuffer())
    }
  },
  firebase: {
    enabled: () => !!(env.FIREBASE_DB_URL && env.FIREBASE_DB_SECRET),
    async upload (gz) {
      const b64 = gz.toString('base64')
      const chunks = []
      for (let i = 0; i < b64.length; i += FIREBASE_CHUNK) chunks.push(b64.slice(i, i + FIREBASE_CHUNK))
      for (let i = 0; i < chunks.length; i++) await firebasePut(`backup/chunks/${i}`, chunks[i])
      await firebasePut('backup/meta', { createdAt: now(), node: serverIdentity.publicKey, chunks: chunks.length })
    },
    async download () {
      const meta = await (await fetch(firebaseUrl('backup/meta'))).json()
      if (!meta?.chunks) throw new Error('Nenhum backup no Firebase.')
      let b64 = ''
      for (let i = 0; i < meta.chunks; i++) b64 += await (await fetch(firebaseUrl(`backup/chunks/${i}`))).json()
      return Buffer.from(b64, 'base64')
    }
  }
}

export async function backupNow () {
  const active = Object.entries(mirrors).filter(([, m]) => m.enabled())
  if (!active.length) return []
  const gz = createSnapshot()
  const results = []
  for (const [name, mirror] of active) {
    try {
      await mirror.upload(gz)
      results.push({ mirror: name, ok: true, bytes: gz.length })
    } catch (err) {
      results.push({ mirror: name, ok: false, error: err.message })
    }
  }
  return results
}

export function startBackups () {
  const active = Object.entries(mirrors).filter(([, m]) => m.enabled()).map(([n]) => n)
  if (!active.length) return
  if (!env.BACKUP_KEY) console.warn('[backup] BACKUP_KEY não definida: os espelhos recebem só o catálogo público.')
  console.log(`[backup] espelhos ativos: ${active.join(', ')}`)
  const minutes = Math.max(5, Number(env.BACKUP_INTERVAL_MIN) || 60)
  const run = () => backupNow().then(rs => rs.forEach(r => r.ok
    ? console.log(`[backup] ${r.mirror}: ${(r.bytes / 1024).toFixed(0)} KB enviados`)
    : console.warn(`[backup] ${r.mirror}: ${r.error}`)))
  setTimeout(run, 30_000)
  setInterval(run, minutes * 60_000).unref()
}
