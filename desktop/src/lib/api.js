export const API_URL = import.meta.env.VITE_API_URL || 'http://127.0.0.1:4000'

const TOKEN_KEY = 'anonybay.token'

export const getToken = () => localStorage.getItem(TOKEN_KEY)
export const setToken = (token) => token ? localStorage.setItem(TOKEN_KEY, token) : localStorage.removeItem(TOKEN_KEY)

/** Capas enviadas ficam no servidor (/covers/…); as do TMDB já são URLs absolutas. */
export const mediaUrl = (url) => !url ? null : url.startsWith('/') ? `${API_URL}${url}` : url

/** Baixa um arquivo binário autenticado (ex.: o .torrent personalizado). */
export async function apiBytes (path) {
  const res = await fetch(`${API_URL}${path}`, { headers: { authorization: `Bearer ${getToken()}` } })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Erro ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

export async function api (path, { method = 'GET', body } = {}) {
  const headers = {}
  const token = getToken()
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'

  let res
  try {
    res = await fetch(`${API_URL}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  } catch {
    throw new Error('Não foi possível falar com o servidor da comunidade.')
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(data.error || `Erro ${res.status}`), { status: res.status, data })
  return data
}
