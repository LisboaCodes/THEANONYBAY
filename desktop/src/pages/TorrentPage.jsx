import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, apiBytes, mediaUrl } from '../lib/api.js'
import { useAuth } from '../lib/auth.jsx'
import { publish, withFallback } from '../lib/p2p.js'
import { bytes, timeAgo, CATEGORY_LABELS } from '../lib/format.js'
import { bytesToBase64, fileToBytes, saveBytes, sourceFor } from '../lib/torrent.js'
import { CATEGORY_ICONS } from '../App.jsx'
import Stars from '../components/Stars.jsx'
import Comment from '../components/Comment.jsx'
import Poster from '../components/Poster.jsx'
import TmdbPicker from '../components/TmdbPicker.jsx'
import VoteButton from '../components/VoteButton.jsx'

const VIDEO_RE = /\.(mp4|m4v|webm|mkv|mov|avi)$/i

export default function TorrentPage () {
  const { infohash } = useParams()
  const { user } = useAuth()
  const navigate = useNavigate()
  const [t, setT] = useState(null)
  const [offline, setOffline] = useState(false)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [comment, setComment] = useState('')
  const [panel, setPanel] = useState(null) // 'report' | 'edit' | 'delete'
  const [reason, setReason] = useState('')
  const [showFiles, setShowFiles] = useState(false)

  const load = useCallback(() => withFallback(() => api(`/torrents/${infohash}`), () => window.anony.p2p.detail(infohash))
    .then(({ data, offline }) => { setT(data); setOffline(offline) })
    .catch(err => setError(err.message)), [infohash])
  useEffect(() => { load() }, [load])

  const hasVideo = !t?.files || t.files.some(f => VIDEO_RE.test(f.path))

  // Pré-carga: já conecta aos peers e baixa os metadados para o "Assistir" começar rápido
  useEffect(() => {
    if (!t || !hasVideo || !user.canStream) return
    sourceFor(t).then(source => window.anony.prefetch(source, t.title)).catch(() => {})
  }, [t?.infohash]) // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="error">{error}</div>
  if (!t) return <div className="post skeleton tall" />

  const run = (fn) => async (...args) => {
    try { await fn(...args) } catch (err) { setNotice(err.message) }
  }

  const download = run(async () => {
    await window.anony.add(offline ? { magnet: t.magnet } : await sourceFor(t), t.title)
    setNotice('Adicionado aos seus torrents. Ele continua compartilhando depois de terminar.')
  })

  const rate = run(async (score) => {
    await publish('rating', { target: infohash, score })
    load()
  })

  const sendComment = run(async (e) => {
    e.preventDefault()
    if (!comment.trim()) return
    await publish('comment', { target: infohash, body: comment.trim() })
    setComment('')
    load()
  })

  const sendReport = run(async (e) => {
    e.preventDefault()
    await api(`/torrents/${infohash}/report`, { method: 'POST', body: { reason } })
    setPanel(null)
    setReason('')
    setNotice('Denúncia enviada para a moderação. Obrigado!')
  })

  const remove = run(async () => {
    await api(`/torrents/${infohash}`, { method: 'DELETE' })
    navigate('/')
  })

  const backdrop = mediaUrl(t.backdrop_url)

  return (
    <div className="thread">
      <article className="hero" style={backdrop ? { '--backdrop': `url("${backdrop}")` } : undefined}>
        <div className="hero-inner">
          <Poster url={t.poster_url} title={t.title} className="hero-poster" />
          <div className="hero-info">
            <div className="post-meta">
              <Link to={`/?c=${t.category}`} className="channel-tag">{CATEGORY_ICONS[t.category]} #{(CATEGORY_LABELS[t.category] || t.category).toLowerCase()}</Link>
              <span>·</span>
              <span>por {t.uploader ? <Link to={`/u/${t.uploader}`}>{t.uploader}</Link> : 'anônimo'}</span>
              <span>·</span>
              <span>{timeAgo(t.created_at)}</span>
              {offline && <span className="chip chip-p2p">P2P</span>}
            </div>
            <h1>{t.title}</h1>
            <div className="hero-sub">
              {[t.year, t.runtime && `${t.runtime} min`, t.genres, t.size && bytes(t.size)].filter(Boolean).join(' · ')}
            </div>

            <div className="stat-row">
              <VoteButton infohash={infohash} score={t.vote_score || 0} myVote={t.myVote || 0} vertical={false} />
              <div className="stat"><b className="good">{t.seeders ?? '—'}</b><span>seeders</span></div>
              <div className="stat"><b>{t.leechers ?? '—'}</b><span>leechers</span></div>
              <div className="stat" title="Downloads feitos pela comunidade"><b>{t.snatches ?? '—'}</b><span>downloads</span></div>
              <div className="stat" title="Membros com o app aberto agora"><b>{t.members_seeding ?? '—'}</b><span>membros online</span></div>
              {t.tmdb_rating != null && <div className="stat"><b className="star">★ {t.tmdb_rating}</b><span>TMDB</span></div>}
            </div>

            {t.overview && <p className="overview">{t.overview}</p>}

            <div className="actions">
              {hasVideo && (user.canStream
                ? <button className="btn primary lg" onClick={() => navigate(`/watch/${infohash}`)}>▶ Assistir agora</button>
                : <button className="btn primary lg" disabled title="Seu ratio está abaixo de 0.3">▶ Assistir (ratio baixo)</button>)}
              <button className="btn lg" onClick={download}>⬇ Baixar</button>
              {!!t.has_file && !offline && (
                <button className="btn ghost" onClick={run(async () => saveBytes(await apiBytes(`/torrents/${infohash}/file`), `${t.title}.torrent`))}>.torrent</button>
              )}
              <button className="btn ghost" onClick={() => { navigator.clipboard.writeText(t.magnet); setNotice(offline ? 'Magnet copiado.' : 'Magnet copiado (com a sua passkey: não compartilhe).') }}>Magnet</button>
              <span className="actions-spacer" />
              {t.canEdit && <button className="btn ghost" onClick={() => setPanel(p => p === 'edit' ? null : 'edit')}>✎ Editar</button>}
              {t.canEdit && <button className="btn ghost danger" onClick={() => setPanel(p => p === 'delete' ? null : 'delete')}>🗑 Excluir</button>}
              {!offline && <button className="btn ghost subtle" onClick={() => setPanel(p => p === 'report' ? null : 'report')}>⚑ Denunciar</button>}
            </div>
            {!user.canStream && <div className="warn small">Seu ratio está abaixo de 0.3. Deixe o app em seed um tempo para voltar a assistir.</div>}
            {notice && <div className="notice">{notice}</div>}

            {panel === 'report' && (
              <form className="inline-form" onSubmit={sendReport}>
                <input placeholder="Motivo: fake, vírus, violação de direitos autorais…" value={reason} onChange={e => setReason(e.target.value)} autoFocus />
                <button className="btn danger" disabled={!reason.trim()}>Enviar denúncia</button>
              </form>
            )}
            {panel === 'delete' && (
              <div className="inline-form confirm">
                <span>Excluir “{t.title}” da comunidade? Ele some do catálogo e da rede P2P para todos.</span>
                <button className="btn danger" onClick={remove}>Sim, excluir</button>
                <button className="btn ghost" onClick={() => setPanel(null)}>Cancelar</button>
              </div>
            )}
          </div>
        </div>
      </article>

      {panel === 'edit' && <EditPanel t={t} onDone={() => { setPanel(null); load() }} />}

      <div className="thread-grid">
        <section className="card">
          <h3>Sobre este torrent</h3>
          <p className="description">{t.description || <span className="muted">O uploader não escreveu uma descrição.</span>}</p>

          {t.files && (
            <>
              <button className="section-toggle" onClick={() => setShowFiles(s => !s)}>
                {showFiles ? '▾' : '▸'} Arquivos ({t.files.length})
              </button>
              {showFiles && (
                <ul className="files">
                  {t.files.map(f => <li key={f.path}><span>{f.path}</span><span className="muted">{bytes(f.length)}</span></li>)}
                </ul>
              )}
            </>
          )}

          <h3 className="mt">Sua nota</h3>
          <Stars value={t.myRating} onRate={rate} size="lg" />
          <div className="small muted">Média da comunidade: {t.rating ?? '—'} ({t.rating_count} avaliações)</div>
        </section>

        <section className="card comments-card">
          <h3>💬 {t.comments.length} comentário{t.comments.length === 1 ? '' : 's'}</h3>
          <form className="composer" onSubmit={sendComment}>
            <span className="avatar sm">{user.username[0].toUpperCase()}</span>
            <textarea placeholder="Escreva um comentário… A qualidade está boa? Tem legenda?" value={comment} onChange={e => setComment(e.target.value)} rows={2} />
            <button className="btn primary" disabled={!comment.trim()}>Comentar</button>
          </form>
          {t.comments.length === 0 && <div className="empty-mini">Seja o primeiro a comentar.</div>}
          {[...t.comments].reverse().map(c => <Comment key={c.id} comment={c} infohash={infohash} />)}
        </section>
      </div>
    </div>
  )
}

