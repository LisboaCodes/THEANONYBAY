import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../lib/api.js'
import { useAuth } from '../lib/auth.jsx'
import { useTorrents } from '../lib/useTorrents.js'
import { publish, withFallback } from '../lib/p2p.js'
import { bytes, clock, speed } from '../lib/format.js'
import { sourceFor, srtToVtt } from '../lib/torrent.js'
import Comment from '../components/Comment.jsx'

const SKIP_SECONDS = 10
const SPEEDS = [0.75, 1, 1.25, 1.5, 2]

export default function Watch () {
  const { infohash } = useParams()
  const [search] = useSearchParams()
  const startAt = Number(search.get('t')) || 0
  const { user } = useAuth()
  const videoRef = useRef(null)
  const [t, setT] = useState(null)
  const [stream, setStream] = useState(null)
  const [buffering, setBuffering] = useState(true)
  const [error, setError] = useState(null)
  const [playError, setPlayError] = useState(false)
  const [comment, setComment] = useState('')
  const [now, setNow] = useState(0)
  const [paused, setPaused] = useState(false)
  const [rate, setRate] = useState(1)
  const [flash, setFlash] = useState(null) // feedback rápido dos atalhos ("+10s", "⏸")
  const [subtitles, setSubtitles] = useState([])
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
      .then(s => {
        if (cancelled) return
        setStream(s)
        if (!s.browserPlayable) setPlayError(true)
      })
      .catch(err => !cancelled && setError(err.message))
    return () => { cancelled = true }
  }, [infohash, user.canStream, loadTorrent])

  // Legendas que vêm no torrent: .srt é convertido para WebVTT, que o <video> entende
  useEffect(() => {
    if (!stream?.subtitles?.length) return
    let urls = []
    Promise.all(stream.subtitles.map(async s => {
      const text = await (await fetch(s.url)).text()
      const vtt = /\.vtt$/i.test(s.url) ? text : srtToVtt(text)
      return { label: s.label, url: URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' })) }
    })).then(list => {
      urls = list.map(s => s.url)
      setSubtitles(list)
    }).catch(() => {})
    return () => urls.forEach(u => URL.revokeObjectURL(u))
  }, [stream])

  const showFlash = (text) => {
    setFlash(text)
    clearTimeout(showFlash.timer)
    showFlash.timer = setTimeout(() => setFlash(null), 700)
  }

  const togglePlay = useCallback(() => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) { v.play(); showFlash('▶') } else { v.pause(); showFlash('⏸') }
  }, [])

  const skip = useCallback((delta) => {
    const v = videoRef.current
    if (!v) return
    v.currentTime = Math.max(0, Math.min(v.duration || Infinity, v.currentTime + delta))
    showFlash(delta > 0 ? `+${delta}s` : `${delta}s`)
  }, [])

  const seek = (sec) => {
    const v = videoRef.current
    if (!v) return
    v.currentTime = sec
    v.play()
  }

  const changeRate = () => {
    const next = SPEEDS[(SPEEDS.indexOf(rate) + 1) % SPEEDS.length]
    setRate(next)
    if (videoRef.current) videoRef.current.playbackRate = next
    showFlash(`${next}×`)
  }

  // Atalhos: espaço/K pausa, ←/→ (ou J/L) voltam/avançam 10 s, F tela cheia, M mudo
  useEffect(() => {
    const onKey = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return
      const v = videoRef.current
      if (!v) return
      const key = e.key.toLowerCase()
      if (key === ' ' || key === 'k') { e.preventDefault(); togglePlay() } else if (key === 'arrowright' || key === 'l') { e.preventDefault(); skip(SKIP_SECONDS) } else if (key === 'arrowleft' || key === 'j') { e.preventDefault(); skip(-SKIP_SECONDS) } else if (key === 'f') {
        document.fullscreenElement ? document.exitFullscreen() : v.parentElement.requestFullscreen()
      } else if (key === 'm') { v.muted = !v.muted; showFlash(v.muted ? '🔇' : '🔊') }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [togglePlay, skip])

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
        <div className="player">
          {stream && !playError && (
            <video
              ref={videoRef}
              src={stream.url}
              controls
              autoPlay
              preload="auto"
              onLoadedMetadata={() => { if (startAt) videoRef.current.currentTime = startAt }}
              onWaiting={() => setBuffering(true)}
              onCanPlay={() => setBuffering(false)}
              onPlaying={() => setBuffering(false)}
              onPlay={() => setPaused(false)}
              onPause={() => setPaused(true)}
              onTimeUpdate={e => setNow(e.currentTarget.currentTime)}
              onError={() => setPlayError(true)}
              onDoubleClick={() => document.fullscreenElement ? document.exitFullscreen() : videoRef.current.parentElement.requestFullscreen()}
            >
              {subtitles.map(s => (
                <track key={s.url} kind="subtitles" label={s.label} srcLang={s.label} src={s.url} default={/^pt/i.test(s.label)} />
              ))}
            </video>
          )}
          {buffering && !playError && !error && (
            <div className="player-loading">
              <div className="spinner" />
              <div>{loadingText}</div>
              {stats && (
                <div className="small muted">
                  ↓ {speed(stats.downloadSpeed)} · {stats.numPeers} peers · {(stats.progress * 100).toFixed(1)}% baixado
                </div>
              )}
            </div>
          )}
          {flash && <div className="player-flash">{flash}</div>}
          {playError && (
            <div className="player-overlay">
              <p>O player interno não toca esse formato ({stream?.fileName}).</p>
              <button className="btn primary" onClick={openExternal}>Abrir no VLC</button>
              <p className="small muted">O download e o seed continuam no app.</p>
            </div>
          )}
          {error && <div className="player-overlay"><div className="error">{error}</div></div>}
        </div>

        <div className="player-controls">
          <button className="ctrl" onClick={() => skip(-SKIP_SECONDS)} disabled={!stream || playError} title="Voltar 10 s (←)">⟲ 10</button>
          <button className="ctrl ctrl-main" onClick={togglePlay} disabled={!stream || playError} title="Pausar/continuar (espaço)">{paused ? '▶' : '⏸'}</button>
          <button className="ctrl" onClick={() => skip(SKIP_SECONDS)} disabled={!stream || playError} title="Avançar 10 s (→)">10 ⟳</button>
          <button className="ctrl" onClick={changeRate} disabled={!stream || playError} title="Velocidade">{rate}×</button>
          <span className="ctrl-time">{clock(now)}</span>
          <span className="ctrl-hint small muted">espaço pausa · ←/→ 10 s · F tela cheia · M mudo</span>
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
            <Comment comment={c} onSeek={seek} />
          </div>
        ))}
        {general.length > 0 && <h4 className="muted">Comentários gerais</h4>}
        {general.map(c => <Comment key={c.id} comment={c} infohash={infohash} />)}
      </aside>
    </div>
  )
}
