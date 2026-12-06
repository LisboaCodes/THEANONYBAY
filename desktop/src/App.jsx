import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { useAuth } from './lib/auth.jsx'
import { useTorrents } from './lib/useTorrents.js'
import { useP2PStatus } from './lib/p2p.js'
import { api } from './lib/api.js'
import { bytes, ratio, timeAgo, CATEGORY_LABELS } from './lib/format.js'
import Login from './pages/Login.jsx'
import Feed from './pages/Feed.jsx'
import TorrentPage from './pages/TorrentPage.jsx'
import Watch from './pages/Watch.jsx'
import Downloads from './pages/Downloads.jsx'
import Post from './pages/Post.jsx'
import Profile from './pages/Profile.jsx'
import Ranking from './pages/Ranking.jsx'
import Admin from './pages/Admin.jsx'
import Assistant from './pages/Assistant.jsx'
import Settings from './pages/Settings.jsx'
import logo from './assets/logo.png'

export const CATEGORY_ICONS = {
  filmes: '🎬', series: '📺', animacao: '✨', documentarios: '🌍', jogos: '🎮', software: '💾', musica: '🎧', livros: '📚', outros: '📦', adulto: '🔞'
}

export default function App () {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <div className="splash"><img src={logo} alt="TheAnonyBay" className="splash-logo" /></div>
  if (!user) return <Login />

  // O player usa a largura toda; as outras páginas têm a coluna lateral
  const wide = location.pathname.startsWith('/watch')
  const noRail = wide || location.pathname.startsWith('/t/')

  return (
    <div className={`shell ${wide ? 'shell-wide' : noRail ? 'shell-norail' : ''}`}>
      <Sidebar />
      <div className="main">
        <TopBar />
        <div className="main-scroll">
          <div className="main-inner">
            <main className="content">
              <Routes>
                <Route path="/" element={<Feed />} />
                <Route path="/t/:infohash" element={<TorrentPage />} />
                <Route path="/watch/:infohash" element={<Watch />} />
                <Route path="/downloads" element={<Downloads />} />
                <Route path="/post" element={<Post />} />
                <Route path="/ranking" element={<Ranking />} />
                <Route path="/u/:username" element={<Profile />} />
                <Route path="/settings" element={<Settings />} />
                {(user.role === 'admin' || user.role === 'mod') && <Route path="/admin" element={<Admin />} />}
                {(user.role === 'admin' || user.role === 'mod') && <Route path="/assistant" element={<Assistant />} />}
                <Route path="*" element={<Navigate to="/" />} />
              </Routes>
            </main>
            {!noRail && <RightRail />}
          </div>
        </div>
      </div>
    </div>
  )
}

function TopBar () {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const [q, setQ] = useState(params.get('q') || '')
  useEffect(() => { setQ(params.get('q') || '') }, [params])

  const submit = (e) => {
    e.preventDefault()
    const next = new URLSearchParams(params)
    if (q.trim()) next.set('q', q.trim())
    else next.delete('q')
    navigate(`/?${next}`)
  }

  return (
    <header className="topbar">
      <form className="topbar-search" onSubmit={submit}>
        <span className="search-icon">⌕</span>
        <input placeholder="Buscar filmes, séries, jogos…" value={q} onChange={e => setQ(e.target.value)} />
      </form>
      <Link to="/post" className="btn primary">＋ Postar</Link>
    </header>
  )
}

