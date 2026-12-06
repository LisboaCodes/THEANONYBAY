// Cadastro de torrents no catálogo (via .torrent ou magnet), capas e metadados.
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { db, coversDir } from './db.js'
import { CATEGORIES, infohashFromMagnet } from './util.js'
import { tmdbDetails } from './tmdb.js'
import { PUBLIC_URL, buildMagnet, parseTorrentFile, torrentFilePath } from './tracker.js'

const MAX_TORRENT_BYTES = 10 * 1024 * 1024
const MAX_COVER_BYTES = 3 * 1024 * 1024

const httpError = (statusCode, message, extra) => Object.assign(new Error(message), { statusCode, ...extra })

/** Lê um magnet, removendo qualquer announce do nosso tracker (que carregaria a passkey de alguém). */
function parseMagnet (magnet) {
  const infohash = infohashFromMagnet(magnet)
  if (!infohash) throw httpError(400, 'Magnet link inválido.')
  const params = new URLSearchParams(magnet.slice(magnet.indexOf('?') + 1))
  const trackers = params.getAll('tr').filter(u => !u.startsWith(`${PUBLIC_URL}/announce`))
  const name = params.get('dn') || null
  const extras = [...params.getAll('ws').map(u => `&ws=${encodeURIComponent(u)}`), ...params.getAll('xs').map(u => `&xs=${encodeURIComponent(u)}`)]
  return { infohash, name, size: null, files: null, trackers, magnet: buildMagnet(infohash, name, trackers) + extras.join('') }
}

/** Salva uma capa enviada em base64 (PNG, JPEG ou WebP). Retorna o caminho público. */
export function saveCover (base64) {
  const buf = Buffer.from(String(base64).replace(/^data:[^,]+,/, ''), 'base64')
  if (buf.length > MAX_COVER_BYTES) throw httpError(400, 'A capa pode ter no máximo 3 MB.')
  const ext = buf[0] === 0x89 && buf[1] === 0x50 ? 'png'
    : buf[0] === 0xff && buf[1] === 0xd8 ? 'jpg'
      : buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP' ? 'webp'
        : null
  if (!ext) throw httpError(400, 'A capa precisa ser PNG, JPEG ou WebP.')
  const name = `${randomBytes(12).toString('hex')}.${ext}`
  fs.writeFileSync(path.join(coversDir, name), buf)
  return `/covers/${name}`
}

/**
 * Prepara o conteúdo de um post: lê o .torrent (ou magnet), guarda o arquivo e a capa e busca no TMDB.
 * Não grava no catálogo: o post só existe quando o autor assina o evento `post` com esse conteúdo.
 */
export async function prepareTorrent ({ torrentFile, magnet, title, description = '', category = 'outros', tmdb, cover }) {
  let info
  if (torrentFile) {
    const buf = Buffer.isBuffer(torrentFile) ? torrentFile : Buffer.from(String(torrentFile), 'base64')
    if (buf.length > MAX_TORRENT_BYTES) throw httpError(400, 'Arquivo .torrent grande demais.')
    info = { ...(await parseTorrentFile(buf)), buf }
  } else if (magnet) {
    info = parseMagnet(magnet)
  } else {
    throw httpError(400, 'Envie um arquivo .torrent ou um magnet link.')
  }

  if (!CATEGORIES.includes(category)) throw httpError(400, 'Categoria inválida.')
  if (db.prepare('SELECT 1 FROM torrents WHERE infohash = ?').get(info.infohash)) {
    throw httpError(409, 'Esse torrent já foi postado na comunidade.', { infohash: info.infohash })
  }

  const meta = tmdb?.id ? await tmdbDetails(tmdb.type, tmdb.id) : {}
  const finalTitle = String(title || (meta.title ? `${meta.title}${meta.year ? ` (${meta.year})` : ''}` : info.name) || '').trim()
  if (finalTitle.length < 2) throw httpError(400, 'Dê um título ao torrent.')
  const poster = cover ? saveCover(cover) : meta.poster_url ?? null

  if (info.buf) fs.writeFileSync(torrentFilePath(info.infohash), info.buf)
  const { title: _t, ...metaFields } = meta
  return {
    infohash: info.infohash,
    title: finalTitle.slice(0, 200),
    category,
    description: String(description).slice(0, 5000),
    magnet: info.magnet,
    size: info.size,
    files: info.files,
    trackers: info.trackers,
    meta: { ...metaFields, poster_url: poster }
  }
}
