// Nó P2P do servidor: guarda todos os eventos assinados, aplica no catálogo (SQLite)
// e participa da rede Hyperswarm como um peer sempre ligado.
import fs from 'node:fs'
import path from 'node:path'
import Hyperswarm from 'hyperswarm'
import { db, dataDir } from './db.js'
import { newPasskey } from './util.js'
import { torrentFilePath } from './tracker.js'
import { generateIdentity, signEvent, verifyEvent } from '../../shared/p2p/events.js'
import { Gossip } from '../../shared/p2p/gossip.js'
import { Trust } from '../../shared/p2p/trust.js'
import { EventRateLimiter } from '../../shared/p2p/ratelimit.js'
import { configuredAdminPubkey } from './config.js'

// ---------- Identidade deste super nó ----------

const keyFile = path.join(dataDir, 'server-key.json')
export const serverIdentity = fs.existsSync(keyFile)
  ? JSON.parse(fs.readFileSync(keyFile, 'utf8'))
  : (() => { const id = generateIdentity(); fs.writeFileSync(keyFile, JSON.stringify(id)); return id })()

// Raiz de confiança: a chave de admin (pendrive). Sem ela configurada, modo desenvolvimento:
// a chave do próprio nó faz o papel de admin.
export const devMode = !configuredAdminPubkey()
export const adminPubkey = () => configuredAdminPubkey() || serverIdentity.publicKey
export const trust = new Trust(adminPubkey)
for (const { json } of db.prepare("SELECT json FROM events WHERE kind IN ('cert', 'ban') ORDER BY created_at").all()) {
  trust.ingest(JSON.parse(json))
}

// ---------- Contas x chaves ----------

const userKeyStmt = db.prepare('SELECT user_id FROM user_keys WHERE pubkey = ?')
const userById = db.prepare('SELECT * FROM users WHERE id = ?')

/** Conta dona da chave. Chaves desconhecidas (gente só na rede P2P) ganham uma conta anon_xxxx. */
export function userForPubkey (pubkey) {
  const linked = userKeyStmt.get(pubkey)
  if (linked) return userById.get(linked.user_id)
  let username = `anon_${pubkey.slice(0, 8)}`
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) username = `anon_${pubkey.slice(0, 14)}`
  const { lastInsertRowid } = db.prepare("INSERT INTO users (username, password_hash, passkey) VALUES (?, '!', ?)")
    .run(username, newPasskey())
  db.prepare('INSERT INTO user_keys (pubkey, user_id) VALUES (?, ?)').run(pubkey, lastInsertRowid)
  return userById.get(lastInsertRowid)
}

export function linkKey (userId, pubkey) {
  db.prepare('INSERT INTO user_keys (pubkey, user_id) VALUES (?, ?) ON CONFLICT (pubkey) DO UPDATE SET user_id = excluded.user_id')
    .run(pubkey, userId)
}

/** Eventos de moderação valem do admin, de moderadores certificados e de super nós certificados. */
const isTrustedModKey = (pubkey) => trust.isMod(pubkey)

/** Aplica no banco o efeito de certificados e bans assinados pelo admin. */
function applyAuthority (e) {
  if (e.pubkey !== adminPubkey()) return
  // Certificado automático "user" emitido por este nó ao vincular uma chave nunca muda papéis
  // (em modo desenvolvimento a chave do nó é a de admin, e isso rebaixaria a conta admin).
  if (e.kind === 'cert' && e.content.role === 'user' && e.pubkey === serverIdentity.publicKey) return
  const owner = userKeyStmt.get(e.kind === 'cert' ? e.content.pubkey : e.content.target)
  if (!owner) return
  if (e.kind === 'cert' && ['user', 'mod', 'admin', 'revoked'].includes(e.content.role)) {
    const role = e.content.role === 'revoked' ? 'user' : e.content.role
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, owner.user_id)
  } else if (e.kind === 'ban') {
    db.prepare('UPDATE users SET banned = ? WHERE id = ?').run(e.content.active ? 1 : 0, owner.user_id)
  }
}

// ---------- Aplicação dos eventos no catálogo ----------

const applyMeta = (m = {}) => ({
  tmdb_id: m.tmdb_id ?? null,
  tmdb_type: m.tmdb_type ?? null,
  year: m.year ?? null,
  overview: m.overview ?? null,
  genres: m.genres ?? null,
  runtime: m.runtime ?? null,
  tmdb_rating: m.tmdb_rating ?? null,
  poster_url: m.poster_url ?? null,
  backdrop_url: m.backdrop_url ?? null
})

