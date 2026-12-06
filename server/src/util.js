import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const scryptAsync = promisify(scrypt)

export const newPasskey = () => randomBytes(16).toString('hex')

export async function hashPassword (password) {
  const salt = randomBytes(16).toString('hex')
  const hash = await scryptAsync(password, salt, 64)
  return `${salt}:${hash.toString('hex')}`
}

export async function verifyPassword (password, stored) {
  const [salt, hex] = stored.split(':')
  const hash = await scryptAsync(password, salt, 64)
  return timingSafeEqual(hash, Buffer.from(hex, 'hex'))
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function base32ToHex (str) {
  let bits = ''
  for (const c of str.toUpperCase()) bits += BASE32.indexOf(c).toString(2).padStart(5, '0')
  let hex = ''
  for (let i = 0; i + 4 <= bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16)
  return hex
}

/** Extrai o infohash (hex, minúsculo) de um magnet link. Retorna null se inválido. */
export function infohashFromMagnet (magnet) {
  const m = /xt=urn:btih:([a-f0-9]{40}|[a-z2-7]{32})(?:&|$)/i.exec(magnet || '')
  if (!m) return null
  return (m[1].length === 32 ? base32ToHex(m[1]) : m[1]).toLowerCase()
}

const GB = 1024 ** 3
// Usuário novo pode assistir à vontade até baixar 5 GB; depois disso precisa manter ratio mínimo
export const STREAM_GRACE_BYTES = 5 * GB
export const STREAM_MIN_RATIO = 0.3

export function publicProfile (u, uploadsCount = 0) {
  const ratio = u.downloaded > 0 ? u.uploaded / u.downloaded : null
  const points = Math.floor(u.seed_seconds / 3600) + Math.floor(u.uploaded / GB) * 5 + uploadsCount * 10
  return {
    id: u.id,
    username: u.username,
    role: u.role,
    bio: u.bio,
    uploaded: u.uploaded,
    downloaded: u.downloaded,
    ratio,
    seedHours: Math.round(u.seed_seconds / 360) / 10,
    points,
    uploadsCount,
    canStream: u.downloaded < STREAM_GRACE_BYTES || (ratio ?? 0) >= STREAM_MIN_RATIO,
    createdAt: u.created_at
  }
}

export const CATEGORIES = ['filmes', 'series', 'animacao', 'documentarios', 'jogos', 'software', 'musica', 'livros', 'outros', 'adulto']

// Tipos de denúncia; os prioritários ocultam o conteúdo automaticamente após 2 denúncias distintas
export const REPORT_KINDS = ['fake', 'virus', 'copyright', 'nonconsensual', 'minor', 'spam', 'other']
export const PRIORITY_REPORT_KINDS = ['nonconsensual', 'minor']
export const AUTO_HIDE_REPORTS = 2
