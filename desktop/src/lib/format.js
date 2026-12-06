export function bytes (n) {
  if (n == null) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return `${n.toFixed(i === 0 ? 0 : n < 10 ? 1 : 0)} ${units[i]}`
}

export const speed = (n) => `${bytes(n)}/s`

export const ratio = (r) => r == null ? '∞' : r.toFixed(2)

/** Segundos -> "1:02:03" ou "4:05" (tempo de vídeo) */
export function clock (s) {
  s = Math.max(0, Math.floor(s))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/** Duração legível: "3 min", "2 h 10 min" */
export function duration (s) {
  if (s == null) return '—'
  s = Math.floor(s)
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.floor(s / 60)} min`
  const h = Math.floor(s / 3600)
  if (h < 48) return `${h} h ${Math.floor((s % 3600) / 60)} min`
  return `${Math.floor(h / 24)} dias`
}

/** Datas do SQLite vêm em UTC no formato "YYYY-MM-DD HH:MM:SS" */
export function timeAgo (sqlDate) {
  const diff = (Date.now() - new Date(sqlDate.replace(' ', 'T') + 'Z')) / 1000
  if (diff < 60) return 'agora'
  if (diff < 3600) return `há ${Math.floor(diff / 60)} min`
  if (diff < 86400) return `há ${Math.floor(diff / 3600)} h`
  if (diff < 86400 * 30) return `há ${Math.floor(diff / 86400)} d`
  return new Date(sqlDate.replace(' ', 'T') + 'Z').toLocaleDateString('pt-BR')
}

export const CATEGORY_LABELS = {
  filmes: 'Filmes',
  series: 'Séries',
  animacao: 'Animação',
  documentarios: 'Documentários',
  jogos: 'Jogos',
  software: 'Software',
  musica: 'Música',
  livros: 'Livros',
  outros: 'Outros',
  adulto: 'Adulto (+18)'
}
