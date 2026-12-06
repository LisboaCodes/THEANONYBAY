// Nó P2P do app: identidade (chave ed25519), cópia local de todos os eventos da comunidade
// e um índice que monta o catálogo mesmo sem o servidor (modo offline/descentralizado).
import fs from 'node:fs'
import path from 'node:path'
import Hyperswarm from 'hyperswarm'
import { generateIdentity, signEvent, signText, verifyEvent, LINK_PREFIX } from '../../shared/p2p/events.js'
import { Gossip } from '../../shared/p2p/gossip.js'
import { Trust } from '../../shared/p2p/trust.js'
import { EventRateLimiter } from '../../shared/p2p/ratelimit.js'

const sqlDate = (unix) => new Date(unix * 1000).toISOString().slice(0, 19).replace('T', ' ')

class LocalStore {
  constructor (file, trustRoot) {
    this.file = file
    this.trust = new Trust(trustRoot) // raiz de confiança: chave de admin
    this.limiter = new EventRateLimiter()
    this.events = new Map()
    this.posts = new Map() // infohash -> evento post (o mais antigo vale)
    this.comments = new Map() // infohash -> [eventos]
    this.votes = new Map() // `${pubkey}:${infohash}` -> evento mais recente
    this.ratings = new Map()
    this.profiles = new Map() // pubkey -> evento mais recente
    this.mods = [] // eventos de moderação (só valem os de chaves confiáveis)
    this.load()
  }

  load () {
    let text = ''
    try { text = fs.readFileSync(this.file, 'utf8') } catch { return }
    for (const line of text.split('\n')) {
      if (!line) continue
      try { this.index(JSON.parse(line)) } catch {}
    }
  }

  has (id) { return this.events.has(id) }
  get (id) { return this.events.get(id) }
  ids () { return [...this.events.keys()] }
  count () { return this.events.size }

  add (e) {
    if (!e?.id || this.events.has(e.id) || !verifyEvent(e)) return false
    if (this.trust.isBanned(e.pubkey)) return false
    if (!this.trust.isMod(e.pubkey) && !this.limiter.allow(e)) return false // anti-spam
    fs.appendFileSync(this.file, JSON.stringify(e) + '\n')
    this.index(e)
    return true
  }

  index (e) {
    this.events.set(e.id, e)
    const c = e.content
    const latest = (map, key) => { const prev = map.get(key); if (!prev || prev.created_at <= e.created_at) map.set(key, e) }
    switch (e.kind) {
      case 'post': {
        const prev = this.posts.get(c.infohash)
        if (!prev || e.created_at < prev.created_at) this.posts.set(c.infohash, e)
        break
      }
      case 'comment':
        if (!this.comments.has(c.target)) this.comments.set(c.target, [])
        this.comments.get(c.target).push(e)
        break
      case 'vote': latest(this.votes, `${e.pubkey}:${c.target}`); break
      case 'rating': latest(this.ratings, `${e.pubkey}:${c.target}`); break
      case 'profile': latest(this.profiles, e.pubkey); break
      case 'mod': this.mods.push(e); break
      case 'cert':
      case 'ban': this.trust.ingest(e); break
    }
  }

  // ---------- Confiança (mesma lógica do servidor: shared/p2p/trust.js) ----------

  isTrustedMod (pubkey) { return this.trust.isMod(pubkey) }

  author (pubkey) {
    const role = this.trust.roleOf(pubkey)
    const cert = this.trust.certOf(pubkey)
    if (role === 'admin') return { username: cert?.username || 'admin', role: 'admin' }
    if (cert && role) return { username: cert.username, role: role === 'node' ? 'admin' : role }
    return { username: `anon_${pubkey.slice(0, 8)}`, role: 'user' }
  }

  /** Post com as edições e a ocultação feitas por moderadores confiáveis. */
  resolvedPost (infohash) {
    const post = this.posts.get(infohash)
    if (!post || this.trust.isBanned(post.pubkey)) return null
    const content = { ...post.content, meta: { ...post.content.meta } }
    let hidden = false
    const mods = this.mods.filter(m => m.content.target === infohash && this.isTrustedMod(m.pubkey)).sort((a, b) => a.created_at - b.created_at)
    for (const m of mods) {
      if (m.content.action === 'hide') hidden = true
      else if (m.content.action === 'unhide') hidden = false
      else {
        const { meta, ...rest } = m.content.changes
        Object.assign(content, Object.fromEntries(Object.entries(rest).filter(([, v]) => v != null)))
        if (meta) Object.assign(content.meta, meta)
      }
    }
    return hidden ? null : { post, content }
  }

  // ---------- Consultas no mesmo formato da API ----------

  summary (infohash) {
    const resolved = this.resolvedPost(infohash)
    if (!resolved) return null
    const { post, content } = resolved
    const votes = [...this.votes.values()].filter(v => v.content.target === infohash)
    const ratings = [...this.ratings.values()].filter(r => r.content.target === infohash)
    const m = content.meta || {}
    return {
      infohash,
      title: content.title,
      category: content.category,
      size: content.size ?? null,
      created_at: sqlDate(post.created_at),
      created_unix: post.created_at,
      has_file: 0,
      year: m.year ?? null,
      genres: m.genres ?? null,
      tmdb_rating: m.tmdb_rating ?? null,
      poster_url: m.poster_url ?? null,
      overview: m.overview ?? null,
      excerpt: (content.description || '').slice(0, 200),
      uploader: this.author(post.pubkey).username,
      rating: ratings.length ? Math.round(ratings.reduce((s, r) => s + r.content.score, 0) / ratings.length * 10) / 10 : null,
      rating_count: ratings.length,
      comment_count: (this.comments.get(infohash) || []).filter(c => !this.trust.isBanned(c.pubkey)).length,
      vote_score: votes.reduce((s, v) => s + v.content.value, 0),
      snatches: null,
      seeders: null,
      leechers: null,
      members_seeding: null,
      members_leeching: null,
      offline: true
    }
  }

