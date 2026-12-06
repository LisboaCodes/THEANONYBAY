// AnonyBot: agente uploader. Lê as fontes cadastradas pelo admin (páginas de um site, feeds RSS,
// buscas do Internet Archive ou links diretos), usa uma IA para classificar e escrever a descrição em português, completa com o TMDB
// e posta na comunidade assinando com a própria chave, como qualquer membro.
import fs from 'node:fs'
import path from 'node:path'
import { db, dataDir } from './db.js'
import { CATEGORIES, infohashFromMagnet, newPasskey } from './util.js'
import { prepareTorrent } from './catalog.js'
import { parseTorrentFile } from './tracker.js'
import { tmdbEnabled, searchTmdb, guessFromName } from './tmdb.js'
import { gossip, issueCert, linkKey } from './p2p.js'
import { readConfig, writeConfig } from './config.js'
import { generateIdentity, signEvent } from '../../shared/p2p/events.js'

export const BOT_NAME = 'AnonyBot'
export const SOURCE_TYPES = ['site', 'rss', 'archive', 'link']

export const LLM_URL = (process.env.AGENT_API_URL || 'https://api.klyro.tem.wtf/v1').replace(/\/$/, '')
export const LLM_KEY = process.env.AGENT_API_KEY || ''
export const LLM_MODEL = process.env.AGENT_MODEL || 'claude-haiku-4-5'
export const llmEnabled = () => !!LLM_KEY

const MAX_TORRENT_BYTES = 10 * 1024 * 1024
const MAX_ITEMS_PER_SOURCE = 50
const MAX_ERRORS_PER_ITEM = 3
// Canais em que o áudio/legenda em português é exigido (games, apps, música… não dependem disso)
const VIDEO_CATEGORIES = ['filmes', 'series', 'animacao', 'documentarios']
const PTBR_OK = ['dublado', 'dual', 'legendado', 'nacional']
const PTBR_TAGS = { dublado: '[Dublado]', dual: '[Dual Áudio]', legendado: '[Legendado]', nacional: '[Nacional]' }

const DEFAULT_SETTINGS = { enabled: false, intervalMin: 60, maxPerRun: 10, dryRun: false }
export const agentSettings = () => ({ ...DEFAULT_SETTINGS, ...readConfig().agent })
export function saveAgentSettings (patch = {}) {
  const current = agentSettings()
  const next = {
    enabled: patch.enabled ?? current.enabled,
    intervalMin: Math.min(24 * 60, Math.max(10, Number(patch.intervalMin ?? current.intervalMin) || 60)),
    // O limite anti-spam da rede é 30 posts/min por chave
    maxPerRun: Math.min(25, Math.max(1, Number(patch.maxPerRun ?? current.maxPerRun) || 10)),
    dryRun: patch.dryRun ?? current.dryRun
  }
  return writeConfig({ agent: { ...readConfig().agent, ...next } }).agent
}

// ---------- Identidade e conta do bot ----------

const keyFile = path.join(dataDir, 'agent-key.json')
const botIdentity = fs.existsSync(keyFile)
  ? JSON.parse(fs.readFileSync(keyFile, 'utf8'))
  : (() => { const id = generateIdentity(); fs.writeFileSync(keyFile, JSON.stringify(id)); return id })()

function ensureBotAccount () {
  let user = db.prepare('SELECT * FROM users WHERE username = ?').get(BOT_NAME)
  if (!user) {
    // Senha '!' = conta sem login por senha; só a chave do agente publica por ela
    const { lastInsertRowid } = db.prepare("INSERT INTO users (username, password_hash, passkey, bio) VALUES (?, '!', ?, ?)")
      .run(BOT_NAME, newPasskey(), 'Uploader automático da comunidade. Posta a partir das fontes cadastradas pelo admin.')
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(lastInsertRowid)
  }
  if (!db.prepare('SELECT 1 FROM user_keys WHERE pubkey = ? AND user_id = ?').get(botIdentity.publicKey, user.id)) {
    linkKey(user.id, botIdentity.publicKey)
    issueCert(user, botIdentity.publicKey)
  }
  return user
}

// ---------- Leitura das fontes ----------

async function fetchWithTimeout (url, ms = 20000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { 'user-agent': 'AnonyBot/1.0 (+TheAnonyBay)' } })
  if (!res.ok) throw Object.assign(new Error(`O site ${new URL(url).host} respondeu HTTP ${res.status} (link inexistente ou bloqueado).`), { statusCode: 422 })
  return res
}

