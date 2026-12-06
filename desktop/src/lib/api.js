import appConfig from '../../anonybay.config.json'

// ---------- Super nós com failover ----------
// A lista começa com os nós embutidos no app e cresce com os nós que o admin autoriza na rede P2P.
// Cada chamada tenta o nó atual; se ele não responder, passa para o próximo e fica nele.

const TOKEN_KEY = 'anonybay.token'
const NODE_KEY = 'anonybay.node'
const REQUEST_TIMEOUT_MS = 8000

const normalize = (url) => url.replace(/\/$/, '')
let nodes = [...new Set([import.meta.env.VITE_API_URL, ...(appConfig.nodes || [])].filter(Boolean).map(normalize))]
if (!nodes.length) nodes = ['http://127.0.0.1:4000']
let current = Math.max(0, nodes.indexOf(localStorage.getItem(NODE_KEY)))
const listeners = new Set()

export const getApiBase = () => nodes[current]
export const getNodes = () => nodes.map((url, i) => ({ url, active: i === current }))
export const onNodeChange = (cb) => { listeners.add(cb); return () => listeners.delete(cb) }

function useNode (index) {
  if (index === current) return
  current = index
  try { localStorage.setItem(NODE_KEY, nodes[current]) } catch {}
  window.anony?.setApiBase(nodes[current])
  listeners.forEach(cb => cb(nodes[current]))
}

/** Acrescenta super nós (ex.: os autorizados pelo admin que chegaram pela rede). */
export function addNodes (urls = []) {
  for (const url of urls.filter(u => /^https?:\/\//.test(u || '')).map(normalize)) {
    if (!nodes.includes(url)) nodes.push(url)
  }
}

// Quando nenhum nó responde, testa de tempos em tempos e avisa as telas assim que algum volta
const RECONNECT_MS = 5000
const reconnectListeners = new Set()
let reconnecting = false
export const onReconnect = (cb) => { reconnectListeners.add(cb); return () => reconnectListeners.delete(cb) }

function scheduleReconnect () {
  if (reconnecting) return
  reconnecting = true
  const probe = async () => {
    for (let i = 0; i < nodes.length; i++) {
      try {
        const res = await fetch(`${nodes[i]}/config`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
        if (!res.ok) continue
        reconnecting = false
        useNode(i)
        reconnectListeners.forEach(cb => cb())
        return
      } catch {}
    }
    setTimeout(probe, RECONNECT_MS)
  }
  setTimeout(probe, RECONNECT_MS)
}

/** fetch com failover: só troca de nó quando o atual não responde (erro de rede ou timeout). */
async function request (path, init = {}) {
  let lastError
  for (let attempt = 0; attempt < nodes.length; attempt++) {
    const index = (current + attempt) % nodes.length
    try {
      const res = await fetch(`${nodes[index]}${path}`, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
      useNode(index)
      return res
    } catch (err) {
      lastError = err
    }
  }
  scheduleReconnect()
  throw Object.assign(new Error('Nenhum servidor da comunidade respondeu. Mostrando o que está na rede P2P.'), { cause: lastError })
}

window.anony?.setApiBase(getApiBase())
// Super nós autorizados pelo admin que já chegaram pela rede P2P
window.anony?.p2p.status().then(s => addNodes((s.nodes || []).map(n => n.url))).catch(() => {})

// ---------- Sessão ----------

export const getToken = () => localStorage.getItem(TOKEN_KEY)
export const setToken = (token) => token ? localStorage.setItem(TOKEN_KEY, token) : localStorage.removeItem(TOKEN_KEY)

/** Capas enviadas ficam no servidor (/covers/…); as do TMDB já são URLs absolutas. */
export const mediaUrl = (url) => !url ? null : url.startsWith('/') ? `${getApiBase()}${url}` : url

/** Baixa um arquivo binário autenticado (ex.: o .torrent personalizado). */
export async function apiBytes (path) {
  const res = await request(path, { headers: { authorization: `Bearer ${getToken()}` } })
  if (!res.ok) throw Object.assign(new Error((await res.json().catch(() => ({}))).error || `Erro ${res.status}`), { status: res.status })
  return new Uint8Array(await res.arrayBuffer())
}

export async function api (path, { method = 'GET', body } = {}) {
  const headers = {}
  const token = getToken()
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data.error || `Erro ${res.status}`), { status: res.status, data })
  return data
}