/** Edição pela moderação: TMDB, capa, título, categoria e descrição. */
function EditPanel ({ t, onDone }) {
  const [form, setForm] = useState({ title: t.title, category: t.category, description: t.description || '' })
  const [tmdb, setTmdb] = useState(null)
  const [cover, setCover] = useState(null)
  const [error, setError] = useState(null)
  const [config, setConfig] = useState({ tmdb: false })
  useEffect(() => { api('/config').then(setConfig).catch(() => {}) }, [])
  const set = (key) => (e) => setForm(f => ({ ...f, [key]: e.target.value }))

  const save = async () => {
    try {
      await api(`/torrents/${t.infohash}`, {
        method: 'PATCH',
        body: { ...form, tmdb: tmdb ? { type: tmdb.type, id: tmdb.id } : undefined, cover: cover || undefined }
      })
      onDone()
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <section className="card edit-panel">
      <h3>✎ Editar (moderação)</h3>
      <div className="form-grid">
        <label>Título<input value={form.title} onChange={set('title')} /></label>
        <label>Canal
          <select value={form.category} onChange={set('category')}>
            {Object.entries(CATEGORY_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
      </div>
      <label>Descrição<textarea rows={4} value={form.description} onChange={set('description')} /></label>
      {config.tmdb && (
        <div>
          <div className="label">Trocar dados pelo TMDB</div>
          <TmdbPicker guessName={t.title} selected={tmdb} onSelect={setTmdb} />
        </div>
      )}
      <div className="cover-row">
        <label className="btn small">
          <input type="file" accept="image/png,image/jpeg,image/webp" hidden
            onChange={async e => e.target.files[0] && setCover(bytesToBase64(await fileToBytes(e.target.files[0])))} />
          {cover ? 'Capa escolhida ✓' : 'Enviar capa'}
        </label>
        <span className="small muted">A capa enviada substitui a do TMDB.</span>
      </div>
      {error && <div className="error">{error}</div>}
      <div className="actions">
        <button className="btn primary" onClick={save}>Salvar alterações</button>
        <button className="btn ghost" onClick={onDone}>Cancelar</button>
      </div>
    </section>
  )
}
