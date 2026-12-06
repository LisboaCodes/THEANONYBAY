// Ferramenta do dono da rede.
//   npm run admin -- keygen [--out caminho/admin-key.json]
//       Gera a chave de ADMIN, cifrada com uma senha sua. Guarde o arquivo num pendrive.
//   npm run admin -- certify-node --key <admin-key.json> [--pubkey <chave do nó>] [--name aws-1] [--url https://...]
//       Autoriza um super nó (por padrão, este). Sem isso o nó não é reconhecido pela rede.
//   npm run admin -- revoke-node --key <admin-key.json> --pubkey <chave do nó>
//   npm run admin -- show
// A senha pode vir de ADMIN_PASSPHRASE (útil em scripts); senão é perguntada no terminal.
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { decryptIdentity, encryptIdentity, generateIdentity, signEvent } from '../../shared/p2p/events.js'
import { readConfig, writeConfig, configuredAdminPubkey } from './config.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const desktopConfigFile = path.join(root, 'desktop', 'anonybay.config.json')

const args = process.argv.slice(2)
const command = args[0]
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback
}

function ask (question, { hidden = false } = {}) {
  if (hidden && process.env.ADMIN_PASSPHRASE) return Promise.resolve(process.env.ADMIN_PASSPHRASE)
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    if (hidden) {
      // Não ecoa a senha digitada
      rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); else rl.output.write('*') }
    }
    rl.question(question, answer => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(answer) })
  })
}

async function loadAdmin () {
  const file = opt('key')
  if (!file) throw new Error('Informe o arquivo da chave: --key E:/admin-key.json')
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  return decryptIdentity(data, await ask('Senha da chave de admin: ', { hidden: true }))
}

/** Entrega o evento ao nó rodando (para ele já aplicar) ou grava direto no banco local. */
async function deliver (event, url) {
  try {
    const res = await fetch(`${url}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(5000)
    })
    if (res.ok) return `entregue ao nó em ${url}`
  } catch {}
  const { store } = await import('./p2p.js')
  store.add(event)
  return 'gravado no banco local (o nó aplica ao iniciar)'
}

function updateDesktopConfig (patch) {
  let current = {}
  try { current = JSON.parse(fs.readFileSync(desktopConfigFile, 'utf8')) } catch {}
  fs.writeFileSync(desktopConfigFile, JSON.stringify({ ...current, ...patch }, null, 2) + '\n')
}

const localNodePubkey = () => {
  try { return JSON.parse(fs.readFileSync(fileURLToPath(new URL('../data/server-key.json', import.meta.url)), 'utf8')).publicKey } catch { return null }
}

const commands = {
  async keygen () {
    const out = path.resolve(opt('out', path.join(root, 'admin-key.json')))
    if (fs.existsSync(out)) throw new Error(`${out} já existe. Não vou sobrescrever uma chave de admin.`)
    const pass = await ask('Crie uma senha forte para a chave de admin: ', { hidden: true })
    if (pass.length < 10) throw new Error('Use pelo menos 10 caracteres.')
    if (!process.env.ADMIN_PASSPHRASE && pass !== await ask('Repita a senha: ', { hidden: true })) throw new Error('As senhas não conferem.')
    const identity = generateIdentity()
    fs.writeFileSync(out, JSON.stringify(encryptIdentity(identity, pass), null, 2))
    writeConfig({ adminPubkey: identity.publicKey })
    updateDesktopConfig({ adminPubkey: identity.publicKey })
    console.log(`\nChave de admin criada: ${out}`)
    console.log(`Chave pública (raiz de confiança): ${identity.publicKey}`)
    console.log('\nPróximos passos:')
    console.log('  1. Copie esse arquivo para um pendrive e apague-o deste computador.')
    console.log('  2. Reinicie o servidor e rode: npm run admin -- certify-node --key <pendrive>/admin-key.json')
    console.log('  Sem a senha o arquivo é inútil; sem o arquivo ninguém administra a rede. Não perca nenhum dos dois.')
  },

  async 'certify-node' () {
    const admin = await loadAdmin()
    if (admin.publicKey !== configuredAdminPubkey()) console.warn('Aviso: esta chave não é a configurada em data/config.json.')
    const pubkey = opt('pubkey', localNodePubkey())
    if (!pubkey) throw new Error('Não achei a chave deste nó. Inicie o servidor uma vez ou passe --pubkey.')
    const url = opt('url', process.env.PUBLIC_URL || 'http://127.0.0.1:4000').replace(/\/$/, '')
    const name = opt('name', 'node-local')
    const event = signEvent(admin, 'cert', { pubkey, username: name, role: 'node', url })
    console.log(`Super nó "${name}" (${pubkey.slice(0, 12)}…) autorizado em ${url}: ${await deliver(event, url)}`)
    const nodes = new Set([...(readConfig().nodes || []), url])
    updateDesktopConfig({ nodes: [...nodes] })
    writeConfig({ nodes: [...nodes] })
  },

  async 'revoke-node' () {
    const admin = await loadAdmin()
    const pubkey = opt('pubkey')
    if (!pubkey) throw new Error('Informe --pubkey do nó a revogar.')
    const url = opt('url', process.env.PUBLIC_URL || 'http://127.0.0.1:4000')
    const event = signEvent(admin, 'cert', { pubkey, username: opt('name', 'revogado'), role: 'revoked' })
    console.log(`Nó ${pubkey.slice(0, 12)}… revogado: ${await deliver(event, url)}`)
  },

  // Reconstrói este nó a partir de um espelho (quando todos os super nós caíram) ou de um arquivo
  //   npm run admin -- restore --from s3|firebase|arquivo [--file backup.json.gz]
  async restore () {
    const { mirrors, restoreSnapshot } = await import('./backup.js')
    const from = opt('from', 'arquivo')
    let gz
    if (from === 'arquivo') {
      const file = opt('file')
      if (!file) throw new Error('Informe --file caminho/backup.json.gz')
      gz = fs.readFileSync(file)
    } else {
      if (!mirrors[from]?.enabled()) throw new Error(`Espelho "${from}" não configurado (veja as variáveis em .env.example).`)
      gz = await mirrors[from].download()
    }
    const passphrase = process.env.BACKUP_KEY || await ask('BACKUP_KEY (senha dos backups): ', { hidden: true })
    const result = restoreSnapshot(gz, { passphrase })
    console.log(`Backup de ${new Date(result.createdAt * 1000).toLocaleString('pt-BR')} restaurado: ${result.events} eventos novos, ${result.users} contas.`)
  },

  async backup () {
    const { backupNow } = await import('./backup.js')
    const results = await backupNow()
    if (!results.length) console.log('Nenhum espelho configurado (S3_* ou FIREBASE_*).')
    for (const r of results) console.log(`${r.mirror}: ${r.ok ? `ok (${(r.bytes / 1024).toFixed(0)} KB)` : r.error}`)
  },

  async show () {
    console.log('Chave de admin configurada:', configuredAdminPubkey() || '(nenhuma — modo desenvolvimento)')
    console.log('Chave deste nó:', localNodePubkey() || '(ainda não gerada)')
  }
}

const run = commands[command]
if (!run) {
  console.log('Comandos: keygen | certify-node | revoke-node | backup | restore | show')
  process.exit(1)
}
run().then(() => process.exit(0)).catch(err => { console.error('Erro:', err.message); process.exit(1) })
