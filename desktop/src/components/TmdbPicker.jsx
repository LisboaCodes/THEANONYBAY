import { useEffect, useState } from 'react'
import { api } from '../lib/api.js'

/**
 * Busca no TMDB. Com `guessName`, já pesquisa a partir do nome do arquivo/release.
 * Chama onSelect({ id, type, title, year, poster, overview }) ou onSelect(null) para desmarcar.
 */
export default function TmdbPicker ({ guessName, selected, onSelect }) {
  const [query, setQuery] = useState('')
  const [type, setType] = useState('movie')
  const [year, setYear] = useState('')
  const [results, setResults] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    if (!guessName) return
    setBusy(true)
    api(`/tmdb/guess?name=${encodeURIComponent(guessName)}`)
      .then(({ guess, results }) => {
        setQuery(guess.query)
        setType(guess.type)
        setYear(guess.year || '')
        setResults(results)
        if (results[0] && !selected) onSelect(results[0])
      })
      .catch(err => setError(err.message))
      .finally(() => setBusy(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guessName])

  const search = async (e) => {
    e?.preventDefault()
    setBusy(true)
    setError(null)
    try {
      setResults(await api(`/tmdb/search?${new URLSearchParams({ q: query, type, year })}`))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="tmdb">
      <div className="tmdb-search">
        <input placeholder="Título do filme ou série" value={query} onChange={e => setQuery(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && search(e)} />
        <input className="tmdb-year" placeholder="Ano" value={year} onChange={e => setYear(e.target.value.replace(/\D/g, '').slice(0, 4))} />
        <select value={type} onChange={e => setType(e.target.value)}>
          <option value="movie">Filme</option>
          <option value="tv">Série</option>
        </select>
        <button type="button" className="btn" onClick={search} disabled={busy || !query.trim()}>Buscar</button>
      </div>
      {error && <div className="error small">{error}</div>}
      {busy && <div className="small muted">Buscando no TMDB…</div>}
      <div className="tmdb-results">
        {results.map(r => (
          <button type="button" key={`${r.type}-${r.id}`}
            className={`tmdb-item ${selected?.id === r.id && selected?.type === r.type ? 'selected' : ''}`}
            onClick={() => onSelect(selected?.id === r.id ? null : r)} title={r.overview}>
            {r.poster ? <img src={r.poster} alt="" /> : <div className="tmdb-noimg">sem capa</div>}
            <div className="tmdb-item-title">{r.title}</div>
            <div className="small muted">{r.year || '—'}</div>
          </button>
        ))}
      </div>
      {!busy && results.length === 0 && query && <div className="small muted">Nenhum resultado. Ajuste o título ou o ano.</div>}
    </div>
  )
}
