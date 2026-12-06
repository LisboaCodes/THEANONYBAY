import fs from 'node:fs'
import path from 'node:path'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import jwt from '@fastify/jwt'
import { db, coversDir } from './db.js'
import { hashPassword, verifyPassword, newPasskey, publicProfile, CATEGORIES, REPORT_KINDS, PRIORITY_REPORT_KINDS, AUTO_HIDE_REPORTS } from './util.js'
import { prepareTorrent, saveCover } from './catalog.js'
import { tmdbEnabled, searchTmdb, tmdbDetails, guessFromName } from './tmdb.js'
import {
  tracker, failure, swarmOf, announceUrl, personalizedMagnet, personalizedTorrentFile, startScraper
} from './tracker.js'
import { adminPubkey, devMode, gossip, issueCert, linkKey, publishAsServer, serverIdentity, startP2P, store, trust } from './p2p.js'
import { LINK_PREFIX, verifyText } from '../../shared/p2p/events.js'
import { addStats, exportChanges, readSyncFile, requireNode, startNodeSync, syncOnce } from './nodesync.js'
import { backupNow, mirrors, startBackups } from './backup.js'
import { IpRateLimiter } from '../../shared/p2p/ratelimit.js'
import { askAssistant } from './assistant.js'
import { SOURCE_TYPES, agentState, postLink, previewLink, runAgent, saveAgentSettings, startAgent } from './agent.js'

const PORT = Number(process.env.PORT || 4000)
const HOST = process.env.HOST || '127.0.0.1'
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-troque-em-producao'
// Um membro conta como "online fazendo seed" se o app reportou nos últimos 2 minutos
const ONLINE_WINDOW_S = 120
// Limite de sanidade por relatório (~30 s): evita que um cliente adulterado infle o ratio absurdamente
const MAX_DELTA_BYTES = 4 * 1024 ** 3

const app = Fastify({ logger: true, bodyLimit: 16 * 1024 * 1024 })
// O @fastify/cors só libera GET/HEAD/POST por padrão; o app também usa PUT, PATCH e DELETE
await app.register(cors, { origin: true, methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] })
await app.register(jwt, { secret: JWT_SECRET })

app.setErrorHandler((err, req, reply) => {
  const status = err.statusCode || 500
  if (status >= 500) req.log.error(err)
  reply.code(status).send({ error: status >= 500 && !err.statusCode ? 'Erro interno no servidor.' : err.message, infohash: err.infohash })
})

const BANNED_MESSAGE = 'Esta conta foi banida pela administração da comunidade.'

// O token carrega o nome de usuário (igual em todos os super nós); o id numérico é local de cada nó.
// Assim um login feito num nó continua valendo quando o app troca de nó (failover).
const userByName = db.prepare('SELECT * FROM users WHERE username = ?')
const sessionToken = (user) => app.jwt.sign({ u: user.username })
async function resolveSession (req) {
  await req.jwtVerify()
  const user = req.user.u ? userByName.get(req.user.u) : null
  if (!user) throw new Error('sessão inválida')
  req.user = { id: user.id, u: user.username }
  return user
}

const auth = async (req, reply) => {
  let user
  try { user = await resolveSession(req) } catch { return reply.code(401).send({ error: 'Faça login para continuar.' }) }
  if (user.banned) return reply.code(403).send({ error: BANNED_MESSAGE })
}
const optionalAuth = async (req) => { try { await resolveSession(req) } catch { req.user = null } }

const now = () => Math.floor(Date.now() / 1000)
const userById = db.prepare('SELECT * FROM users WHERE id = ?')
const uploadsCount = db.prepare('SELECT COUNT(*) AS n FROM torrents WHERE uploader_id = ? AND hidden = 0')
const profileOf = (u) => publicProfile(u, uploadsCount.get(u.id).n)
const isMod = (user) => user?.role === 'mod' || user?.role === 'admin'

app.get('/config', async () => ({
  tmdb: tmdbEnabled(),
  categories: CATEGORIES,
  adminPubkey: adminPubkey(), // raiz de confiança da rede (chave de admin do pendrive)
  nodePubkey: serverIdentity.publicKey, // chave deste super nó (o admin a certifica)
  nodeCertified: trust.isNode(serverIdentity.publicKey),
  devMode,
  nodes: trust.nodes(), // super nós autorizados pelo admin = lista de failover
  p2p: gossip.status()
}))

