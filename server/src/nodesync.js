// Replicação dos dados PRIVADOS entre super nós (contas, e-mails, senhas, passkeys, estatísticas,
// denúncias, arquivos .torrent e capas). Nunca vai para os apps dos usuários: só para nós que o
// admin certificou. Cada nó puxa dos outros periodicamente; "o mais recente vence" por registro,
// e os contadores de ratio são somados por nó de origem (nada se perde se dois nós recebem upload).
import fs from 'node:fs'
import path from 'node:path'
import { db, torrentsDir, coversDir } from './db.js'
import { readConfig, writeConfig } from './config.js'
import { serverIdentity, trust } from './p2p.js'
import { NODE_PREFIX, signText, verifyText } from '../../shared/p2p/events.js'

const SYNC_INTERVAL_MS = 60_000
const MAX_CLOCK_SKEW_S = 300
const now = () => Math.floor(Date.now() / 1000)
// node:sqlite recusa parâmetros nomeados que o SQL não usa: passa só os campos certos
const pick = (obj, keys) => Object.fromEntries(keys.map(k => [k, obj[k] ?? null]))
const USER_FIELDS = ['username', 'password_hash', 'passkey', 'email', 'role', 'banned', 'bio', 'bio_updated', 'created_at', 'updated_at']
const FILE_DIRS = { torrents: torrentsDir, covers: coversDir }
const FILE_NAME_RE = { torrents: /^[a-f0-9]{40}\.torrent$/, covers: /^[a-f0-9]{24}\.(png|jpg|webp)$/ }

// ---------- Autenticação nó ↔ nó ----------

function signRequest (method, pathWithQuery) {
  const ts = now()
  return {
    'x-node-key': serverIdentity.publicKey,
    'x-node-ts': String(ts),
    'x-node-sig': signText(serverIdentity, `${NODE_PREFIX}${method}:${pathWithQuery}:${ts}`)
  }
}

/** preHandler do Fastify: só super nós certificados pelo admin acessam as rotas /node/*. */
export async function requireNode (req, reply) {
  const key = req.headers['x-node-key']
  const ts = Number(req.headers['x-node-ts'])
  const sig = req.headers['x-node-sig']
  const fresh = Math.abs(now() - ts) <= MAX_CLOCK_SKEW_S
  if (!key || !fresh || !verifyText(key, `${NODE_PREFIX}${req.method}:${req.url}:${ts}`, sig || '')) {
    return reply.code(401).send({ error: 'Assinatura de nó inválida.' })
  }
  if (!trust.isNode(key) || key === serverIdentity.publicKey) {
    return reply.code(403).send({ error: 'Este nó não foi autorizado pelo admin.' })
  }
}

// ---------- Contadores por origem ----------

/** Soma um delta nos contadores deste nó e recalcula o total do usuário. */
export function addStats (username, { uploaded = 0, downloaded = 0, seedSeconds = 0 }) {
  db.prepare(`
    INSERT INTO stats_origin (username, origin, uploaded, downloaded, seed_seconds, updated_at)
    VALUES (:u, :o, :up, :down, :secs, :now)
    ON CONFLICT (username, origin) DO UPDATE SET uploaded = uploaded + :up, downloaded = downloaded + :down,
      seed_seconds = seed_seconds + :secs, updated_at = :now`)
    .run({ u: username, o: serverIdentity.publicKey, up: uploaded, down: downloaded, secs: seedSeconds, now: now() })
  recomputeTotals(username)
}

function recomputeTotals (username) {
  db.prepare(`UPDATE users SET
      uploaded = (SELECT COALESCE(SUM(uploaded), 0) FROM stats_origin WHERE username = :u),
      downloaded = (SELECT COALESCE(SUM(downloaded), 0) FROM stats_origin WHERE username = :u),
      seed_seconds = (SELECT COALESCE(SUM(seed_seconds), 0) FROM stats_origin WHERE username = :u)
    WHERE username = :u`).run({ u: username })
}

