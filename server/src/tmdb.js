// Integração com o TMDB (themoviedb.org): busca e detalhes de filmes/séries em pt-BR.
// Aceita tanto a "API Key" (v3) quanto o "API Read Access Token" (v4, começa com eyJ).
const KEY = process.env.TMDB_API_KEY || ''
const IMG = 'https://image.tmdb.org/t/p'

export const tmdbEnabled = () => !!KEY

async function tmdb (path, params = {}) {
  if (!KEY) throw Object.assign(new Error('TMDB não configurado (defina TMDB_API_KEY no servidor).'), { statusCode: 503 })
  const url = new URL(`https://api.themoviedb.org/3${path}`)
  url.searchParams.set('language', 'pt-BR')
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') url.searchParams.set(k, v)
  const headers = { accept: 'application/json' }
  if (KEY.startsWith('eyJ')) headers.authorization = `Bearer ${KEY}`
  else url.searchParams.set('api_key', KEY)
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) })
  if (!res.ok) throw Object.assign(new Error(`TMDB respondeu ${res.status}`), { statusCode: 502 })
  return res.json()
}

const yearOf = (date) => date ? Number(date.slice(0, 4)) : null

export async function searchTmdb (query, type = 'movie', year) {
  const isTv = type === 'tv'
  const data = await tmdb(`/search/${isTv ? 'tv' : 'movie'}`, {
    query,
    [isTv ? 'first_air_date_year' : 'year']: year
  })
  return data.results.slice(0, 12).map(r => ({
    id: r.id,
    type: isTv ? 'tv' : 'movie',
    title: r.title || r.name,
    originalTitle: r.original_title || r.original_name,
    year: yearOf(r.release_date || r.first_air_date),
    overview: r.overview,
    rating: r.vote_average,
    poster: r.poster_path ? `${IMG}/w342${r.poster_path}` : null
  }))
}

/** Detalhes no formato das colunas da tabela `torrents`. */
export async function tmdbDetails (type, id) {
  const isTv = type === 'tv'
  const d = await tmdb(`/${isTv ? 'tv' : 'movie'}/${Number(id)}`)
  return {
    tmdb_id: d.id,
    tmdb_type: isTv ? 'tv' : 'movie',
    title: d.title || d.name,
    year: yearOf(d.release_date || d.first_air_date),
    overview: d.overview || null,
    genres: (d.genres || []).map(g => g.name).join(', ') || null,
    runtime: d.runtime || d.episode_run_time?.[0] || null,
    tmdb_rating: d.vote_average ? Math.round(d.vote_average * 10) / 10 : null,
    poster_url: d.poster_path ? `${IMG}/w500${d.poster_path}` : null,
    backdrop_url: d.backdrop_path ? `${IMG}/w1280${d.backdrop_path}` : null
  }
}

/**
 * Tenta adivinhar título/ano/tipo a partir do nome de um release.
 * "Sintel.2010.1080p.BluRay.x264" -> { query: "Sintel", year: 2010, type: "movie" }
 * "Show.Name.S02E05.720p"         -> { query: "Show Name", year: null, type: "tv" }
 */
export function guessFromName (name = '') {
  let s = name.replace(/\.(mkv|mp4|avi|webm|m4v|mov)$/i, '').replace(/[._]+/g, ' ')
  const tv = /\bS\d{1,2}(E\d{1,3})?\b|\bseason\s*\d+|\btemporada\b/i.exec(s)
  const year = /\b(19[2-9]\d|20[0-4]\d)\b/.exec(s)
  const cut = Math.min(...[tv?.index, year?.index].filter(i => i != null && i > 0), s.length)
  s = s.slice(0, cut)
    .replace(/\b(1080p|2160p|720p|480p|4k|uhd|hdr|bluray|brrip|web-?dl|webrip|hdtv|x26[45]|h\.?26[45]|hevc|aac|dual|dublado|legendado)\b.*$/i, '')
    .replace(/[[(].*?[\])]/g, '')
    .trim()
  return { query: s, year: year ? Number(year[1]) : null, type: tv ? 'tv' : 'movie' }
}