  feed ({ q = '', category = '', sort = 'hot', adult = false } = {}) {
    const needle = q.trim().toLowerCase()
    const now = Date.now() / 1000
    const rows = [...this.posts.keys()].map(ih => this.summary(ih)).filter(Boolean)
      .filter(r => (!category || r.category === category) && (!needle || r.title.toLowerCase().includes(needle)))
      .filter(r => category === 'adulto' || adult || r.category !== 'adulto')
    const sorters = {
      hot: (a, b) => b.vote_score / Math.pow((now - b.created_unix) / 3600 + 2, 1.5) - a.vote_score / Math.pow((now - a.created_unix) / 3600 + 2, 1.5),
      new: (a, b) => b.created_unix - a.created_unix,
      top: (a, b) => (b.rating ?? -1) - (a.rating ?? -1),
      discussed: (a, b) => b.comment_count - a.comment_count
    }
    return rows.sort(sorters[sort] || sorters.new).slice(0, 100)
  }

  detail (infohash, myPubkey) {
    const row = this.summary(infohash)
    if (!row) return null
    const { content } = this.resolvedPost(infohash)
    const comments = (this.comments.get(infohash) || []).filter(c => !this.trust.isBanned(c.pubkey)).sort((a, b) => a.created_at - b.created_at).map(c => ({
      id: c.id,
      body: c.content.body,
      video_time: c.content.videoTime ?? null,
      created_at: sqlDate(c.created_at),
      ...this.author(c.pubkey)
    }))
    return {
      ...row,
      description: content.description || '',
      magnet: content.magnet,
      files: content.files || null,
      tmdb_id: content.meta?.tmdb_id ?? null,
      tmdb_type: content.meta?.tmdb_type ?? null,
      runtime: content.meta?.runtime ?? null,
      backdrop_url: content.meta?.backdrop_url ?? null,
      canEdit: false,
      comments,
      myRating: this.ratings.get(`${myPubkey}:${infohash}`)?.content.score ?? null,
      myVote: this.votes.get(`${myPubkey}:${infohash}`)?.content.value ?? 0
    }
  }
}

export class P2PNode {
  constructor ({ dir, onStatus, builtinAdmin }) {
    fs.mkdirSync(dir, { recursive: true })
    this.dir = dir
    this.onStatus = onStatus
    const idFile = path.join(dir, 'identity.json')
    this.identity = fs.existsSync(idFile)
      ? JSON.parse(fs.readFileSync(idFile, 'utf8'))
      : (() => { const id = generateIdentity(); fs.writeFileSync(idFile, JSON.stringify(id)); return id })()
    this.configFile = path.join(dir, 'p2p-config.json')
    try { this.config = JSON.parse(fs.readFileSync(this.configFile, 'utf8')) } catch { this.config = {} }
    this.builtinAdmin = builtinAdmin || null
    this.store = new LocalStore(path.join(dir, 'events.jsonl'), () => this.builtinAdmin || this.config.adminPubkey)
    this.gossip = new Gossip({ Hyperswarm, store: this.store })
    this.gossip.on('peers', () => this.emitStatus())
    this.gossip.on('events', () => this.emitStatus())
  }

  async start () {
    await this.gossip.start()
  }

  emitStatus () { this.onStatus?.(this.status()) }

  status () {
    const admin = this.builtinAdmin || this.config.adminPubkey || null
    return { ...this.gossip.status(), pubkey: this.identity.publicKey, adminPubkey: admin, builtinAdmin: !!this.builtinAdmin, nodes: this.store.trust.nodes() }
  }

  /**
   * Chave de admin informada por um nó. Só é usada se o app não tiver uma embutida
   * (anonybay.config.json): em produção a raiz de confiança vem com o app, não do servidor.
   */
  setAdminPubkey (pubkey) {
    if (this.builtinAdmin || !/^[a-f0-9]{64}$/.test(pubkey || '') || this.config.adminPubkey === pubkey) return
    this.config.adminPubkey = pubkey
    fs.writeFileSync(this.configFile, JSON.stringify(this.config))
  }

  /** Assina e publica um evento na rede. Devolve o evento (o app também manda para o servidor). */
  publish (kind, content) {
    const event = signEvent(this.identity, kind, JSON.parse(JSON.stringify(content)))
    if (!this.gossip.publish(event)) throw new Error('Evento inválido.')
    return event
  }

  /** Recebe eventos vindos do servidor (ex.: certificado) e repassa para a rede. */
  ingest (events) {
    for (const e of [].concat(events || [])) this.gossip.publish(e)
  }

  linkProof (userId) {
    const pubkey = this.identity.publicKey
    return { pubkey, sig: signText(this.identity, `${LINK_PREFIX}${userId}:${pubkey}`) }
  }

  feed (query) { return this.store.feed(query) }
  detail (infohash) { return this.store.detail(infohash, this.identity.publicKey) }

  async destroy () { await this.gossip.destroy() }
}
