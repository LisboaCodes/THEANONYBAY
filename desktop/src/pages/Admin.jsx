import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, getApiBase } from '../lib/api.js'
import { useAuth } from '../lib/auth.jsx'
import { bytes, ratio, timeAgo, CATEGORY_LABELS } from '../lib/format.js'
import { REPORT_KINDS } from '../components/ReportForm.jsx'

const kindLabel = (kind) => REPORT_KINDS.find(k => k[0] === kind)?.[1] || kind

/** Assina com a chave de admin (pendrive), espalha pela rede e entrega ao super nó atual. */
async function adminPublish (kind, content) {
  const event = await window.anony.admin.publish(kind, content)
  await api('/events', { method: 'POST', body: event }).catch(() => {})
  return event
}

export default function Admin () {
  const { user } = useAuth()
  const isAdmin = user.role === 'admin'
  const [tab, setTab] = useState('reports')
  const [key, setKey] = useState({ unlocked: false })
  const [message, setMessage] = useState(null)

  useEffect(() => { window.anony.admin.status().then(setKey).catch(() => {}) }, [])

  const tabs = [
    ['reports', '⚑ Denúncias'],
    ['hidden', '🙈 Ocultos'],
    ...(isAdmin ? [['users', '👥 Usuários'], ['nodes', '🖧 Super nós']] : [])
  ]

  const run = (fn) => async (...args) => {
    setMessage(null)
    try { await fn(...args) } catch (err) { setMessage({ error: true, text: err.message }) }
  }

  return (
    <div className="admin">
      <div className="page-head">
        <h1>🛡 Administração</h1>
        <span className="small muted">Você entrou como <b>{user.role}</b></span>
      </div>

      {isAdmin && <KeyCard keyState={key} setKey={setKey} run={run} />}
      {message && <div className={message.error ? 'error' : 'notice'}>{message.text}</div>}

      <div className="sort-tabs">
        {tabs.map(([k, label]) => <button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{label}</button>)}
      </div>

      {tab === 'reports' && <Reports run={run} />}
      {tab === 'hidden' && <Hidden run={run} />}
      {tab === 'users' && isAdmin && <Users run={run} keyUnlocked={key.unlocked} setMessage={setMessage} />}
      {tab === 'nodes' && isAdmin && <Nodes run={run} keyUnlocked={key.unlocked} setMessage={setMessage} />}
    </div>
  )
}

function KeyCard ({ keyState, setKey, run }) {
  const [fileText, setFileText] = useState(null)
  const [fileName, setFileName] = useState('')
  const [pass, setPass] = useState('')

  const unlock = run(async (e) => {
    e.preventDefault()
    setKey(await window.anony.admin.unlock(fileText, pass))
    setPass('')
  })

  if (keyState.unlocked) {
    return (
      <div className="key-card unlocked">
        <div>
          <b>🔓 Chave de admin desbloqueada</b>
          <div className="small muted">Bans, moderadores e super nós que você assinar valem na rede inteira. <code>{keyState.pubkey.slice(0, 12)}…</code></div>
        </div>
        <button className="btn" onClick={run(async () => setKey(await window.anony.admin.lock()))}>🔒 Bloquear</button>
      </div>
    )
  }

  return (
    <form className="key-card" onSubmit={unlock}>
      <div className="key-card-text">
        <b>🔑 Chave de admin bloqueada</b>
        <div className="small muted">Para banir na rede P2P, promover moderadores ou autorizar super nós, carregue o arquivo <code>admin-key.json</code> do seu pendrive. Ela fica só na memória até você bloquear ou fechar o app.</div>
      </div>
      <label className="btn small">
        <input type="file" accept=".json,application/json" hidden onChange={async e => {
          const file = e.target.files[0]
          if (!file) return
          setFileText(await file.text())
          setFileName(file.name)
        }} />
        {fileName || 'Escolher arquivo'}
      </label>
      <input type="password" placeholder="Senha da chave" value={pass} onChange={e => setPass(e.target.value)} />
      <button className="btn primary" disabled={!fileText || !pass}>Desbloquear</button>
    </form>
  )
}

function Reports ({ run }) {
  const [rows, setRows] = useState(null)
  const load = useCallback(() => api('/mod/reports').then(setRows).catch(() => setRows([])), [])
  useEffect(() => { load() }, [load])

  const hide = run(async (r) => {
    await api(`/mod/torrents/${r.infohash}/hide`, { method: 'POST', body: { hidden: true } })
    await api(`/mod/reports/${r.id}/resolve`, { method: 'POST' })
    load()
  })
  const dismiss = run(async (r) => {
    await api(`/mod/reports/${r.id}/resolve`, { method: 'POST' })
    load()
  })

  if (!rows) return <div className="post skeleton" />
  if (!rows.length) return <div className="empty-state"><div className="empty-icon">✅</div>Nenhuma denúncia pendente.</div>
  return (
    <div className="admin-list">
      {rows.map(r => (
        <div key={r.id} className={`admin-row ${r.priority ? 'priority' : ''}`}>
          <div className="admin-row-main">
            <Link to={`/t/${r.infohash}`} className="strong">{r.title}</Link>
            <div className="small"><b>{kindLabel(r.kind)}</b>{r.reason && r.reason !== r.kind ? ` · “${r.reason}”` : ''}</div>
            <div className="tiny muted">denunciado por {r.reporter} · {timeAgo(r.created_at)}{r.hidden ? ' · já oculto' : ''}</div>
          </div>
          <div className="admin-row-actions">
            {!r.hidden && <button className="pill danger" onClick={() => hide(r)}>Ocultar torrent</button>}
            <button className="pill" onClick={() => dismiss(r)}>Descartar</button>
          </div>
        </div>
      ))}
    </div>
  )
}

