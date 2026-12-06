import { mediaUrl } from '../lib/api.js'

/** Capa do torrent; sem imagem, mostra um cartaz gerado com as iniciais. */
export default function Poster ({ url, title, className = '' }) {
  const src = mediaUrl(url)
  if (src) return <img className={`poster ${className}`} src={src} alt={title} loading="lazy" />
  // Iniciais das palavras relevantes: "Tears of Steel (2012)" -> "TS"
  const words = (title || '?').replace(/[([].*?[)\]]/g, '').split(/\s+/).filter(w => /^[\p{L}\d]/u.test(w))
  const significant = words.filter(w => w.length > 2)
  const initials = ((significant.length ? significant : words).slice(0, 2).map(w => w[0]).join('') || '?').toUpperCase()
  let hue = 0
  for (const c of title || '') hue = (hue * 31 + c.charCodeAt(0)) % 360
  return (
    <div className={`poster poster-fallback ${className}`} style={{ background: `linear-gradient(160deg, hsl(${20 + hue % 30} 45% 42%), hsl(${15 + hue % 20} 50% 22%))` }}>
      <span>{initials}</span>
    </div>
  )
}