// ---------- Autenticação ----------

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/

app.post('/auth/register', async (req, reply) => {
  const { username, password, email } = req.body || {}
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username || '')) {
    return reply.code(400).send({ error: 'Nome de usuário: 3 a 20 caracteres (letras, números ou _).' })
  }
  if (typeof password !== 'string' || password.length < 8) {
    return reply.code(400).send({ error: 'A senha precisa ter pelo menos 8 caracteres.' })
  }
  if (email && !EMAIL_RE.test(email)) return reply.code(400).send({ error: 'E-mail inválido.' })
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
    return reply.code(409).send({ error: 'Esse nome de usuário já existe.' })
  }
  const { lastInsertRowid } = db.prepare('INSERT INTO users (username, password_hash, passkey, email) VALUES (?, ?, ?, ?)')
    .run(username, await hashPassword(password), newPasskey(), email ? String(email).toLowerCase() : null)
  const user = userById.get(lastInsertRowid)
  return { token: sessionToken(user), user: profileOf(user) }
})

app.post('/auth/login', async (req, reply) => {
  const { username, password } = req.body || {}
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username || '')
  // Contas anon_ (criadas a partir da rede P2P) não têm senha
  if (!user || user.password_hash === '!' || !(await verifyPassword(password || '', user.password_hash))) {
    return reply.code(401).send({ error: 'Usuário ou senha incorretos.' })
  }
  if (user.banned) return reply.code(403).send({ error: BANNED_MESSAGE })
  return { token: sessionToken(user), user: profileOf(user) }
})

app.get('/me', { preHandler: auth }, async (req, reply) => {
  const user = userById.get(req.user.id)
  if (!user) return reply.code(401).send({ error: 'Conta não encontrada.' })
  // A passkey só aparece para o próprio usuário: é ela que identifica o seed dele no tracker
  return { ...profileOf(user), announceUrl: announceUrl(user.passkey) }
})

app.patch('/me', { preHandler: auth }, async (req) => {
  const bio = String(req.body?.bio ?? '').slice(0, 500)
  db.prepare('UPDATE users SET bio = ?, bio_updated = ? WHERE id = ?').run(bio, now(), req.user.id)
  return profileOf(userById.get(req.user.id))
})

// Vincula a chave P2P do app à conta. O app prova que tem a chave privada assinando um texto.
app.post('/me/key', { preHandler: auth }, async (req, reply) => {
  const { pubkey, sig } = req.body || {}
  const text = `${LINK_PREFIX}${req.user.id}:${pubkey}`
  if (!verifyText(pubkey, text, sig)) return reply.code(400).send({ error: 'Assinatura da chave inválida.' })
  const owner = db.prepare('SELECT user_id FROM user_keys WHERE pubkey = ?').get(pubkey)
  // Uma chave anon_ (que postou só pela rede) pode ser reivindicada; chave de outra conta real, não
  if (owner && owner.user_id !== req.user.id && userById.get(owner.user_id)?.password_hash !== '!') {
    return reply.code(409).send({ error: 'Essa chave já pertence a outra conta.' })
  }
  if (owner?.user_id !== req.user.id) {
    linkKey(req.user.id, pubkey)
    if (owner) {
      // Traz para a conta real o que a chave postou como anon_
      for (const table of ['torrents', 'comments']) {
        db.prepare(`UPDATE ${table} SET ${table === 'torrents' ? 'uploader_id' : 'user_id'} = ? WHERE ${table === 'torrents' ? 'uploader_id' : 'user_id'} = ?`)
          .run(req.user.id, owner.user_id)
      }
    }
  }
  return { cert: issueCert(userById.get(req.user.id), pubkey) }
})

app.post('/me/passkey', { preHandler: auth }, async (req) => {
  db.prepare('UPDATE users SET passkey = ? WHERE id = ?').run(newPasskey(), req.user.id)
  return { announceUrl: announceUrl(userById.get(req.user.id).passkey) }
})

// ---------- Perfis ----------

