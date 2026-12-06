// Eventos assinados da rede P2P (usado pelo servidor e pelo app).
// Cada ação da comunidade (postar, comentar, votar…) é um evento assinado com ed25519.
// Qualquer peer verifica a assinatura sem precisar do servidor.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'

export const TOPIC = createHash('sha256').update('theanonybay:community:v1').digest()

const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex') // cabeçalho DER de chave pública ed25519
const MAX_EVENT_BYTES = 64 * 1024
const HEX40 = /^[a-f0-9]{40}$/
const HEX64 = /^[a-f0-9]{64}$/

export const CATEGORIES = ['filmes', 'series', 'animacao', 'documentarios', 'jogos', 'software', 'musica', 'livros', 'outros']

export function generateIdentity () {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).subarray(SPKI_PREFIX.length).toString('hex'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' })
  }
}

const keyCache = new Map()
function publicKeyObject (hex) {
  let key = keyCache.get(hex)
  if (!key) {
    key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(hex, 'hex')]), format: 'der', type: 'spki' })
    if (keyCache.size > 5000) keyCache.clear()
    keyCache.set(hex, key)
  }
  return key
}

const serialize = (e) => JSON.stringify([e.pubkey, e.created_at, e.kind, e.content])
const sha256 = (s) => createHash('sha256').update(s).digest('hex')
export const nowSeconds = () => Math.floor(Date.now() / 1000)

export function signEvent (identity, kind, content, createdAt = nowSeconds()) {
  const base = { pubkey: identity.publicKey, created_at: createdAt, kind, content }
  const id = sha256(serialize(base))
  const sig = sign(null, Buffer.from(id, 'hex'), createPrivateKey(identity.privateKey)).toString('hex')
  return { id, ...base, sig }
}

// Assinatura de texto livre, usada só para provar a posse da chave ao vincular a conta.
// O prefixo impede que essa função seja usada para assinar um evento forjado.
export const LINK_PREFIX = 'anonybay-link:'
export function signText (identity, text) {
  if (!text.startsWith(LINK_PREFIX)) throw new Error('Texto não permitido para assinatura.')
  return sign(null, Buffer.from(text), createPrivateKey(identity.privateKey)).toString('hex')
}
export function verifyText (pubkey, text, sig) {
  try { return HEX64.test(pubkey) && verify(null, Buffer.from(text), publicKeyObject(pubkey), Buffer.from(sig, 'hex')) } catch { return false }
}

const isStr = (v, max) => typeof v === 'string' && v.length <= max
const isOptStr = (v, max) => v == null || isStr(v, max)
const isNum = (v) => typeof v === 'number' && Number.isFinite(v)
const isOptNum = (v) => v == null || isNum(v)
const isImageUrl = (v) => v == null || (isStr(v, 500) && (/^https:\/\//.test(v) || /^\/covers\/[a-f0-9]{24}\.(png|jpg|webp)$/.test(v)))

function validMeta (m) {
  if (m == null) return true
  return typeof m === 'object' &&
    isOptNum(m.tmdb_id) && (m.tmdb_type == null || ['movie', 'tv'].includes(m.tmdb_type)) &&
    isOptNum(m.year) && isOptStr(m.overview, 5000) && isOptStr(m.genres, 300) && isOptNum(m.runtime) &&
    isOptNum(m.tmdb_rating) && isImageUrl(m.poster_url) && isImageUrl(m.backdrop_url)
}

const VALIDATORS = {
  post: (c) => HEX40.test(c.infohash) && isStr(c.title, 200) && c.title.trim().length >= 2 &&
    CATEGORIES.includes(c.category) && isOptStr(c.description, 5000) &&
    isStr(c.magnet, 4000) && c.magnet.startsWith('magnet:?') && isOptNum(c.size) &&
    (c.files == null || (Array.isArray(c.files) && c.files.length <= 2000 && c.files.every(f => isStr(f.path, 1000) && isNum(f.length)))) &&
    (c.trackers == null || (Array.isArray(c.trackers) && c.trackers.length <= 50 && c.trackers.every(t => isStr(t, 500)))) &&
    validMeta(c.meta),
  comment: (c) => HEX40.test(c.target) && isStr(c.body, 2000) && c.body.trim().length > 0 && isOptNum(c.videoTime),
  vote: (c) => HEX40.test(c.target) && (c.value === 1 || c.value === 0),
  rating: (c) => HEX40.test(c.target) && Number.isInteger(c.score) && c.score >= 1 && c.score <= 5,
  profile: (c) => isOptStr(c.bio, 500),
  // Moderação: só vale se assinada por uma chave de moderação confiável
  mod: (c) => HEX40.test(c.target) && ['hide', 'unhide', 'edit'].includes(c.action) &&
    (c.action !== 'edit' || (typeof c.changes === 'object' && c.changes !== null &&
      isOptStr(c.changes.title, 200) && isOptStr(c.changes.description, 5000) &&
      (c.changes.category == null || CATEGORIES.includes(c.changes.category)) && validMeta(c.changes.meta))),
  // Certificado: o servidor afirma "a chave X é o usuário Y" (como os cert providers do ZeroNet)
  cert: (c) => HEX64.test(c.pubkey) && /^[a-zA-Z0-9_]{3,20}$/.test(c.username) && ['user', 'mod', 'admin'].includes(c.role)
}

/** Verifica formato, id e assinatura. Retorna true se o evento é válido. */
export function verifyEvent (e) {
  try {
    if (!e || typeof e !== 'object') return false
    if (!HEX64.test(e.id) || !HEX64.test(e.pubkey) || typeof e.sig !== 'string' || !Number.isInteger(e.created_at)) return false
    if (e.created_at > nowSeconds() + 600) return false // nada "do futuro"
    const validate = VALIDATORS[e.kind]
    if (!validate || typeof e.content !== 'object' || e.content === null || !validate(e.content)) return false
    const serialized = serialize(e)
    if (serialized.length > MAX_EVENT_BYTES) return false
    if (sha256(serialized) !== e.id) return false
    return verify(null, Buffer.from(e.id, 'hex'), publicKeyObject(e.pubkey), Buffer.from(e.sig, 'hex'))
  } catch {
    return false
  }
}