function Sidebar () {
  const { user, logout } = useAuth()
  const [params] = useSearchParams()
  const location = useLocation()
  const torrents = useTorrents(2000)
  const active = torrents.filter(t => !t.done && !t.paused).length
  const seeding = torrents.filter(t => t.done && !t.paused).length
  const upNow = torrents.reduce((s, t) => s + t.uploadSpeed, 0)
  const currentCategory = location.pathname === '/' ? params.get('c') || '' : null

  return (
    <aside className="sidebar">
      <Link to="/" className="brand" title="TheAnonyBay"><img src={logo} alt="TheAnonyBay" className="brand-logo" /></Link>

      <nav className="nav">
        <NavLink to="/" end className={() => currentCategory === '' ? 'active' : ''}><span>🏠</span> Início</NavLink>
        <NavLink to="/downloads"><span>⇅</span> Meus torrents {active > 0 && <em className="badge">{active}</em>}</NavLink>
        <NavLink to="/ranking"><span>🏆</span> Ranking</NavLink>
        <NavLink to={`/u/${user.username}`}><span>👤</span> Meu perfil</NavLink>
        <NavLink to="/settings"><span>⚙</span> Configurações</NavLink>
        {(user.role === 'admin' || user.role === 'mod') && <NavLink to="/admin"><span>🛡</span> Administração</NavLink>}
        {(user.role === 'admin' || user.role === 'mod') && <NavLink to="/assistant"><span>💬</span> Assistente</NavLink>}
      </nav>

      <div className="nav-section">Canais</div>
      <nav className="nav channels">
        {Object.entries(CATEGORY_LABELS).map(([key, label]) => (
          <Link key={key} to={`/?c=${key}`} className={currentCategory === key ? 'active' : ''}>
            <span className="hash">#</span>{label.toLowerCase()}
            <i>{CATEGORY_ICONS[key]}</i>
          </Link>
        ))}
      </nav>

      <div className="sidebar-foot">
        <div className="seed-pill">
          <span className={`dot ${seeding ? 'on' : ''}`} />
          {seeding} em seed · ↑ {bytes(upNow)}/s
        </div>
        <div className="me-card">
          <Link to={`/u/${user.username}`} className="avatar">{user.username[0].toUpperCase()}</Link>
          <div className="me-info">
            <div className="me-name">{user.username} {user.role !== 'user' && <span className="role">{user.role}</span>}</div>
            <div className="me-stats">
              ratio <b className={user.ratio != null && user.ratio < 0.5 ? 'warn' : 'good'}>{ratio(user.ratio)}</b> · ↑{bytes(user.uploaded)}
            </div>
          </div>
          <button className="icon-btn" onClick={logout} title="Sair da conta">⎋</button>
        </div>
      </div>
    </aside>
  )
}

function RightRail () {
  const status = useP2PStatus()
  const [top, setTop] = useState([])
  const [activity, setActivity] = useState([])
  useEffect(() => {
    api('/leaderboard').then(rows => setTop(rows.slice(0, 5))).catch(() => {})
    api('/activity').then(rows => setActivity(rows.slice(0, 8))).catch(() => {})
  }, [])

  return (
    <aside className="rail">
      <section className="rail-card p2p-card">
        <div className="rail-title">Rede P2P</div>
        <div className="p2p-stats">
          <div><b>{status?.peers ?? '—'}</b><span>peers</span></div>
          <div><b>{status?.events ?? '—'}</b><span>eventos</span></div>
        </div>
        <div className="small muted">
          Seu nó <code>{status ? `${status.pubkey.slice(0, 8)}…${status.pubkey.slice(-4)}` : '…'}</code>. O catálogo continua acessível mesmo se o servidor cair.
        </div>
      </section>

      <section className="rail-card">
        <div className="rail-title">Top seeders <Link to="/ranking" className="small">ver todos</Link></div>
        {top.map((u, i) => (
          <Link key={u.id} to={`/u/${u.username}`} className="rank-row">
            <span className="rank-pos">{i + 1}</span>
            <span className="avatar sm">{u.username[0].toUpperCase()}</span>
            <span className="rank-name">{u.username}</span>
            <span className="good small">↑ {bytes(u.uploaded)}</span>
          </Link>
        ))}
        {top.length === 0 && <div className="small muted">Ninguém ainda.</div>}
      </section>

      <section className="rail-card">
        <div className="rail-title">Atividade</div>
        {activity.map((a, i) => (
          <div key={i} className="activity-row">
            <Link to={`/u/${a.username}`} className="strong">{a.username}</Link>{' '}
            <span className="muted">{a.type === 'upload' ? 'postou' : 'comentou em'}</span>{' '}
            <Link to={`/t/${a.infohash}`}>{a.title}</Link>
            <div className="tiny muted">{timeAgo(a.created_at)}</div>
          </div>
        ))}
        {activity.length === 0 && <div className="small muted">Sem atividade.</div>}
      </section>
    </aside>
  )
}