function Hidden ({ run }) {
  const [rows, setRows] = useState(null)
  const load = useCallback(() => api('/mod/hidden').then(setRows).catch(() => setRows([])), [])
  useEffect(() => { load() }, [load])
  const restore = run(async (t) => {
    await api(`/mod/torrents/${t.infohash}/hide`, { method: 'POST', body: { hidden: false } })
    load()
  })

  if (!rows) return <div className="post skeleton" />
  if (!rows.length) return <div className="empty-state"><div className="empty-icon">🙈</div>Nenhum torrent oculto.</div>
  return (
    <div className="admin-list">
      {rows.map(t => (
        <div key={t.infohash} className="admin-row">
          <div className="admin-row-main">
            <span className="strong">{t.title}</span>
            <div className="tiny muted">#{(CATEGORY_LABELS[t.category] || t.category).toLowerCase()} · por {t.uploader || 'anônimo'} · {timeAgo(t.created_at)}</div>
          </div>
          <button className="pill" onClick={() => restore(t)}>Restaurar</button>
        </div>
      ))}
    </div>
  )
}

function Users ({ run, keyUnlocked, setMessage }) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState(null)
  const load = useCallback(() => api(`/admin/users?q=${encodeURIComponent(q)}`).then(setRows).catch(() => setRows([])), [q])
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t) }, [load])

  const ban = run(async (u, active) => {
    await api(`/admin/users/${u.id}/ban`, { method: 'POST', body: { active } })
    if (keyUnlocked) {
      for (const pk of u.pubkeys) await adminPublish('ban', { target: pk, active, username: u.username.slice(0, 30) })
      setMessage({ text: `${u.username} ${active ? 'banido' : 'desbanido'} nos super nós e na rede P2P.` })
    } else {
      setMessage({ text: `${u.username} ${active ? 'banido' : 'desbanido'} no super nó. Desbloqueie a chave de admin para valer também na rede P2P.` })
    }
    load()
  })

  const setRole = run(async (u, role) => {
    if (!u.pubkeys.length) throw new Error('Esse usuário ainda não abriu o app (não tem chave P2P). Peça para ele entrar uma vez.')
    for (const pk of u.pubkeys) await adminPublish('cert', { pubkey: pk, username: u.username, role })
    setMessage({ text: role === 'mod' ? `${u.username} agora é moderador.` : `${u.username} deixou de ser moderador.` })
    setTimeout(load, 300)
  })

  return (
    <div>
      <input className="admin-search" placeholder="Buscar por usuário ou e-mail…" value={q} onChange={e => setQ(e.target.value)} />
      {!rows && <div className="post skeleton" />}
      {rows && (
        <div className="card table-card">
          <table className="table">
            <thead>
              <tr><th>Usuário</th><th>E-mail</th><th>Papel</th><th>Ratio</th><th>Posts</th><th>Desde</th><th /></tr>
            </thead>
            <tbody>
              {rows.map(u => (
                <tr key={u.id} className={u.banned ? 'row-banned' : ''}>
                  <td>
                    <Link to={`/u/${u.username}`} className="strong">{u.username}</Link>
                    {u.banned && <span className="chip chip-ban">banido</span>}
                    {u.p2p_only && <span className="chip chip-p2p" title="Conta criada a partir da rede P2P (sem senha)">P2P</span>}
                  </td>
                  <td className="small">{u.email || <span className="muted">—</span>}</td>
                  <td>{u.role !== 'user' ? <span className="role">{u.role}</span> : <span className="muted small">usuário</span>}</td>
                  <td className="small">{ratio(u.downloaded > 0 ? u.uploaded / u.downloaded : null)} <span className="muted">↑{bytes(u.uploaded)}</span></td>
                  <td>{u.uploads}</td>
                  <td className="small muted">{timeAgo(u.created_at)}</td>
                  <td className="admin-cell-actions">
                    {u.role !== 'admin' && (u.role === 'mod'
                      ? <button className="pill" disabled={!keyUnlocked} title={keyUnlocked ? '' : 'Desbloqueie a chave de admin'} onClick={() => setRole(u, 'user')}>Remover mod</button>
                      : <button className="pill" disabled={!keyUnlocked || u.banned} title={keyUnlocked ? '' : 'Desbloqueie a chave de admin'} onClick={() => setRole(u, 'mod')}>Tornar mod</button>)}
                    {u.role !== 'admin' && (u.banned
                      ? <button className="pill" onClick={() => ban(u, false)}>Desbanir</button>
                      : <button className="pill danger" onClick={() => ban(u, true)}>Banir</button>)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function Nodes ({ run, keyUnlocked, setMessage }) {
  const [config, setConfig] = useState(null)
  const [health, setHealth] = useState({})
  const [form, setForm] = useState({ pubkey: '', name: '', url: '' })
  const load = useCallback(() => api('/config').then(setConfig).catch(() => {}), [])
  useEffect(() => { load() }, [load])

  // Testa se cada super nó está respondendo
  useEffect(() => {
    for (const n of config?.nodes || []) {
      if (!n.url) continue
      const t0 = Date.now()
      fetch(`${n.url}/config`, { signal: AbortSignal.timeout(5000) })
        .then(r => setHealth(h => ({ ...h, [n.pubkey]: r.ok ? `${Date.now() - t0} ms` : 'erro' })))
        .catch(() => setHealth(h => ({ ...h, [n.pubkey]: 'fora do ar' })))
    }
  }, [config])

  const certify = run(async (pubkey, name, url) => {
    if (!/^[a-f0-9]{64}$/.test(pubkey)) throw new Error('Chave do nó inválida (64 caracteres hexadecimais).')
    if (!/^https?:\/\//.test(url)) throw new Error('URL inválida (ex.: https://no1.seudominio.com).')
    await adminPublish('cert', { pubkey, username: name.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 30) || 'super-no', role: 'node', url: url.replace(/\/$/, '') })
    setMessage({ text: `Super nó "${name}" autorizado. Os apps passam a usá-lo no failover.` })
    setForm({ pubkey: '', name: '', url: '' })
    setTimeout(load, 300)
  })

  const revoke = run(async (n) => {
    await adminPublish('cert', { pubkey: n.pubkey, username: n.name, role: 'revoked' })
    setMessage({ text: `Super nó "${n.name}" revogado.` })
    setTimeout(load, 300)
  })

  if (!config) return <div className="post skeleton" />
  const thisNodeKnown = config.nodes.some(n => n.pubkey === config.nodePubkey)

  return (
    <div className="nodes">
      {config.devMode && (
        <div className="banner">
          <b>Modo desenvolvimento:</b> este servidor ainda não tem uma chave de admin. No terminal do servidor, rode
          <code>npm run admin -- keygen</code> e guarde o arquivo gerado no pendrive.
        </div>
      )}
      {!thisNodeKnown && !config.devMode && (
        <div className="banner">
          O nó em que você está (<code>{getApiBase()}</code>) ainda não foi autorizado.
          <button className="btn small primary" disabled={!keyUnlocked} onClick={() => certify(config.nodePubkey, 'no-principal', getApiBase())}>Autorizar este nó</button>
        </div>
      )}

      <div className="admin-list">
        {config.nodes.length === 0 && <div className="empty-state"><div className="empty-icon">🖧</div>Nenhum super nó autorizado ainda.</div>}
        {config.nodes.map(n => (
          <div key={n.pubkey} className="admin-row">
            <div className="admin-row-main">
              <span className="strong">{n.name}</span> {n.pubkey === config.nodePubkey && <span className="chip chip-p2p">você está aqui</span>}
              <div className="small">{n.url || <span className="muted">sem URL</span>}</div>
              <div className="tiny muted"><code>{n.pubkey.slice(0, 16)}…</code> · autorizado {timeAgo(new Date(n.since * 1000).toISOString().slice(0, 19).replace('T', ' '))}</div>
            </div>
            <span className={`status ${health[n.pubkey]?.endsWith('ms') ? 'seeding' : health[n.pubkey] ? 'paused' : 'waiting'}`}>{health[n.pubkey] || 'testando…'}</span>
            <button className="pill danger" disabled={!keyUnlocked} onClick={() => revoke(n)}>Revogar</button>
          </div>
        ))}
      </div>

      <form className="card form" onSubmit={e => { e.preventDefault(); certify(form.pubkey.trim(), form.name.trim(), form.url.trim()) }}>
        <h3>Autorizar novo super nó</h3>
        <p className="small muted">No servidor novo (AWS, DigitalOcean, Oracle, Magalu…), rode <code>npm run admin -- show</code> para ver a chave do nó e cole aqui.</p>
        <div className="form-grid">
          <label>Chave do nó<input value={form.pubkey} onChange={e => setForm(f => ({ ...f, pubkey: e.target.value }))} placeholder="64 caracteres hexadecimais" /></label>
          <label>Nome<input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="aws-1" /></label>
        </div>
        <label>URL pública<input value={form.url} onChange={e => setForm(f => ({ ...f, url: e.target.value }))} placeholder="https://no1.seudominio.com" /></label>
        <button className="btn primary" disabled={!keyUnlocked || !form.pubkey || !form.url}>{keyUnlocked ? 'Autorizar super nó' : 'Desbloqueie a chave de admin'}</button>
      </form>
    </div>
  )
}