app.get('/users/:username', async (req, reply) => {
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(req.params.username)
  if (!user) return reply.code(404).send({ error: 'Usuário não encontrado.' })
  const uploads = db.prepare(`
    SELECT infohash, title, category, size, poster_url, created_at FROM torrents
    WHERE uploader_id = ? AND hidden = 0 ORDER BY created_at DESC LIMIT 20`).all(user.id)
  const comments = db.prepare(`
    SELECT c.id, c.body, c.video_time, c.created_at, t.infohash, t.title FROM comments c
    JOIN torrents t ON t.infohash = c.infohash
    WHERE c.user_id = ? AND t.hidden = 0 ORDER BY c.created_at DESC LIMIT 20`).all(user.id)
  return { ...profileOf(user), uploads, comments }
})

app.get('/leaderboard', async () => {
  const rows = db.prepare('SELECT * FROM users WHERE banned = 0 ORDER BY uploaded DESC, seed_seconds DESC LIMIT 25').all()
  return rows.map(profileOf)
})

// ---------- Torrents ----------

const torrentSummarySql = `
  SELECT t.infohash, t.title, t.category, t.size, t.created_at, t.has_file, t.year, t.genres, t.tmdb_rating,
         t.poster_url, t.scrape_seeders, t.scrape_leechers, t.overview, substr(t.description, 1, 200) AS excerpt,
         u.username AS uploader,
         (SELECT ROUND(AVG(score), 1) FROM ratings r WHERE r.infohash = t.infohash) AS rating,
         (SELECT COUNT(*) FROM ratings r WHERE r.infohash = t.infohash) AS rating_count,
         (SELECT COUNT(*) FROM comments c WHERE c.infohash = t.infohash) AS comment_count,
         (SELECT COALESCE(SUM(value), 0) FROM votes v WHERE v.infohash = t.infohash) AS vote_score,
         (SELECT value FROM votes v WHERE v.infohash = t.infohash AND v.user_id = :me) AS my_vote,
         (SELECT COUNT(*) FROM peer_stats p WHERE p.infohash = t.infohash AND (p.downloaded > 0 OR p.seeding = 1)) AS snatches,
         (SELECT COUNT(*) FROM peer_stats p WHERE p.infohash = t.infohash AND p.seeding = 1 AND p.last_seen > :online) AS members_seeding,
         (SELECT COUNT(*) FROM peer_stats p WHERE p.infohash = t.infohash AND p.seeding = 0 AND p.last_seen > :online) AS members_leeching
  FROM torrents t LEFT JOIN users u ON u.id = t.uploader_id
  WHERE t.hidden = 0 AND COALESCE(u.banned, 0) = 0`

const withSwarm = (row) => {
  const { scrape_seeders: _s, scrape_leechers: _l, ...rest } = row
  return { ...rest, ...swarmOf(row) }
}

app.get('/categories', async () => CATEGORIES)

app.get('/torrents', { preHandler: optionalAuth }, async (req) => {
  const { q = '', category = '', sort = 'new' } = req.query
  const order = {
    // "Em alta": votos com decaimento por idade (estilo Reddit)
    hot: "vote_score / POWER((julianday('now') - julianday(t.created_at)) * 24 + 2, 1.5) DESC, t.created_at DESC",
    top: 'rating IS NULL, rating DESC, rating_count DESC',
    discussed: 'comment_count DESC, t.created_at DESC'
  }[sort] || 't.created_at DESC'
  const sql = `${torrentSummarySql}
    AND (:q = '' OR t.title LIKE '%' || :q || '%')
    AND (:category = '' OR t.category = :category)
    AND (:category = 'adulto' OR :adult = 1 OR t.category != 'adulto')
    ORDER BY ${order} LIMIT 200`
  const rows = db.prepare(sql).all({ online: now() - ONLINE_WINDOW_S, q: String(q), category: String(category), adult: req.query.adult === '1' ? 1 : 0, me: req.user?.id ?? 0 }).map(withSwarm)
  // seeders vêm em parte da memória do tracker, então essa ordenação é feita aqui
  if (sort === 'seeded') rows.sort((a, b) => b.seeders - a.seeders || b.leechers - a.leechers)
  return rows.slice(0, 100)
})