const appliers = {
  post (e, user) {
    const c = e.content
    // O primeiro post de um infohash vale; edições depois disso só pela moderação
    if (db.prepare('SELECT 1 FROM torrents WHERE infohash = ?').get(c.infohash)) return
    db.prepare(`
      INSERT INTO torrents (infohash, magnet, title, description, category, size, has_file, files_json, trackers_json, uploader_id,
        created_at, tmdb_id, tmdb_type, year, overview, genres, runtime, tmdb_rating, poster_url, backdrop_url)
      VALUES (:infohash, :magnet, :title, :description, :category, :size, :has_file, :files_json, :trackers_json, :uploader_id,
        datetime(:created_at, 'unixepoch'), :tmdb_id, :tmdb_type, :year, :overview, :genres, :runtime, :tmdb_rating, :poster_url, :backdrop_url)`).run({
      infohash: c.infohash,
      magnet: c.magnet,
      title: c.title.trim(),
      description: c.description || '',
      category: c.category,
      size: c.size ?? null,
      has_file: fs.existsSync(torrentFilePath(c.infohash)) ? 1 : 0,
      files_json: c.files ? JSON.stringify(c.files) : null,
      trackers_json: JSON.stringify(c.trackers || []),
      uploader_id: user.id,
      created_at: Math.min(e.created_at, Math.floor(Date.now() / 1000)),
      ...applyMeta(c.meta)
    })
    // Pela rede, comentários/votos/moderação podem ter chegado antes do post: aplica agora
    const pending = db.prepare(`SELECT json FROM events WHERE kind IN ('comment', 'vote', 'rating', 'mod')
      AND json LIKE ? ORDER BY created_at`).all(`%"target":"${c.infohash}"%`)
    for (const { json } of pending) {
      const p = JSON.parse(json)
      appliers[p.kind](p, p.kind === 'mod' ? null : userForPubkey(p.pubkey))
    }
  },

  comment (e, user) {
    const c = e.content
    db.prepare(`INSERT OR IGNORE INTO comments (event_id, infohash, user_id, body, video_time, created_at)
      SELECT ?, ?, ?, ?, ?, datetime(?, 'unixepoch') WHERE EXISTS (SELECT 1 FROM torrents WHERE infohash = ?)`)
      .run(e.id, c.target, user.id, c.body.trim(), c.videoTime ?? null, e.created_at, c.target)
  },

  vote (e, user) {
    db.prepare(`INSERT INTO votes (infohash, user_id, value, created_at)
      SELECT :ih, :user, :value, :at WHERE EXISTS (SELECT 1 FROM torrents WHERE infohash = :ih)
      ON CONFLICT (infohash, user_id) DO UPDATE SET value = excluded.value, created_at = excluded.created_at
      WHERE excluded.created_at >= votes.created_at`).run({ ih: e.content.target, user: user.id, value: e.content.value, at: e.created_at })
  },

  rating (e, user) {
    db.prepare(`INSERT INTO ratings (infohash, user_id, score, created_at)
      SELECT :ih, :user, :score, :at WHERE EXISTS (SELECT 1 FROM torrents WHERE infohash = :ih)
      ON CONFLICT (infohash, user_id) DO UPDATE SET score = excluded.score, created_at = excluded.created_at
      WHERE excluded.created_at >= ratings.created_at`).run({ ih: e.content.target, user: user.id, score: e.content.score, at: e.created_at })
  },

  profile (e, user) {
    db.prepare('UPDATE users SET bio = ?, bio_updated = ? WHERE id = ? AND bio_updated <= ?')
      .run(e.content.bio || '', e.created_at, user.id, e.created_at)
  },

  mod (e) {
    if (isTrustedModKey(e.pubkey)) applyModContent(e.content)
  },

  // Certificados e bans: entram na cadeia de confiança; os do admin também mudam papéis/ban no banco
  cert (e) { trust.ingest(e); applyAuthority(e) },
  ban (e) { trust.ingest(e); applyAuthority(e) }
}