/** Na primeira execução, os totais que já existiam passam a contar como deste nó. */
function migrateLegacyTotals () {
  if (db.prepare('SELECT 1 FROM stats_origin LIMIT 1').get()) return
  db.prepare(`INSERT INTO stats_origin (username, origin, uploaded, downloaded, seed_seconds, updated_at)
    SELECT username, ?, uploaded, downloaded, seed_seconds, ? FROM users WHERE uploaded > 0 OR downloaded > 0 OR seed_seconds > 0`)
    .run(serverIdentity.publicKey, now())
}

// ---------- O que este nó entrega aos outros ----------

export function exportChanges (since) {
  const users = db.prepare(`SELECT username, password_hash, passkey, email, role, banned, bio, bio_updated, created_at, updated_at
    FROM users WHERE updated_at > ?`).all(since)
  const keys = db.prepare('SELECT k.pubkey, u.username FROM user_keys k JOIN users u ON u.id = k.user_id').all()
  const stats = db.prepare('SELECT * FROM stats_origin WHERE updated_at > ?').all(since)
  const reports = db.prepare(`SELECT r.uid, r.infohash, u.username AS reporter, r.reason, r.kind, r.priority, r.resolved, r.created_at, r.updated_at
    FROM reports r JOIN users u ON u.id = r.user_id WHERE r.updated_at > ?`).all(since)
  const files = Object.fromEntries(Object.entries(FILE_DIRS).map(([kind, dir]) =>
    [kind, fs.readdirSync(dir).filter(name => FILE_NAME_RE[kind].test(name))]))
  return { now: now(), users, keys, stats, reports, files }
}

export function readSyncFile (kind, name) {
  if (!FILE_DIRS[kind] || !FILE_NAME_RE[kind].test(name)) return null
  const file = path.join(FILE_DIRS[kind], name)
  return fs.existsSync(file) ? fs.readFileSync(file) : null
}

// ---------- Aplicar o que veio de outro nó ----------

