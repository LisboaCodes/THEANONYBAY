import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useTorrents } from '../lib/useTorrents.js'
import { bytes, duration, ratio, speed } from '../lib/format.js'
import { fileToBytes } from '../lib/torrent.js'

const FILTERS = [
  ['all', 'Todos'],
  ['active', 'Baixando'],
  ['seeding', 'Em seed'],
  ['paused', 'Pausados']
]

function statusOf (t) {
  if (t.paused) return { cls: 'paused', label: '⏸ Pausado' }
  if (t.done) return { cls: 'seeding', label: `● Em seed há ${duration(t.seedSeconds)}` }
  if (!t.ready) return { cls: 'waiting', label: '◌ Procurando peers…' }
  return { cls: 'downloading', label: t.mode === 'stream' ? '▶ Assistindo/baixando' : '↓ Baixando' }
}

export default function Downloads () {
  const torrents = useTorrents()
  const navigate = useNavigate()
  const [magnet, setMagnet] = useState('')
  const [message, setMessage] = useState(null)
  const [filter, setFilter] = useState('all')
  const [confirm, setConfirm] = useState(null) // { infoHash, deleteFiles }

  const run = (fn) => async (...args) => {
    setMessage(null)
    try { await fn(...args) } catch (err) { setMessage(err.message) }
  }

  const addMagnet = run(async (e) => {
    e.preventDefault()
    await window.anony.add({ magnet: magnet.trim() })
    setMagnet('')
  })

  const addTorrentFile = run(async (e) => {
    const file = e.target.files[0]
    e.target.value = ''
    if (file) await window.anony.add({ torrentFile: await fileToBytes(file) })
  })

  const remove = run(async (t, deleteFiles) => {
    await window.anony.remove(t.infoHash, deleteFiles)
    setConfirm(null)
  })

  const shown = torrents.filter(t =>
    filter === 'all' ||
    (filter === 'paused' && t.paused) ||
    (filter === 'seeding' && t.done && !t.paused) ||
    (filter === 'active' && !t.done && !t.paused))
  const totals = torrents.reduce((s, t) => ({ down: s.down + t.downloadSpeed, up: s.up + t.uploadSpeed }), { down: 0, up: 0 })

  return (
    <div className="downloads-page">
      <div className="page-head">
        <h1>Meus torrents</h1>
        <div className="speed-summary">
          <span>↓ {speed(totals.down)}</span>
          <span className="good">↑ {speed(totals.up)}</span>
        </div>
      </div>

      <form className="add-bar" onSubmit={addMagnet}>
        <input placeholder="Colar magnet link…" value={magnet} onChange={e => setMagnet(e.target.value)} />
        <button className="btn primary" disabled={!magnet.trim()}>Adicionar</button>
        <label className="btn">
          <input type="file" accept=".torrent,application/x-bittorrent" onChange={addTorrentFile} hidden />
          Abrir .torrent
        </label>
      </form>
      {message && <div className="notice">{message}</div>}

      <div className="sort-tabs">
        {FILTERS.map(([key, label]) => (
          <button key={key} className={filter === key ? 'active' : ''} onClick={() => setFilter(key)}>{label}</button>
        ))}
      </div>

      {shown.length === 0 && (
        <div className="empty-state">
          <div className="empty-icon">⇅</div>
          {torrents.length === 0 ? <>Nenhum torrent ainda. <Link to="/">Explore a comunidade</Link> para começar.</> : 'Nada nesse filtro.'}
        </div>
      )}

      <div className="dl-list">
        {shown.map(t => {
          const st = statusOf(t)
          return (
            <div key={t.infoHash} className={`dl ${t.paused ? 'is-paused' : ''}`}>
              <div className="dl-head">
                <Link to={`/t/${t.infoHash}`} className="dl-title">{t.title}</Link>
                <span className={`status ${st.cls}`}>{st.label}</span>
              </div>
              <div className="progress"><div style={{ width: `${(t.progress * 100).toFixed(1)}%` }} /></div>
              <div className="dl-stats">
                <span>{(t.progress * 100).toFixed(1)}% de {bytes(t.length)}</span>
                {!t.paused && <span>↓ {speed(t.downloadSpeed)}</span>}
                {!t.paused && <span className="good">↑ {speed(t.uploadSpeed)}</span>}
                {!t.paused && <span>{t.numPeers} peers</span>}
                <span>ratio {ratio(t.ratio)}</span>
                {!t.done && !t.paused && t.timeRemaining != null && <span>falta {duration(t.timeRemaining / 1000)}</span>}
              </div>
              <div className="dl-actions">
                {t.hasVideo && !t.paused && <button className="pill primary" onClick={() => navigate(`/watch/${t.infoHash}`)}>▶ Assistir</button>}
                {t.paused
                  ? <button className="pill" onClick={run(() => window.anony.resume(t.infoHash))}>▶ Retomar</button>
                  : <button className="pill" onClick={run(() => window.anony.pause(t.infoHash))}>⏸ Pausar</button>}
                <button className="pill" onClick={() => window.anony.openFolder(t.infoHash)}>📂 Pasta</button>
                <span className="actions-spacer" />
                {!t.done
                  ? <button className="pill danger" onClick={() => setConfirm({ infoHash: t.infoHash, deleteFiles: true })}>✕ Cancelar download</button>
                  : (
                    <>
                      <button className="pill danger" onClick={() => setConfirm({ infoHash: t.infoHash, deleteFiles: false })} disabled={!t.canRemove} title={t.removeReason || ''}>Remover</button>
                      {!t.ownFolder && (
                        <button className="pill danger" onClick={() => setConfirm({ infoHash: t.infoHash, deleteFiles: true })} disabled={!t.canRemove} title={t.removeReason || ''}>Remover e apagar</button>
                      )}
                    </>
                    )}
              </div>
              {t.done && !t.canRemove && <div className="small muted">🔒 {t.removeReason}</div>}
              {confirm?.infoHash === t.infoHash && (
                <div className="inline-form confirm">
                  <span>
                    {!t.done ? 'Cancelar o download e apagar o que já foi baixado?' : confirm.deleteFiles ? 'Parar de compartilhar e apagar os arquivos?' : 'Parar de compartilhar (os arquivos ficam no PC)?'}
                  </span>
                  <button className="btn danger" onClick={() => remove(t, confirm.deleteFiles && !t.ownFolder)}>Confirmar</button>
                  <button className="btn ghost" onClick={() => setConfirm(null)}>Voltar</button>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