/** Efeito de uma ação de moderação no catálogo local (ocultar, restaurar, editar). */
function applyModContent ({ target, action, changes }) {
  if (action === 'hide' || action === 'unhide') {
    db.prepare('UPDATE torrents SET hidden = ? WHERE infohash = ?').run(action === 'hide' ? 1 : 0, target)
    if (action === 'hide') db.prepare('UPDATE reports SET resolved = 1 WHERE infohash = ?').run(target)
    return
  }
  const fields = {}
  if (changes.title) fields.title = changes.title.trim()
  if (changes.description != null) fields.description = changes.description
  if (changes.category) fields.category = changes.category
  if (changes.meta) Object.assign(fields, Object.fromEntries(Object.entries(applyMeta(changes.meta)).filter(([k]) => k in changes.meta)))
  const keys = Object.keys(fields)
  if (keys.length) db.prepare(`UPDATE torrents SET ${keys.map(k => `${k} = :${k}`).join(', ')} WHERE infohash = :target`).run({ ...fields, target })
}

const AUTHORITY_KINDS = new Set(['mod', 'cert', 'ban'])

// ---------- Store usado pelo gossip ----------

const hasStmt = db.prepare('SELECT 1 FROM events WHERE id = ?')
const getStmt = db.prepare('SELECT json FROM events WHERE id = ?')
const insertStmt = db.prepare('INSERT OR IGNORE INTO events (id, pubkey, kind, created_at, json) VALUES (?, ?, ?, ?, ?)')

const limiter = new EventRateLimiter()

export const store = {
  has: (id) => !!hasStmt.get(id),
  get: (id) => { const row = getStmt.get(id); return row && JSON.parse(row.json) },
  ids: () => db.prepare('SELECT id FROM events ORDER BY created_at').all().map(r => r.id),
  count: () => db.prepare('SELECT COUNT(*) AS n FROM events').get().n,
  add (e) {
    if (!e?.id || hasStmt.get(e.id) || !verifyEvent(e)) return false
    if (trust.isBanned(e.pubkey)) return false // banidos pelo admin não publicam mais nada
    if (!trust.isMod(e.pubkey) && !limiter.allow(e)) return false // anti-spam
    db.exec('BEGIN')
    try {
      insertStmt.run(e.id, e.pubkey, e.kind, e.created_at, JSON.stringify(e))
      // Eventos de autoridade não criam conta para chaves desconhecidas (a confiança é checada no applier)
      appliers[e.kind](e, AUTHORITY_KINDS.has(e.kind) ? null : userForPubkey(e.pubkey))
      db.exec('COMMIT')
      return true
    } catch (err) {
      db.exec('ROLLBACK')
      console.error('[p2p] falha ao aplicar evento', e.kind, err.message)
      return false
    }
  }
}

// ---------- Rede ----------

export const gossip = new Gossip({ Hyperswarm, store })

/** Assina um evento com a chave do servidor e publica na rede. */
export function publishAsServer (kind, content) {
  const event = signEvent(serverIdentity, kind, content)
  gossip.publish(event)
  // Moderação feita por alguém logado neste nó vale aqui mesmo que o nó ainda não tenha sido
  // certificado pelo admin (nesse caso a rede não obedece, mas o catálogo deste nó sim).
  if (kind === 'mod' && !trust.isMod(serverIdentity.publicKey)) applyModContent(content)
  return event
}

/**
 * Emite o certificado "esta chave é este usuário". Um nó só certifica o papel "user";
 * moderador/admin vêm de certificados assinados pela chave de admin.
 */
export function issueCert (user, pubkey) {
  // Em modo desenvolvimento o nó é o admin: o certificado já carrega o papel real da conta,
  // para a rede não mostrar o admin/moderadores como usuários comuns.
  const role = devMode && ['mod', 'admin'].includes(user.role) ? user.role : 'user'
  return publishAsServer('cert', { pubkey, username: user.username, role })
}

export async function startP2P () {
  // A chave de admin (ou a do nó, em modo desenvolvimento) assina pela conta admin
  const admin = db.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get()
  if (admin && !userKeyStmt.get(adminPubkey())) linkKey(admin.id, adminPubkey())
  if (devMode) console.warn('[p2p] MODO DESENVOLVIMENTO: nenhuma chave de admin configurada (rode `npm run admin -- keygen`).')
  else if (!trust.isNode(serverIdentity.publicKey)) console.warn('[p2p] Este nó ainda não foi certificado pelo admin (rode `npm run admin -- certify-node`).')
  gossip.on('peers', n => console.log(`[p2p] ${n} peer(s) conectado(s)`))
  if (process.env.P2P_DISABLED) return console.warn('[p2p] rede P2P desligada (P2P_DISABLED).')
  await gossip.start()
}