export function importChanges (data) {
  const touched = new Set()
  db.exec('BEGIN')
  try {
    for (const u of data.users || []) {
      const local = db.prepare('SELECT id, updated_at, created_at FROM users WHERE username = ?').get(u.username)
      if (!local) {
        db.prepare(`INSERT INTO users (username, password_hash, passkey, email, role, banned, bio, bio_updated, created_at, updated_at)
          VALUES (:username, :password_hash, :passkey, :email, :role, :banned, :bio, :bio_updated, :created_at, :updated_at)`)
          .run(pick(u, USER_FIELDS))
      } else {
        // A mesma conta tem o mesmo created_at em todos os nós. Datas diferentes = o mesmo nome foi
        // criado em dois nós durante uma queda: vale a conta mais antiga.
        const sameAccount = u.created_at === local.created_at
        if (sameAccount ? u.updated_at <= local.updated_at : u.created_at > local.created_at) continue
        if (!sameAccount) db.prepare('UPDATE users SET created_at = ? WHERE id = ?').run(u.created_at, local.id)
        db.prepare(`UPDATE users SET password_hash = :password_hash, passkey = :passkey, email = :email, role = :role,
          banned = :banned, bio = :bio, bio_updated = :bio_updated, updated_at = :updated_at WHERE username = :username`)
          .run(pick(u, USER_FIELDS.filter(k => k !== 'created_at')))
      }
    }
    for (const k of data.keys || []) {
      const user = db.prepare('SELECT id FROM users WHERE username = ?').get(k.username)
      if (user && !db.prepare('SELECT 1 FROM user_keys WHERE pubkey = ?').get(k.pubkey)) {
        db.prepare('INSERT INTO user_keys (pubkey, user_id) VALUES (?, ?)').run(k.pubkey, user.id)
      }
    }
    for (const s of data.stats || []) {
      if (s.origin === serverIdentity.publicKey) continue // os nossos contadores só nós alteramos
      db.prepare(`INSERT INTO stats_origin (username, origin, uploaded, downloaded, seed_seconds, updated_at)
        VALUES (:username, :origin, :uploaded, :downloaded, :seed_seconds, :updated_at)
        ON CONFLICT (username, origin) DO UPDATE SET uploaded = excluded.uploaded, downloaded = excluded.downloaded,
          seed_seconds = excluded.seed_seconds, updated_at = excluded.updated_at
        WHERE excluded.updated_at > stats_origin.updated_at`).run(pick(s, ['username', 'origin', 'uploaded', 'downloaded', 'seed_seconds', 'updated_at']))
      touched.add(s.username)
    }
    for (const r of data.reports || []) {
      const reporter = db.prepare('SELECT id FROM users WHERE username = ?').get(r.reporter)
      if (!reporter || !db.prepare('SELECT 1 FROM torrents WHERE infohash = ?').get(r.infohash)) continue
      db.prepare(`INSERT INTO reports (uid, infohash, user_id, reason, kind, priority, resolved, created_at, updated_at)
        VALUES (:uid, :infohash, :user, :reason, :kind, :priority, :resolved, :created_at, :updated_at)
        ON CONFLICT (uid) DO UPDATE SET resolved = excluded.resolved, updated_at = excluded.updated_at
        WHERE excluded.updated_at > reports.updated_at`).run({ ...pick(r, ['uid', 'infohash', 'reason', 'resolved', 'created_at', 'updated_at']), kind: r.kind || 'other', priority: r.priority || 0, user: reporter.id })
    }
    for (const username of touched) recomputeTotals(username)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

// ---------- Loop de sincronização ----------

async function pullFrom (node) {
  const state = readConfig().sync || {}
  const since = state[node.pubkey] || 0
  const pathWithQuery = `/node/sync?since=${since}`
  const res = await fetch(`${node.url}${pathWithQuery}`, { headers: signRequest('GET', pathWithQuery), signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = await res.json()
  importChanges(data)

  // Arquivos que o outro nó tem e este não (.torrent personalizados e capas enviadas)
  for (const [kind, names] of Object.entries(data.files || {})) {
    for (const name of names) {
      if (!FILE_DIRS[kind] || !FILE_NAME_RE[kind].test(name) || fs.existsSync(path.join(FILE_DIRS[kind], name))) continue
      const filePath = `/node/file/${kind}/${name}`
      const file = await fetch(`${node.url}${filePath}`, { headers: signRequest('GET', filePath), signal: AbortSignal.timeout(20_000) })
      if (file.ok) fs.writeFileSync(path.join(FILE_DIRS[kind], name), Buffer.from(await file.arrayBuffer()))
      if (kind === 'torrents') db.prepare('UPDATE torrents SET has_file = 1 WHERE infohash = ?').run(name.slice(0, 40))
    }
  }
  // Pequena margem para não perder mudanças feitas no mesmo segundo
  writeConfig({ sync: { ...state, [node.pubkey]: Math.max(0, data.now - 5) } })
  return data
}

export async function syncOnce () {
  const peers = trust.nodes().filter(n => n.url && n.pubkey !== serverIdentity.publicKey)
  const results = []
  for (const node of peers) {
    try {
      const data = await pullFrom(node)
      results.push({ node: node.name, ok: true, users: data.users.length, stats: data.stats.length })
    } catch (err) {
      results.push({ node: node.name, ok: false, error: err.message })
    }
  }
  return results
}

export function startNodeSync () {
  migrateLegacyTotals()
  const run = () => syncOnce().then(results => {
    for (const r of results) if (!r.ok) console.warn(`[sync] ${r.node}: ${r.error}`)
  }).catch(() => {})
  setTimeout(run, 10_000)
  setInterval(run, SYNC_INTERVAL_MS).unref()
}
