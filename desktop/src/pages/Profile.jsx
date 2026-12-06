import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api } from '../lib/api.js'
import { useAuth } from '../lib/auth.jsx'
import { publish } from '../lib/p2p.js'
import { bytes, clock, ratio, timeAgo, CATEGORY_LABELS } from '../lib/format.js'

export default function Profile () {
  const { username } = useParams()
  const { user, setUser } = useAuth()
  const [p, setP] = useState(null)
  const [error, setError] = useState(null)
  const [editing, setEditing] = useState(false)
  const [bio, setBio] = useState('')
  const isMe = user.username.toLowerCase() === username.toLowerCase()

  useEffect(() => {
    setP(null)
    api(`/users/${username}`).then(setP).catch(err => setError(err.message))
  }, [username])

  if (error) return <div className="error">{error}</div>
  if (!p) return <div className="muted">Carregando…</div>

  const saveBio = async () => {
    // A bio também é um evento assinado, então aparece para quem lê pela rede P2P
    await publish('profile', { bio })
    setUser(prev => ({ ...prev, bio }))
    setP(prev => ({ ...prev, bio }))
    setEditing(false)
  }

  return (
    <div className="profile">
      <div className="card profile-head">
        <div className="avatar avatar-lg">{p.username[0].toUpperCase()}</div>
        <div className="profile-info">
          <h1>{p.username} {p.role !== 'user' && <span className="role">{p.role}</span>}</h1>
          <div className="small muted">membro {timeAgo(p.createdAt)}</div>
          {editing
            ? (
              <div className="bio-edit">
                <textarea rows={3} value={bio} onChange={e => setBio(e.target.value)} />
                <button className="btn small primary" onClick={saveBio}>Salvar</button>
                <button className="btn small ghost" onClick={() => setEditing(false)}>Cancelar</button>
              </div>
              )
            : (
              <p className="bio">
                {p.bio || <span className="muted">Sem bio.</span>}
                {isMe && <button className="link small" onClick={() => { setBio(p.bio); setEditing(true) }}>editar</button>}
              </p>
              )}
        </div>
      </div>

      <div className="stat-grid">
        <Stat label="Enviado (seed)" value={bytes(p.uploaded)} />
        <Stat label="Baixado" value={bytes(p.downloaded)} />
        <Stat label="Ratio" value={ratio(p.ratio)} />
        <Stat label="Horas de seed" value={p.seedHours} />
        <Stat label="Pontos" value={p.points} />
        <Stat label="Torrents postados" value={p.uploadsCount} />
      </div>

      <div className="torrent-columns">
        <div className="card">
          <h3>Postados</h3>
          {p.uploads.length === 0 && <div className="small muted">Nada postado ainda.</div>}
          {p.uploads.map(u => (
            <div key={u.infohash} className="list-item">
              <Link to={`/t/${u.infohash}`}>{u.title}</Link>
              <span className="small muted"> · {CATEGORY_LABELS[u.category]} · {timeAgo(u.created_at)}</span>
            </div>
          ))}
        </div>
        <div className="card">
          <h3>Últimos comentários</h3>
          {p.comments.length === 0 && <div className="small muted">Nenhum comentário ainda.</div>}
          {p.comments.map(c => (
            <div key={c.id} className="list-item">
              <div>
                {c.video_time != null && <Link className="timecode" to={`/watch/${c.infohash}?t=${Math.floor(c.video_time)}`}>{clock(c.video_time)}</Link>}
                {' '}{c.body}
              </div>
              <div className="small muted">em <Link to={`/t/${c.infohash}`}>{c.title}</Link> · {timeAgo(c.created_at)}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function Stat ({ label, value }) {
  return (
    <div className="card stat">
      <div className="stat-value">{value}</div>
      <div className="small muted">{label}</div>
    </div>
  )
}
