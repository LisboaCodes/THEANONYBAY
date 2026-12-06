import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, onReconnect } from '../lib/api.js'
import { withFallback } from '../lib/p2p.js'
import { CATEGORY_LABELS } from '../lib/format.js'
import { CATEGORY_ICONS } from '../App.jsx'
import PostCard from '../components/PostCard.jsx'
import AgeGate from '../components/AgeGate.jsx'
import { usePrefs } from '../lib/prefs.js'

const SORTS = [
  ['hot', '🔥 Em alta'],
  ['new', '🆕 Novos'],
  ['seeded', '⇅ Mais seeds'],
  ['top', '★ Melhores'],
  ['discussed', '💬 Comentados']
]

export default function Feed () {
  const [params, setParams] = useSearchParams()
  const category = params.get('c') || ''
  const q = params.get('q') || ''
  const sort = params.get('s') || 'hot'
  const [rows, setRows] = useState(null)
  const [offline, setOffline] = useState(false)
  const [error, setError] = useState(null)
  const prefs = usePrefs()
  const gated = category === 'adulto' && !prefs.showAdult
  // Recarrega sozinho quando um servidor volta a responder
  const [reconnects, setReconnects] = useState(0)
  useEffect(() => onReconnect(() => setReconnects(n => n + 1)), [])

  useEffect(() => {
    if (gated) return
    setRows(null)
    setError(null)
    const query = { q, category, sort, ...(prefs.showAdult ? { adult: '1' } : {}) }
    withFallback(() => api(`/torrents?${new URLSearchParams(query)}`), () => window.anony.p2p.feed(query))
      .then(({ data, offline }) => { setRows(data); setOffline(offline) })
      .catch(err => setError(err.message))
  }, [q, category, sort, gated, prefs.showAdult, reconnects])

  const setSort = (s) => {
    const next = new URLSearchParams(params)
    next.set('s', s)
    setParams(next)
  }

  if (gated) return <AgeGate />

  return (
    <div className="feed">
      <div className="feed-head">
        {category
          ? <h1>{CATEGORY_ICONS[category]} <span className="muted">#</span>{(CATEGORY_LABELS[category] || category).toLowerCase()}</h1>
          : <h1>Início</h1>}
        {q && <div className="muted">Resultados para “{q}” · <Link to={category ? `/?c=${category}` : '/'}>limpar</Link></div>}
      </div>

      <div className="sort-tabs">
        {SORTS.map(([key, label]) => (
          <button key={key} className={sort === key ? 'active' : ''} onClick={() => setSort(key)}>{label}</button>
        ))}
      </div>

      {offline && (
        <div className="banner">
          <b>Servidor fora do ar.</b> Mostrando o catálogo direto da rede P2P: seeders e downloads ficam indisponíveis até ele voltar.
        </div>
      )}
      {error && <div className="error">{error}</div>}
      {!rows && !error && [0, 1, 2].map(i => <div key={i} className="post skeleton" />)}
      {rows?.length === 0 && (
        <div className="empty-state">
          <div className="empty-icon">📭</div>
          Nada por aqui ainda. <Link to="/post">Poste o primeiro torrent</Link>.
        </div>
      )}
      <div className="post-list">
        {rows?.map(t => <PostCard key={t.infohash} t={t} />)}
      </div>
    </div>
  )
}