async function fetchTorrentFile (url) {
  const res = await fetchWithTimeout(url)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX_TORRENT_BYTES) throw new Error('Arquivo .torrent grande demais.')
  if (buf[0] !== 0x64) throw new Error('O link não devolveu um arquivo .torrent.') // bencode começa com "d"
  return buf
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decode = (s = '') => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => e[0] === '#'
    ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)))
    : ENTITIES[e.toLowerCase()] ?? m)
const stripHtml = (s = '') => decode(decode(s).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
const tagText = (block, tag) => {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(block)
  return m ? decode(m[1]).trim() : ''
}
const attr = (tag, name) => decode(new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1] || '')
const MAGNET_RE = /magnet:\?xt=urn:btih:[^"'<>\s]+/i
const TORRENT_URL_RE = /https?:\/\/[^"'<>\s]+\.torrent(?:\?[^"'<>\s]*)?/i

/** Feed RSS ou Atom de torrents: enclosure .torrent, torrent:magnetURI ou link magnet. */
async function readRss (source) {
  const xml = await (await fetchWithTimeout(source.url)).text()
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>|<entry[\s>][\s\S]*?<\/entry>/gi) || []
  return blocks.slice(0, MAX_ITEMS_PER_SOURCE).map(block => {
    const links = [...block.matchAll(/<link\b[^>]*\/?>/gi)].map(m => ({ href: attr(m[0], 'href'), type: attr(m[0], 'type') }))
    const enclosure = /<enclosure\b[^>]*>/i.exec(block)?.[0]
    const linkText = tagText(block, 'link')
    const candidates = [
      enclosure && attr(enclosure, 'url'),
      ...links.filter(l => /bittorrent/i.test(l.type) || /\.torrent\b|^magnet:/i.test(l.href)).map(l => l.href),
      tagText(block, 'torrent:magnetURI'),
      linkText
    ].filter(Boolean)
    const decoded = decode(block)
    const magnet = candidates.find(c => c.startsWith('magnet:')) || MAGNET_RE.exec(decoded)?.[0] || null
    const torrentUrl = candidates.find(c => /^https?:/.test(c) && (/\.torrent\b/i.test(c) || c === (enclosure && attr(enclosure, 'url')))) ||
      TORRENT_URL_RE.exec(decoded)?.[0] || null
    const page = links.find(l => /^https?:/.test(l.href) && !/\.torrent\b/i.test(l.href))?.href || (/^https?:/.test(linkText) && linkText !== torrentUrl ? linkText : null)
    const title = stripHtml(tagText(block, 'title'))
    return {
      key: tagText(block, 'guid') || tagText(block, 'id') || magnet || torrentUrl || title,
      title,
      description: stripHtml(tagText(block, 'description') || tagText(block, 'summary') || tagText(block, 'content')).slice(0, 2000),
      magnet,
      torrentUrl,
      link: page
    }
  }).filter(i => i.key && (i.magnet || i.torrentUrl))
}

/**
 * Internet Archive: aceita uma busca ("collection:feature_films AND language:portuguese"),
 * uma URL de busca (archive.org/search?query=...) ou de coleção (archive.org/details/colecao).
 * Todo item do Archive tem um .torrent com web seed, ótimo para assistir na hora.
 */
function archiveQuery (input) {
  const text = input.trim()
  if (!/^https?:\/\//.test(text)) return text
  const url = new URL(text)
  const q = url.searchParams.get('query') || url.searchParams.get('q')
  if (q) return q
  const collection = /\/details\/([^/?#]+)/.exec(url.pathname)?.[1]
  if (collection) return `collection:${collection}`
  throw new Error('URL do Internet Archive não reconhecida (use uma busca ou uma coleção).')
}

async function readArchive (source) {
  const params = new URLSearchParams({ q: `(${archiveQuery(source.url)}) AND mediatype:(movies OR software OR audio OR texts)`, rows: String(MAX_ITEMS_PER_SOURCE), output: 'json' })
  for (const f of ['identifier', 'title', 'description', 'language', 'licenseurl', 'year', 'mediatype', 'subject']) params.append('fl[]', f)
  params.append('sort[]', 'addeddate desc')
  const data = await (await fetchWithTimeout(`https://archive.org/advancedsearch.php?${params}`)).json()
  const join = (v) => Array.isArray(v) ? v.join(', ') : (v || '')
  return (data.response?.docs || []).map(d => ({
    key: d.identifier,
    title: join(d.title),
    description: stripHtml(join(d.description)).slice(0, 2000),
    torrentUrl: `https://archive.org/download/${d.identifier}/${d.identifier}_archive.torrent`,
    magnet: null,
    link: `https://archive.org/details/${d.identifier}`,
    hints: { language: join(d.language) || null, license: d.licenseurl || null, year: d.year || null, mediatype: d.mediatype, subject: join(d.subject).slice(0, 300) || null }
  }))
}

/** Link direto: um magnet ou a URL de um .torrent, postado uma vez. */
async function readLink (source) {
  const url = source.url.trim()
  if (url.startsWith('magnet:')) return [{ key: url, title: new URLSearchParams(url.slice(url.indexOf('?') + 1)).get('dn') || '', description: '', magnet: url, torrentUrl: null, link: null }]
  if (!/^https?:\/\//.test(url)) throw new Error('Link direto precisa ser um magnet ou uma URL de .torrent.')
  return [{ key: url, title: '', description: '', magnet: null, torrentUrl: url, link: null }]
}

// Site: lê só as páginas listadas pelo admin e, com o filtro preenchido, entra (um nível só) nos links
// do mesmo site que contêm o trecho. Nunca sai do domínio nem segue links das páginas de detalhe.
const MAX_START_PAGES = 10
const MAX_DETAIL_PAGES = 30
const MAX_LINKS_PER_PAGE = 5
const PAGE_DELAY_MS = 1000
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

const anchors = (html, base) => [...html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
  .map(m => {
    const raw = decode(m[1]).trim()
    try { return { href: raw.startsWith('magnet:') ? raw : new URL(raw, base).href.replace(/#.*$/, ''), text: stripHtml(m[2]).slice(0, 200) } } catch { return null }
  })
  .filter(Boolean)

const metaContent = (html, name) => {
  const tag = new RegExp(`<meta\\b[^>]*(?:property|name)\\s*=\\s*["']${name}["'][^>]*>`, 'i').exec(html)?.[0]
  return tag ? stripHtml(attr(tag, 'content')) : ''
}
const pageTitle = (html) => metaContent(html, 'og:title') || stripHtml(tagText(html, 'h1')) || stripHtml(tagText(html, 'title'))
const pageDescription = (html) => metaContent(html, 'og:description') || metaContent(html, 'description')

/** Links de magnet e .torrent de uma página, um item por link. */
function torrentItems (html, pageUrl, { title, description, keyPrefix }) {
  const seen = new Set()
  return anchors(html, pageUrl)
    .filter(a => a.href.startsWith('magnet:') || /\.torrent$/i.test(new URL(a.href).pathname))
    .filter(a => !seen.has(a.href) && seen.add(a.href))
    .slice(0, keyPrefix ? MAX_LINKS_PER_PAGE : MAX_ITEMS_PER_SOURCE)
    .map(a => {
      const magnet = a.href.startsWith('magnet:') ? a.href : null
      const dn = magnet ? new URLSearchParams(magnet.slice(magnet.indexOf('?') + 1)).get('dn') : null
      const id = magnet ? (infohashFromMagnet(magnet) || magnet) : a.href
      return {
        key: keyPrefix ? `${keyPrefix}#${id}` : id,
        title: [title, a.text && a.text !== title && !/^(download|baixar|magnet|torrent)$/i.test(a.text) ? a.text : null].filter(Boolean).join(' — ') || dn || '',
        description: description || '',
        magnet,
        torrentUrl: magnet ? null : a.href,
        link: pageUrl
      }
    })
}

async function fetchPage (url) {
  const res = await fetchWithTimeout(url)
  if (!/html|xml|text/i.test(res.headers.get('content-type') || '')) throw new Error('A página não é HTML.')
  return (await res.text()).slice(0, 3 * 1024 * 1024)
}

const pageHandled = db.prepare(`
  SELECT 1 FROM agent_log
  WHERE source_id = ? AND substr(item_key, 1, length(?)) = ? AND status IN ('posted', 'skipped') LIMIT 1`)

async function readSite (source) {
  const starts = source.url.split(/\s+/).filter(u => /^https?:\/\//.test(u)).slice(0, MAX_START_PAGES)
  if (!starts.length) throw new Error('Informe ao menos uma URL de página do site.')
  const follow = (source.follow || '').trim()
  const items = []
  const visited = new Set(starts)
  let detailPages = 0
  for (const [i, start] of starts.entries()) {
    if (i) await sleep(PAGE_DELAY_MS)
    const host = new URL(start).host
    const html = await fetchPage(start)
    // Links de torrent na própria página listada
    items.push(...torrentItems(html, start, { title: '', description: '' }))
    if (!follow) continue
    for (const a of anchors(html, start)) {
      if (detailPages >= MAX_DETAIL_PAGES) break
      if (a.href.startsWith('magnet:') || visited.has(a.href) || !a.href.includes(follow)) continue
      if (new URL(a.href).host !== host) continue
      visited.add(a.href)
      // Página já resolvida em rodadas anteriores: nem baixa de novo
      if (pageHandled.get(source.id, `${a.href}#`, `${a.href}#`)) continue
      detailPages++
      await sleep(PAGE_DELAY_MS)
      try {
        const page = await fetchPage(a.href)
        items.push(...torrentItems(page, a.href, { title: pageTitle(page) || a.text, description: pageDescription(page), keyPrefix: a.href }))
      } catch {}
    }
  }
  const unique = new Map(items.map(it => [it.key, it]))
  return [...unique.values()]
}

const READERS = { rss: readRss, archive: readArchive, link: readLink, site: readSite }

// ---------- Classificação pela IA ----------

const SYSTEM_PROMPT = `Você é o AnonyBot, o uploader automático da comunidade TheAnonyBay (um cliente de torrent em português do Brasil).
Você recebe um item de uma fonte de torrents cadastrada pelo admin e responde SOMENTE com um objeto JSON, sem texto antes ou depois:
{
  "category": um de ${JSON.stringify(CATEGORIES)},
  "ptbr": "dublado" | "dual" | "legendado" | "nacional" | "nao_se_aplica" | "nao",
  "title": título limpo e legível (nome oficial em português se for conhecido, sem tags de release, sem pontos no lugar de espaços),
  "episode": "S02E05", "Temporada 2" ou null,
  "quality": "1080p", "720p", "4K" ou null,
  "description": 2 a 4 frases em português do Brasil apresentando o conteúdo para a comunidade (não invente elenco ou fatos que não estão no item),
  "tmdb": { "query": título original para buscar no TMDB, "year": ano ou null, "type": "movie" | "tv" } ou null se não for filme/série,
  "adult": true se for conteúdo adulto/pornográfico, senão false
}
Como decidir "ptbr":
- "dublado": áudio em português (DUBLADO, PT-BR, áudio português, "Português" como idioma do áudio).
- "dual": DUAL AUDIO / DUAL ÁUDIO / multi-áudio incluindo português.
- "legendado": LEGENDADO PT-BR, legendas em português, ou arquivos de legenda .srt/.ass com pt, por, pt-BR ou portuguese no nome.
- "nacional": produção originalmente falada em português (do Brasil ou de Portugal). Se os metadados da fonte dizem que o idioma é português (Portuguese, por, pt), trate como "nacional" ou "dublado".
- "nao_se_aplica": software, jogos, música, livros e outros em que o idioma não é o ponto principal.
- "nao": filme/série/animação/documentário sem nenhuma indicação de áudio ou legenda em português.`

function itemPrompt (source, item, info) {
  const files = (info.files || []).slice(0, 40).map(f => `${f.path} (${Math.round(f.length / 1048576)} MB)`).join('\n')
  return [
    `Fonte: ${source.name}${source.category !== 'auto' ? ` (o admin definiu o canal "${source.category}")` : ''}`,
    `Título na fonte: ${item.title || '(sem título)'}`,
    `Nome do torrent: ${info.name || '(desconhecido)'}`,
    item.description && `Descrição na fonte: ${item.description.slice(0, 1500)}`,
    item.hints && `Metadados: ${JSON.stringify(item.hints)}`,
    files && `Arquivos:\n${files}`
  ].filter(Boolean).join('\n\n')
}

async function askLlm (prompt) {
  const res = await fetch(`${LLM_URL}/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(60000),
    headers: { authorization: `Bearer ${LLM_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: LLM_MODEL,
      temperature: 0,
      max_tokens: 800,
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: prompt }]
    })
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`IA: ${data.error?.message || `HTTP ${res.status}`}`)
  const text = data.choices?.[0]?.message?.content || ''
  const json = /\{[\s\S]*\}/.exec(text)?.[0]
  if (!json) throw new Error('A IA não devolveu um JSON.')
  return JSON.parse(json)
}

/** Sem chave de IA: regras simples pelas tags do nome (DUBLADO, DUAL, LEGENDADO, PT-BR…). */
function heuristicClassify (source, item, info) {
  const text = `${item.title} ${info.name || ''} ${item.description} ${(info.files || []).map(f => f.path).join(' ')} ${item.hints?.language || ''}`
  const ptbr = /\bdual\b|multi[- ]?audio/i.test(text) ? 'dual'
    : /dublad|pt[-_. ]?br|portugu[eê]s|\bpor\b/i.test(text) ? 'dublado'
      : /legendad|\.(pt|por|pt-br|ptbr)\.(srt|ass)/i.test(text) ? 'legendado'
        : 'nao'
  const guess = guessFromName(info.name || item.title)
  return {
    category: source.category !== 'auto' ? source.category : guess.type === 'tv' ? 'series' : 'filmes',
    ptbr,
    title: guess.query || item.title || info.name,
    episode: /\bS\d{1,2}E\d{1,3}\b/i.exec(text)?.[0]?.toUpperCase() || null,
    quality: /\b(2160p|1080p|720p|480p|4k)\b/i.exec(text)?.[0] || null,
    description: item.description || '',
    tmdb: { query: guess.query, year: guess.year, type: guess.type },
    adult: false
  }
}

// ---------- Execução ----------

const alreadyHandled = db.prepare(`
  SELECT
    SUM(status IN ('posted', 'skipped')) AS done,
    SUM(status = 'error') AS errors
  FROM agent_log WHERE source_id = ? AND item_key = ?`)
const logStmt = db.prepare('INSERT INTO agent_log (source_id, item_key, infohash, title, status, reason) VALUES (?, ?, ?, ?, ?, ?)')
const log = (source, item, status, { infohash = null, title = null, reason = null } = {}) =>
  logStmt.run(source.id, String(item.key).slice(0, 1000), infohash, (title || item.title || '').slice(0, 300) || null, status, reason ? String(reason).slice(0, 500) : null)

/** Baixa o .torrent (ou lê o magnet) de um item e devolve os dados dele. */
async function loadTorrent (item) {
  let torrentFile = null
  if (item.torrentUrl) {
    try { torrentFile = await fetchTorrentFile(item.torrentUrl) } catch (err) { if (!item.magnet) throw err }
  }
  const info = torrentFile
    ? await parseTorrentFile(torrentFile)
    : { infohash: infohashFromMagnet(item.magnet), name: new URLSearchParams(item.magnet.slice(item.magnet.indexOf('?') + 1)).get('dn'), files: null, size: null }
  return { torrentFile, info }
}

const inCatalog = (infohash) => !!db.prepare('SELECT 1 FROM torrents WHERE infohash = ?').get(infohash)

/** Classificação (IA ou regras) + TMDB: canal, PT-BR, título final e descrição. */
async function analyze (source, item, info) {
  const ai = llmEnabled() ? await askLlm(itemPrompt(source, item, info)) : heuristicClassify(source, item, info)
  const category = source.category !== 'auto' ? source.category : CATEGORIES.includes(ai.category) ? ai.category : 'outros'
  let tmdb = null
  let base = String(ai.title || item.title || info.name || '').trim()
  if (ai.tmdb?.query && tmdbEnabled() && VIDEO_CATEGORIES.includes(category)) {
    const type = ai.tmdb.type === 'tv' ? 'tv' : 'movie'
    let [hit] = await searchTmdb(ai.tmdb.query, type, ai.tmdb.year || undefined).catch(() => [])
    if (!hit && ai.tmdb.year) [hit] = await searchTmdb(ai.tmdb.query, type).catch(() => [])
    if (hit) {
      tmdb = { type: hit.type, id: hit.id, poster: hit.poster, overview: hit.overview, year: hit.year }
      base = `${hit.title}${hit.year ? ` (${hit.year})` : ''}`
    }
  }
  return {
    ai,
    category,
    tmdb,
    adult: !!ai.adult || category === 'adulto',
    ptbrOk: PTBR_OK.includes(ai.ptbr),
    title: [base, ai.episode, ai.quality, PTBR_TAGS[ai.ptbr]].filter(Boolean).join(' '),
    suffix: [ai.episode, ai.quality, PTBR_TAGS[ai.ptbr]].filter(Boolean).join(' '),
    description: String(ai.description || '').trim()
  }
}

/** Grava o post no catálogo assinado pela chave do bot e espalha pela rede. */
async function publishAsBot ({ torrentFile, magnet, title, description, category, tmdb, cover }) {
  const content = await prepareTorrent({ torrentFile, magnet: torrentFile ? null : magnet, title, description, category, tmdb: tmdb ? { type: tmdb.type, id: tmdb.id } : null, cover })
  // Passa pelo JSON como passaria pela rede (remove campos undefined antes de assinar)
  const event = signEvent(botIdentity, 'post', JSON.parse(JSON.stringify(content)))
  if (!gossip.publish(event)) throw new Error('A rede recusou o post (limite anti-spam?).')
  return content
}

async function processItem (source, item, ctx) {
  const seen = alreadyHandled.get(source.id, String(item.key).slice(0, 1000))
  if (seen.done || seen.errors >= MAX_ERRORS_PER_ITEM) return
  ctx.examined++

  const { torrentFile, info } = await loadTorrent(item)
  if (!info.infohash) return log(source, item, 'skipped', { reason: 'Magnet inválido.' })
  if (inCatalog(info.infohash)) return log(source, item, 'skipped', { infohash: info.infohash, reason: 'Já está no catálogo.' })

  if (llmEnabled() && ctx.aiCalls >= ctx.maxAiCalls) { ctx.stop = true; return }
  ctx.aiCalls++
  const a = await analyze(source, item, info)
  if (a.adult) return log(source, item, 'skipped', { infohash: info.infohash, title: a.ai.title, reason: 'Conteúdo adulto não é postado pelo agente.' })
  if (source.require_ptbr && VIDEO_CATEGORIES.includes(a.category) && !a.ptbrOk) {
    return log(source, item, 'skipped', { infohash: info.infohash, title: a.ai.title, reason: 'Sem áudio ou legenda em português.' })
  }
  const description = [
    a.description,
    item.hints?.license && `Licença: ${item.hints.license}`,
    `Postado automaticamente pelo ${BOT_NAME} · fonte: ${source.name}${item.link ? ` (${item.link})` : ''}`
  ].filter(Boolean).join('\n\n')

  if (ctx.dryRun) {
    ctx.previews++
    return log(source, item, 'preview', { infohash: info.infohash, title: a.title, reason: `${a.category} · ${a.ai.ptbr}${a.tmdb ? ' · TMDB ✓' : ''}` })
  }

  let content
  try {
    content = await publishAsBot({ torrentFile, magnet: item.magnet, title: a.title, description, category: a.category, tmdb: a.tmdb })
  } catch (err) {
    if (err.statusCode === 409) return log(source, item, 'skipped', { infohash: info.infohash, title: a.title, reason: 'Já está no catálogo.' })
    throw err
  }
  ctx.posted++
  log(source, item, 'posted', { infohash: content.infohash, title: content.title })
}

// ---------- Postar por link (colar → prévia → postar) ----------

const LINK_SOURCE = { id: null, name: 'link colado', category: 'auto', require_ptbr: 0 }
const linkError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode })

/** Analisa um magnet ou link de .torrent e devolve a prévia do post, sem postar nada. */
export async function previewLink (url) {
  const [item] = await readLink({ url: String(url || '') })
  const { info } = await loadTorrent(item)
  if (!info.infohash) throw linkError('Magnet inválido.')
  if (inCatalog(info.infohash)) throw linkError('Esse torrent já está no catálogo.', 409)
  const a = await analyze(LINK_SOURCE, item, info)
  if (a.adult) throw linkError('Conteúdo adulto não é postado pelo agente. Poste pela tela normal, com a declaração de consentimento.')
  return {
    url: item.magnet || item.torrentUrl,
    infohash: info.infohash,
    name: info.name,
    size: info.size || null,
    fileCount: info.files?.length ?? null,
    files: (info.files || []).slice(0, 15),
    title: a.title,
    suffix: a.suffix,
    category: a.category,
    ptbr: a.ai.ptbr,
    ptbrOk: a.ptbrOk,
    video: VIDEO_CATEGORIES.includes(a.category),
    description: a.description,
    tmdb: a.tmdb
  }
}

const MAX_COVER_BYTES = 3 * 1024 * 1024

/** Baixa uma imagem de capa (o post guarda uma cópia, para a capa não sumir se o link cair). */
async function downloadCover (url) {
  if (!/^https?:\/\//.test(url)) throw linkError('A URL da capa precisa começar com http:// ou https://.')
  const res = await fetchWithTimeout(url)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX_COVER_BYTES) throw linkError('A capa pode ter no máximo 3 MB.')
  return buf.toString('base64')
}

/**
 * Posta como AnonyBot o link analisado, com os campos que o admin revisou na prévia.
 * Capa: `cover` (arquivo enviado, base64) ou `coverUrl` (baixada aqui); sem nenhuma, fica a do TMDB.
 */
export async function postLink ({ url, title, category, description, tmdb, cover, coverUrl }) {
  ensureBotAccount()
  const [item] = await readLink({ url: String(url || '') })
  const { torrentFile } = await loadTorrent(item)
  if (!CATEGORIES.includes(category) || category === 'adulto') throw linkError('Canal inválido.')
  const content = await publishAsBot({
    torrentFile,
    magnet: item.magnet,
    title: String(title || '').trim(),
    description: [String(description || '').trim(), `Postado pelo ${BOT_NAME}.`].filter(Boolean).join('\n\n'),
    category,
    tmdb: tmdb?.id ? tmdb : null,
    cover: cover || (coverUrl && coverUrl !== tmdb?.poster ? await downloadCover(coverUrl) : undefined)
  })
  logStmt.run(null, item.key.slice(0, 1000), content.infohash, content.title.slice(0, 300), 'posted', 'link colado')
  return { infohash: content.infohash, title: content.title }
}

const state = { running: false, lastRunAt: null, lastSummary: null }
export const agentState = () => ({ ...state, settings: agentSettings(), llm: llmEnabled(), model: LLM_MODEL, tmdb: tmdbEnabled(), bot: BOT_NAME })

/** Roda o agente em todas as fontes ativas (ou só em uma). */
export async function runAgent ({ sourceId } = {}) {
  if (state.running) throw Object.assign(new Error('O agente já está rodando.'), { statusCode: 409 })
  state.running = true
  const settings = agentSettings()
  const ctx = { posted: 0, previews: 0, examined: 0, errors: 0, aiCalls: 0, maxAiCalls: settings.maxPerRun * 4, dryRun: settings.dryRun, stop: false }
  try {
    ensureBotAccount()
    const sources = sourceId
      ? db.prepare('SELECT * FROM agent_sources WHERE id = ?').all(sourceId)
      : db.prepare('SELECT * FROM agent_sources WHERE enabled = 1 ORDER BY id').all()
    for (const source of sources) {
      if (ctx.posted >= settings.maxPerRun || ctx.stop) break
      const before = { posted: ctx.posted, previews: ctx.previews, errors: ctx.errors }
      let result
      try {
        const items = await READERS[source.type](source)
        for (const item of items) {
          if (ctx.posted >= settings.maxPerRun || ctx.stop) break
          try {
            await processItem(source, item, ctx)
          } catch (err) {
            ctx.errors++
            log(source, item, 'error', { reason: err.message })
          }
        }
        result = `${items.length} itens · ${ctx.posted - before.posted} postados` +
          (ctx.dryRun ? ` · ${ctx.previews - before.previews} em teste` : '') +
          (ctx.errors - before.errors ? ` · ${ctx.errors - before.errors} erros` : '')
      } catch (err) {
        ctx.errors++
        result = `Erro: ${err.message}`
      }
      db.prepare("UPDATE agent_sources SET last_run_at = CAST(strftime('%s', 'now') AS INTEGER), last_result = ? WHERE id = ?").run(result, source.id)
    }
    const { stop, maxAiCalls, ...summary } = ctx
    state.lastSummary = summary
    return summary
  } finally {
    state.running = false
    state.lastRunAt = Date.now()
  }
}

/** Agendador: confere a cada minuto se já passou o intervalo configurado. */
export function startAgent () {
  setInterval(() => {
    const s = agentSettings()
    if (!s.enabled || state.running) return
    if (state.lastRunAt && Date.now() - state.lastRunAt < s.intervalMin * 60000) return
    runAgent().then(r => console.log(`[agente] ${r.posted} postados, ${r.errors} erros`)).catch(err => console.error('[agente]', err.message))
  }, 60000).unref()
  if (agentSettings().enabled) console.log(`[agente] ${BOT_NAME} ligado (a cada ${agentSettings().intervalMin} min, modelo ${LLM_MODEL}).`)
}