// Passo 1 de postar: o servidor lê o .torrent, busca no TMDB e devolve o conteúdo.
// Passo 2: o app assina um evento `post` com esse conteúdo e manda para POST /events (e para a rede).
app.post('/torrents/prepare', { preHandler: auth }, async (req) => prepareTorrent(req.body || {}))

// Recebe eventos assinados (posts, comentários, votos, notas, perfil). A assinatura já autentica o autor.
const eventsLimiter = new IpRateLimiter({ max: 120, windowMs: 60_000 })

app.post('/events', async (req, reply) => {
  if (!eventsLimiter.allow(req.ip)) return reply.code(429).send({ error: 'Muitas ações em pouco tempo. Aguarde um minuto.' })
  const events = Array.isArray(req.body) ? req.body : [req.body]
  let accepted = 0
  for (const e of events.slice(0, 100)) {
    if (store.has(e?.id)) { accepted++; continue }
    if (gossip.publish(e)) accepted++
  }
  if (!accepted && events.length) return reply.code(400).send({ error: 'Evento inválido.' })
  return { accepted }
})

const fullTorrent = db.prepare('SELECT * FROM torrents WHERE infohash = ?')

app.get('/torrents/:infohash', { preHandler: optionalAuth }, async (req, reply) => {
  const ih = req.params.infohash.toLowerCase()
  const summary = db.prepare(`${torrentSummarySql} AND t.infohash = :ih`).get({ online: now() - ONLINE_WINDOW_S, ih, me: req.user?.id ?? 0 })
  if (!summary) return reply.code(404).send({ error: 'Torrent não encontrado.' })
  const t = fullTorrent.get(ih)
  const me = req.user ? userById.get(req.user.id) : null
  const comments = db.prepare(`
    SELECT c.id, c.body, c.video_time, c.created_at, u.username, u.role FROM comments c
    JOIN users u ON u.id = c.user_id WHERE c.infohash = ? AND u.banned = 0 ORDER BY c.created_at ASC`).all(ih)
  const myRating = me
    ? db.prepare('SELECT score FROM ratings WHERE infohash = ? AND user_id = ?').get(ih, me.id)?.score ?? null
    : null
  const myVote = me
    ? db.prepare('SELECT value FROM votes WHERE infohash = ? AND user_id = ?').get(ih, me.id)?.value ?? 0
    : 0
  return {
    ...withSwarm(summary),
    description: t.description,
    magnet: me ? personalizedMagnet(t, me.passkey) : t.magnet,
    files: t.files_json ? JSON.parse(t.files_json) : null,
    tmdb_id: t.tmdb_id,
    tmdb_type: t.tmdb_type,
    overview: t.overview,
    runtime: t.runtime,
    backdrop_url: t.backdrop_url,
    canEdit: isMod(me), // editar e excluir: só admin e moderadores
    comments,
    myRating,
    myVote
  }
})

// .torrent personalizado com a passkey de quem baixa
app.get('/torrents/:infohash/file', { preHandler: auth }, async (req, reply) => {
  const t = fullTorrent.get(req.params.infohash.toLowerCase())
  if (!t || t.hidden || !t.has_file) return reply.code(404).send({ error: 'Arquivo .torrent não disponível.' })
  const me = userById.get(req.user.id)
  const safeName = t.title.replace(/[^\w\s().-]+/g, '').trim() || t.infohash
  return reply
    .header('content-type', 'application/x-bittorrent')
    .header('content-disposition', `attachment; filename="${safeName}.torrent"`)
    .send(personalizedTorrentFile(t, me.passkey))
})

// Editar e excluir: só admin e moderadores. Vira um evento `mod` assinado pelo servidor,
// então a mudança também vale para quem lê o catálogo direto da rede P2P.
const modGuard = async (req, reply) => {
  await auth(req, reply)
  if (reply.sent) return
  if (!isMod(userById.get(req.user.id))) return reply.code(403).send({ error: 'Só moderadores e o admin podem editar ou excluir.' })
}

