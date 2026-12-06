import { useState } from 'react'

/** Estrelas de avaliação. Com `onRate`, viram clicáveis. */
export default function Stars ({ value, onRate, size = 'md' }) {
  const [hover, setHover] = useState(null)
  const shown = hover ?? value ?? 0
  return (
    <span className={`stars stars-${size} ${onRate ? 'stars-interactive' : ''}`} onMouseLeave={() => setHover(null)}>
      {[1, 2, 3, 4, 5].map(n => (
        <span
          key={n}
          className={n <= Math.round(shown) ? 'on' : ''}
          onMouseEnter={onRate ? () => setHover(n) : undefined}
          onClick={onRate ? () => onRate(n) : undefined}
        >★</span>
      ))}
    </span>
  )
}
