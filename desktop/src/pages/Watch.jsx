import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../lib/api.js'
import { useAuth } from '../lib/auth.jsx'
import { useTorrents } from '../lib/useTorrents.js'
import { publish, withFallback } from '../lib/p2p.js'
import { bytes, clock, speed } from '../lib/format.js'
import { sourceFor } from '../lib/torrent.js'
import Comment from '../components/Comment.jsx'
import Player from '../components/Player.jsx'

export default function Watch () {
  const { infohash } = useParams()
  const [search] = useSearchParams()
  const startAt = Number(search.get('t')) || 0
  const { user } = useAuth()
  const playerRef = useRef(null)
  const [t, setT] = useState(null)
  const [stream, setStream] = useState(null)
  const [error, setError] = useState(null)
  const [comment, setComment] = useState('')
  const [now, setNow] = useState(0)
  const stats = useTorrents().find(x => x.infoHash === infohash)

  const loadTorrent = useCallback(() => withFallback(() => api(`/torrents/${infohash}`), () => window.anony.p2p.detail(infohash))
    .then(({ data, offline }) => { setT({ ...data, offline }); return { ...data, offline } })
    .catch(async err => {
      // Fora do catálogo da comunidade (adicionado direto em "Meus torrents"): toca o que já está no app
      const local = (await window.anony.list()).find(x => x.infoHash === infohash)
      if (err.status !== 404 && err.status != null) throw err
      if (!local) throw err
      const data = { infohash, title: local.title, comments: [], local: true }
      setT(data)
      return data
    }), [infohash])

  const sourceOf = async (data) => data.local ? { infoHash: infohash } : data.offline ? { magnet: data.magnet } : sourceFor(data)

  useEffect(() => {
    if (!user.canStream) return
    let cancelled = false
    loadTorrent()
      .then(async data => window.anony.stream(await sourceOf(data), data.title))
      .then(s => { if (!cancelled) setStream(s) })
      .catch(err => !cancelled && setError(err.message))
    return () => { cancelled = true }
  }, [infohash, user.canStream, loadTorrent]) // eslint-disable-line react-hooks/exhaustive-deps

  // O tempo do player muda várias vezes por segundo; os comentários só precisam do segundo inteiro
  const onTime = useCallback((sec) => setNow(prev => Math.floor(prev) === Math.floor(sec) ? prev : sec), [])

  const openExternal = async () => {
    const ok = await window.anony.openExternalPlayer(infohash).catch(() => false)
    if (!ok) setError('Não encontrei o VLC instalado. Instale o VLC (videolan.org) para tocar esse formato.')
  }

  const sendComment = async (e) => {
    e.preventDefault()
    if (!comment.trim()) return
    await publish('comment', { target: infohash, body: comment.trim(), videoTime: Math.floor(now) })
    setComment('')
    loadTorrent()
  }

  if (!user.canStream) {
    return (
      <div className="card">
        <h2>Seu ratio está baixo</h2>
        <p>Depois de 5 GB baixados, a comunidade pede ratio mínimo de 0.3 para assistir no app. Deixe seus torrents em seed por um tempo e volte aqui.</p>
        <Link className="btn" to="/downloads">Ver meus torrents</Link>
      </div>
    )
  }

  const timed = (t?.comments || []).filter(c => c.video_time != null).sort((a, b) => a.video_time - b.video_time)
  const general = (t?.comments || []).filter(c => c.video_time == null)
  const loadingText = !stream
    ? (stats?.ready ? 'Preparando o vídeo…' : stats ? `Conectando aos peers… (${stats.numPeers} encontrados)` : 'Buscando o filme na rede…')
    : 'Carregando trecho…'

  return (
    <div className="watch">
      <div className="watch-main">
        <Player
          stream={stream}
          title={t?.title}
          fileName={stream?.fileName}
          startAt={startAt}
          loadingText={loadingText}
          stats={stats}
          error={error}
          onTime={onTime}
          playerRef={playerRef}
          onExternal={openExternal}
        />
        <div className="small muted player-hint">
          espaço pausa · ←/→ 10 s · ↑/↓ volume · F tela cheia · M mudo · C legenda · &lt; &gt; velocidade
        </div>

        <div className="watch-bar card">
          <div>
            <Link to={t?.local ? '/downloads' : `/t/${infohash}`} className="strong">{t?.title || '…'}</Link>
            <div className="small muted">{stream?.fileName}</div>
          </div>
          {stats && (
            <div className="watch-stats small">
              <span>{(stats.progress * 100).toFixed(1)}% baixado</span>
              <span>↓ {speed(stats.downloadSpeed)}</span>
              <span className="good">↑ {speed(stats.uploadSpeed)}</span>
              <span>{stats.numPeers} peers</span>
              <span title="O que você já devolveu para a comunidade">compartilhado: {bytes(stats.totalUp)}</span>
            </div>
          )}
        </div>
        <div className="small muted seed-note">
          Enquanto você assiste, também está compartilhando com quem está baixando. Obrigado por manter a comunidade viva.
        </div>
      </div>

      <aside className="watch-side card">
        <h3>Comentários no filme</h3>
        {t?.local && (
          <div className="small muted">
            Este torrent está só no seu app, não foi postado na comunidade. <Link to="/post">Poste</Link> para liberar comentários, votos e notas.
          </div>
        )}
        <form className="comment-form" onSubmit={sendComment} hidden={!!t?.local}>
          <textarea rows={2} placeholder={`Comentar em ${clock(now)}…`} value={comment} onChange={e => setComment(e.target.value)} />
          <button className="btn primary" disabled={!comment.trim()}>Comentar em {clock(now)}</button>
        </form>
        {timed.length === 0 && !t?.local && <div className="small muted">Nenhum comentário marcado no tempo ainda.</div>}
        {timed.map(c => (
          <div key={c.id} className={Math.abs(c.video_time - now) < 5 ? 'comment-live' : ''}>
            <Comment comment={c} onSeek={(sec) => playerRef.current?.seek(sec)} />
          </div>
        ))}
        {general.length > 0 && <h4 className="muted">Comentários gerais</h4>}
        {general.map(c => <Comment key={c.id} comment={c} infohash={infohash} />)}
      </aside>
    </div>
  )
}