app.patch('/torrents/:infohash', { preHandler: modGuard }, async (req, reply) => {
  const ih = req.params.infohash.toLowerCase()
  if (!fullTorrent.get(ih)) return reply.code(404).send({ error: 'Torrent não encontrado.' })
  const { tmdb, cover, title, description, category } = req.body || {}
  const changes = {}
  if (tmdb?.id) {
    const { title: _t, ...meta } = await tmdbDetails(tmdb.type, tmdb.id)
    changes.meta = meta
  }
  if (cover) changes.meta = { ...changes.meta, poster_url: saveCover(cover) }
  if (title) changes.title = String(title).trim().slice(0, 200)
  if (description != null) changes.description = String(description).slice(0, 5000)
  if (category) {
    if (!CATEGORIES.includes(category)) return reply.code(400).send({ error: 'Categoria inválida.' })
    changes.category = category
  }
  publishAsServer('mod', { target: ih, action: 'edit', changes })
  return { ok: true }
})

app.delete('/torrents/:infohash', { preHandler: modGuard }, async (req, reply) => {
  const ih = req.params.infohash.toLowerCase()
  if (!fullTorrent.get(ih)) return reply.code(404).send({ error: 'Torrent não encontrado.' })
  publishAsServer('mod', { target: ih, action: 'hide' })
  return { ok: true }
})

app.post('/torrents/:infohash/report', { preHandler: auth }, async (req, reply) => {
  const ih = req.params.infohash.toLowerCase()
  const reason = String(req.body?.reason || '').trim()
  const kind = REPORT_KINDS.includes(req.body?.kind) ? req.body.kind : 'other'
  const priority = PRIORITY_REPORT_KINDS.includes(kind) ? 1 : 0
  if (!reason && kind === 'other') return reply.code(400).send({ error: 'Explique o motivo da denúncia.' })
  if (!db.prepare('SELECT 1 FROM torrents WHERE infohash = ?').get(ih)) return reply.code(404).send({ error: 'Torrent não encontrado.' })
  db.prepare('INSERT INTO reports (infohash, user_id, reason, kind, priority) VALUES (?, ?, ?, ?, ?)')
    .run(ih, req.user.id, reason.slice(0, 1000) || kind, kind, priority)
  // Conteúdo íntimo sem consentimento / menor de idade: oculta já, sem esperar a moderação,
  // quando pessoas diferentes denunciam. A moderação revisa e pode restaurar.
  let autoHidden = false
  if (priority) {
    const reporters = db.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM reports WHERE infohash = ? AND priority = 1 AND resolved = 0').get(ih).n
    if (reporters >= AUTO_HIDE_REPORTS && !fullTorrent.get(ih).hidden) {
      publishAsServer('mod', { target: ih, action: 'hide' })
      autoHidden = true
    }
  }
  return { ok: true, autoHidden }
})

// ---------- TMDB ----------

app.get('/tmdb/search', { preHandler: auth }, async (req) => {
  const { q = '', type = 'movie', year } = req.query
  if (!String(q).trim()) return []
  return searchTmdb(String(q), type === 'tv' ? 'tv' : 'movie', year ? Number(year) : undefined)
})

// Sugestões a partir do nome do arquivo/release
app.get('/tmdb/guess', { preHandler: auth }, async (req) => {
  const guess = guessFromName(String(req.query.name || ''))
  if (!guess.query || !tmdbEnabled()) return { guess, results: [] }
  let results = await searchTmdb(guess.query, guess.type, guess.year ?? undefined)
  if (!results.length && guess.year) results = await searchTmdb(guess.query, guess.type)
  return { guess, results }
})

// ---------- Capas enviadas ----------

const COVER_TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }

app.get('/covers/:name', async (req, reply) => {
  const name = req.params.name
  const ext = /^[a-f0-9]{24}\.(png|jpg|webp)$/.exec(name)?.[1]
  const file = path.join(coversDir, name)
  if (!ext || !fs.existsSync(file)) return reply.code(404).send({ error: 'Capa não encontrada.' })
  return reply.header('content-type', COVER_TYPES[ext]).header('cache-control', 'public, max-age=31536000, immutable')
    .send(fs.readFileSync(file))
})

// ---------- Tracker (announce/scrape com passkey) ----------

const userByPasskey = db.prepare('SELECT id FROM users WHERE passkey = ?')

