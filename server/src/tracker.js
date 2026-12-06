// Tracker BitTorrent próprio (HTTP, com passkey por usuário) + scrape dos trackers públicos.
import fs from 'node:fs'
import path from 'node:path'
import { Client, Server } from 'bittorrent-tracker'
import bencode from 'bencode'
import parseTorrent from 'parse-torrent'
import { db, torrentsDir } from './db.js'

export const PUBLIC_URL = (process.env.PUBLIC_URL || 'http://127.0.0.1:4000').replace(/\/$/, '')
export const announceUrl = (passkey) => `${PUBLIC_URL}/announce/${passkey}`
const isOurTracker = (url) => url.startsWith(`${PUBLIC_URL}/announce`)

const SCRAPE_INTERVAL_MS = 15 * 60 * 1000
const SCRAPE_TIMEOUT_MS = 15_000
const MAX_TRACKERS_PER_TORRENT = 5

const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode })

// ---------- Tracker ----------

const isRegistered = db.prepare('SELECT 1 FROM torrents WHERE infohash = ? AND hidden = 0')

export const tracker = new Server({
  http: false, // as requisições chegam pelas rotas do Fastify (com passkey)
  udp: false,
  ws: false,
  interval: 5 * 60 * 1000,
  trustProxy: !!process.env.TRUST_PROXY,
  // Só rastreia torrents postados na comunidade e não removidos pela moderação
  filter: (infoHash, params, cb) => cb(isRegistered.get(infoHash) ? null : new Error('Torrent não registrado neste tracker.'))
})
tracker.on('warning', () => {})
tracker.on('error', err => console.error('[tracker]', err.message))

/** Seeders/leechers vistos pelo nosso tracker (em memória). */
export function trackerSwarm (infohash) {
  const swarm = tracker.torrents[infohash]
  return { seeders: swarm?.complete || 0, leechers: swarm?.incomplete || 0 }
}

/** Junta tracker próprio + scrape público. Usa o maior valor (os swarms se sobrepõem). */
export function swarmOf (row) {
  const own = trackerSwarm(row.infohash)
  return {
    seeders: Math.max(own.seeders, row.scrape_seeders || 0),
    leechers: Math.max(own.leechers, row.scrape_leechers || 0)
  }
}

export function failure (res, message) {
  res.end(bencode.encode({ 'failure reason': message }))
}

// ---------- Arquivos .torrent ----------

/** Valida e extrai informações de um .torrent enviado. */
export async function parseTorrentFile (buf) {
  let parsed
  try { parsed = await parseTorrent(buf) } catch { throw httpError(400, 'Arquivo .torrent inválido.') }
  if (!parsed?.infoHash || !parsed.info) throw httpError(400, 'Arquivo .torrent inválido.')
  const trackers = (parsed.announce || []).filter(u => !isOurTracker(u))
  return {
    infohash: parsed.infoHash,
    name: parsed.name,
    size: parsed.length,
    files: parsed.files.map(f => ({ path: f.path.replace(/\\/g, '/'), length: f.length })),
    trackers,
    magnet: buildMagnet(parsed.infoHash, parsed.name, trackers)
  }
}

export function buildMagnet (infohash, name, trackers = []) {
  return `magnet:?xt=urn:btih:${infohash}` +
    (name ? `&dn=${encodeURIComponent(name)}` : '') +
    trackers.map(tr => `&tr=${encodeURIComponent(tr)}`).join('')
}

export const torrentFilePath = (infohash) => path.join(torrentsDir, `${infohash}.torrent`)

/**
 * Devolve o .torrent com o announce pessoal do usuário em primeiro lugar,
 * mantendo os trackers públicos originais como reserva. O infohash não muda
 * porque só o dicionário externo é alterado (o `info` fica intacto).
 */
export function personalizedTorrentFile (row, passkey) {
  const dict = bencode.decode(fs.readFileSync(torrentFilePath(row.infohash)))
  const personal = announceUrl(passkey)
  dict.announce = personal
  dict['announce-list'] = [[personal], ...JSON.parse(row.trackers_json).map(u => [u])]
  return Buffer.from(bencode.encode(dict))
}

export function personalizedMagnet (row, passkey) {
  return `${row.magnet}&tr=${encodeURIComponent(announceUrl(passkey))}`
}

// ---------- Scrape dos trackers públicos ----------

function scrape (announce, infoHashes) {
  return new Promise((resolve, reject) => {
    let client = null
    const timer = setTimeout(() => { client?.destroy(); reject(new Error('timeout')) }, SCRAPE_TIMEOUT_MS)
    try {
      client = Client.scrape({ announce, infoHash: infoHashes }, (err, data) => {
        clearTimeout(timer)
        if (err) return reject(err)
        resolve(infoHashes.length === 1 ? { [infoHashes[0]]: data } : data)
      })
    } catch (err) {
      clearTimeout(timer)
      reject(err)
    }
  })
}

export async function scrapeAll () {
  const rows = db.prepare('SELECT infohash, trackers_json FROM torrents WHERE hidden = 0').all()
  const byTracker = new Map()
  for (const row of rows) {
    const trackers = JSON.parse(row.trackers_json).filter(u => /^(udp|https?):\/\//.test(u)).slice(0, MAX_TRACKERS_PER_TORRENT)
    for (const tr of trackers) {
      if (!byTracker.has(tr)) byTracker.set(tr, [])
      byTracker.get(tr).push(row.infohash)
    }
  }

  const best = new Map()
  const jobs = []
  for (const [announce, infoHashes] of byTracker) {
    for (let i = 0; i < infoHashes.length; i += 50) {
      jobs.push(scrape(announce, infoHashes.slice(i, i + 50)).then(results => {
        for (const [ih, r] of Object.entries(results || {})) {
          const prev = best.get(ih) || { seeders: 0, leechers: 0 }
          best.set(ih, { seeders: Math.max(prev.seeders, r.complete || 0), leechers: Math.max(prev.leechers, r.incomplete || 0) })
        }
      }).catch(() => {}))
    }
  }
  await Promise.all(jobs)

  const update = db.prepare('UPDATE torrents SET scrape_seeders = ?, scrape_leechers = ?, scraped_at = ? WHERE infohash = ?')
  const now = Math.floor(Date.now() / 1000)
  for (const [ih, s] of best) update.run(s.seeders, s.leechers, now, ih)
  return best.size
}

export function startScraper () {
  const run = () => scrapeAll().catch(err => console.warn('[scrape]', err.message))
  setTimeout(run, 5_000)
  setInterval(run, SCRAPE_INTERVAL_MS).unref()
}