for (const action of ['announce', 'scrape']) {
  app.get(`/${action}/:passkey`, (req, reply) => {
    reply.hijack()
    if (!userByPasskey.get(req.params.passkey)) {
      return failure(reply.raw, 'Passkey inválida. Baixe o .torrent de novo pelo TheAnonyBay.')
    }
    tracker.onHttpRequest(req.raw, reply.raw, { action })
  })
}

// ---------- Moderação ----------

const modOnly = async (req, reply) => {
  await auth(req, reply)
  if (reply.sent) return
  if (!isMod(userById.get(req.user.id))) return reply.code(403).send({ error: 'Apenas moderadores.' })
}

app.get('/mod/reports', { preHandler: modOnly }, async () => db.prepare(`
  SELECT r.id, r.reason, r.kind, r.priority, r.created_at, r.infohash, t.title, t.hidden, u.username AS reporter FROM reports r
  JOIN torrents t ON t.infohash = r.infohash JOIN users u ON u.id = r.user_id
  WHERE r.resolved = 0 ORDER BY r.priority DESC, r.created_at ASC`).all())

app.post('/mod/torrents/:infohash/hide', { preHandler: modOnly }, async (req) => {
  publishAsServer('mod', { target: req.params.infohash.toLowerCase(), action: req.body?.hidden === false ? 'unhide' : 'hide' })
  return { ok: true }
})

app.post('/mod/reports/:id/resolve', { preHandler: modOnly }, async (req) => {
  db.prepare('UPDATE reports SET resolved = 1 WHERE id = ?').run(Number(req.params.id))
  return { ok: true }
})

app.get('/mod/hidden', { preHandler: modOnly }, async () => db.prepare(`
  SELECT t.infohash, t.title, t.category, t.created_at, u.username AS uploader FROM torrents t
  LEFT JOIN users u ON u.id = t.uploader_id WHERE t.hidden = 1 ORDER BY t.created_at DESC`).all())

// ---------- Administração (dados privados: só o admin) ----------

const adminOnly = async (req, reply) => {
  await auth(req, reply)
  if (reply.sent) return
  if (userById.get(req.user.id)?.role !== 'admin') return reply.code(403).send({ error: 'Apenas o admin.' })
}

app.get('/admin/users', { preHandler: adminOnly }, async (req) => {
  const q = String(req.query.q || '')
  const users = db.prepare(`
    SELECT u.id, u.username, u.email, u.role, u.banned, u.uploaded, u.downloaded, u.seed_seconds, u.created_at,
           (u.password_hash = '!') AS p2p_only,
           (SELECT COUNT(*) FROM torrents t WHERE t.uploader_id = u.id) AS uploads,
           (SELECT GROUP_CONCAT(pubkey) FROM user_keys k WHERE k.user_id = u.id) AS pubkeys
    FROM users u WHERE (:q = '' OR u.username LIKE '%' || :q || '%' OR u.email LIKE '%' || :q || '%')
    ORDER BY u.created_at DESC LIMIT 200`).all({ q })
  return users.map(u => ({ ...u, pubkeys: u.pubkeys ? u.pubkeys.split(',') : [], banned: !!u.banned, p2p_only: !!u.p2p_only }))
})

// Bloqueia o login no(s) super nó(s). Para valer na rede P2P inteira, o painel também assina
// um evento `ban` com a chave de admin para cada chave do usuário.
app.post('/admin/users/:id/ban', { preHandler: adminOnly }, async (req, reply) => {
  const target = userById.get(Number(req.params.id))
  if (!target) return reply.code(404).send({ error: 'Usuário não encontrado.' })
  if (target.role === 'admin') return reply.code(400).send({ error: 'Não dá para banir o admin.' })
  db.prepare('UPDATE users SET banned = ? WHERE id = ?').run(req.body?.active === false ? 0 : 1, target.id)
  return { ok: true }
})

// ---------- Estatísticas de seed (enviadas pelo app a cada ~30 s) ----------

app.post('/stats', { preHandler: auth }, async (req) => {
  const reports = Array.isArray(req.body?.reports) ? req.body.reports.slice(0, 200) : []
  const clamp = (n, max) => Math.min(Math.max(Math.floor(Number(n) || 0), 0), max)
  const upsert = db.prepare(`
    INSERT INTO peer_stats (user_id, infohash, uploaded, downloaded, seed_seconds, seeding, last_seen)
    VALUES (:user, :ih, :up, :down, :secs, :seeding, :now)
    ON CONFLICT (user_id, infohash) DO UPDATE SET
      uploaded = uploaded + :up, downloaded = downloaded + :down, seed_seconds = seed_seconds + :secs,
      seeding = :seeding, last_seen = :now`)
  const setSize = db.prepare('UPDATE torrents SET size = ? WHERE infohash = ? AND size IS NULL')

  let up = 0; let down = 0; let secs = 0
  db.exec('BEGIN')
  try {
    for (const r of reports) {
      const ih = String(r.infohash || '').toLowerCase()
      if (!/^[a-f0-9]{40}$/.test(ih)) continue
      const row = {
        user: req.user.id,
        ih,
        up: clamp(r.uploaded, MAX_DELTA_BYTES),
        down: clamp(r.downloaded, MAX_DELTA_BYTES),
        secs: clamp(r.seedSeconds, 120),
        seeding: r.seeding ? 1 : 0,
        now: now()
      }
      upsert.run(row)
      if (r.length > 0) setSize.run(clamp(r.length, Number.MAX_SAFE_INTEGER), ih)
      up += row.up; down += row.down; secs += row.secs
    }
    // Contador deste nó; o total do usuário é a soma de todos os super nós (replicado entre eles)
    addStats(userById.get(req.user.id).username, { uploaded: up, downloaded: down, seedSeconds: secs })
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return profileOf(userById.get(req.user.id))
})

// ---------- Atividade recente ----------

app.get('/activity', async () => db.prepare(`
  SELECT * FROM (
    SELECT 'upload' AS type, t.created_at, u.username, t.infohash, t.title, NULL AS body
      FROM torrents t JOIN users u ON u.id = t.uploader_id WHERE t.hidden = 0 AND u.banned = 0 AND t.category != 'adulto'
    UNION ALL
    SELECT 'comment', c.created_at, u.username, t.infohash, t.title, c.body
      FROM comments c JOIN users u ON u.id = c.user_id JOIN torrents t ON t.infohash = c.infohash WHERE t.hidden = 0 AND u.banned = 0 AND t.category != 'adulto'
  ) ORDER BY created_at DESC LIMIT 30`).all())

// ---------- Replicação entre super nós (só nós certificados pelo admin) ----------

app.get('/node/sync', { preHandler: requireNode }, async (req) => exportChanges(Number(req.query.since) || 0))

app.get('/node/file/:kind/:name', { preHandler: requireNode }, async (req, reply) => {
  const file = readSyncFile(req.params.kind, req.params.name)
  if (!file) return reply.code(404).send({ error: 'Arquivo não encontrado.' })
  return reply.header('content-type', 'application/octet-stream').send(file)
})

// Status da replicação e dos espelhos, para o painel do admin
app.post('/admin/sync', { preHandler: adminOnly }, async () => syncOnce())
app.post('/admin/backup', { preHandler: adminOnly }, async () => backupNow())
app.get('/admin/mirrors', { preHandler: adminOnly }, async () =>
  Object.entries(mirrors).map(([name, m]) => ({ name, enabled: m.enabled() })).concat([{ name: 'privado-cifrado', enabled: !!process.env.BACKUP_KEY }]))

// ---------- Agente uploader (AnonyBot) ----------

const sourceFields = (body = {}, current = {}) => {
  const next = {
    name: String(body.name ?? current.name ?? '').trim().slice(0, 80),
    type: body.type ?? current.type,
    url: String(body.url ?? current.url ?? '').trim().slice(0, 2000),
    category: body.category ?? current.category ?? 'auto',
    require_ptbr: (body.require_ptbr ?? current.require_ptbr ?? 1) ? 1 : 0,
    enabled: (body.enabled ?? current.enabled ?? 1) ? 1 : 0,
    follow: String(body.follow ?? current.follow ?? '').trim().slice(0, 200) || null
  }
  if (!next.name) throw Object.assign(new Error('Dê um nome à fonte.'), { statusCode: 400 })
  if (!SOURCE_TYPES.includes(next.type)) throw Object.assign(new Error('Tipo de fonte inválido.'), { statusCode: 400 })
  if (next.category !== 'auto' && !CATEGORIES.includes(next.category)) throw Object.assign(new Error('Canal inválido.'), { statusCode: 400 })
  if (next.type === 'site' && !next.url.split(/\s+/).filter(Boolean).every(u => /^https?:\/\//.test(u))) {
    throw Object.assign(new Error('Cada linha precisa ser uma URL de página (https://…).'), { statusCode: 400 })
  }
  if (!['archive', 'site'].includes(next.type) && !/^(https?:\/\/|magnet:\?)/.test(next.url)) throw Object.assign(new Error('URL inválida.'), { statusCode: 400 })
  if (!next.url) throw Object.assign(new Error('Informe a URL ou a busca.'), { statusCode: 400 })
  return next
}

app.get('/admin/agent', { preHandler: adminOnly }, async () => ({
  ...agentState(),
  sources: db.prepare('SELECT * FROM agent_sources ORDER BY id').all(),
  log: db.prepare(`
    SELECT l.*, s.name AS source_name, EXISTS (SELECT 1 FROM torrents t WHERE t.infohash = l.infohash) AS in_catalog
    FROM agent_log l LEFT JOIN agent_sources s ON s.id = l.source_id
    ORDER BY l.id DESC LIMIT 100`).all()
}))

app.put('/admin/agent/settings', { preHandler: adminOnly }, async (req) => saveAgentSettings(req.body || {}))

app.post('/admin/agent/sources', { preHandler: adminOnly }, async (req) => {
  const s = sourceFields(req.body)
  const { lastInsertRowid } = db.prepare('INSERT INTO agent_sources (name, type, url, category, require_ptbr, enabled, follow) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(s.name, s.type, s.url, s.category, s.require_ptbr, s.enabled, s.follow)
  return { id: Number(lastInsertRowid) }
})

app.patch('/admin/agent/sources/:id', { preHandler: adminOnly }, async (req, reply) => {
  const current = db.prepare('SELECT * FROM agent_sources WHERE id = ?').get(req.params.id)
  if (!current) return reply.code(404).send({ error: 'Fonte não encontrada.' })
  const s = sourceFields(req.body, current)
  db.prepare('UPDATE agent_sources SET name = ?, type = ?, url = ?, category = ?, require_ptbr = ?, enabled = ?, follow = ? WHERE id = ?')
    .run(s.name, s.type, s.url, s.category, s.require_ptbr, s.enabled, s.follow, current.id)
  return { ok: true }
})

app.delete('/admin/agent/sources/:id', { preHandler: adminOnly }, async (req) => {
  db.prepare('DELETE FROM agent_log WHERE source_id = ?').run(req.params.id)
  db.prepare('DELETE FROM agent_sources WHERE id = ?').run(req.params.id)
  return { ok: true }
})

// Roda em segundo plano; o painel acompanha pelo GET /admin/agent
app.post('/admin/agent/run', { preHandler: adminOnly }, async (req, reply) => {
  if (agentState().running) return reply.code(409).send({ error: 'O agente já está rodando.' })
  runAgent({ sourceId: req.body?.sourceId }).catch(err => console.error('[agente]', err.message))
  return { started: true }
})

// Apaga os resultados do modo teste e os erros, para os itens serem avaliados de novo
app.delete('/admin/agent/log', { preHandler: adminOnly }, async () => {
  db.prepare("DELETE FROM agent_log WHERE status IN ('preview', 'error')").run()
  return { ok: true }
})

// Postar por link: o admin cola um magnet/.torrent, vê a prévia montada pela IA + TMDB e confirma
app.post('/admin/agent/preview', { preHandler: adminOnly }, async (req) => previewLink(req.body?.url))
app.post('/admin/agent/post', { preHandler: adminOnly }, async (req) => postLink(req.body || {}))

// ---------- Assistente da moderação (conversa com a IA sobre os dados da comunidade) ----------

app.post('/assistant', { preHandler: modOnly }, async (req) => askAssistant(userById.get(req.user.id), req.body?.messages || []))

startScraper()
await startP2P()
startNodeSync()
startBackups()
startAgent()
await app.listen({ port: PORT, host: HOST })
