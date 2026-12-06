import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, getApiBase } from '../lib/api.js'
import { useAuth } from '../lib/auth.jsx'
import { bytes, ratio, timeAgo, CATEGORY_LABELS } from '../lib/format.js'
import { REPORT_KINDS } from '../components/ReportForm.jsx'
import Poster from '../components/Poster.jsx'
import TmdbPicker from '../components/TmdbPicker.jsx'
import { bytesToBase64, fileToBytes } from '../lib/torrent.js'

const kindLabel = (kind) => REPORT_KINDS.find(k => k[0] === kind)?.[1] || kind

/** Assina com a chave de admin (pendrive), espalha pela rede e entrega ao super nó atual. */
export async function adminPublish (kind, content) {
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
    ...(isAdmin ? [['users', '👥 Usuários'], ['nodes', '🖧 Super nós'], ['agent', '🤖 Agente']] : [])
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
      {tab === 'agent' && isAdmin && <Agent run={run} setMessage={setMessage} />}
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

const SOURCE_TYPES = {
  site: { label: 'Site (páginas)', placeholder: 'https://site.com/filmes\nhttps://site.com/filmes?page=2', hint: 'As páginas que o agente lê, uma por linha (máx. 10). Ele pega os magnets e .torrent delas e nunca sai do site.' },
  rss: { label: 'Feed RSS', placeholder: 'https://site.com/feed.xml', hint: 'Feed RSS/Atom com links .torrent ou magnet em cada item.' },
  archive: { label: 'Internet Archive', placeholder: 'collection:feature_films AND language:portuguese', hint: 'Uma busca, ou a URL de uma busca ou coleção do archive.org.' },
  link: { label: 'Link direto', placeholder: 'magnet:?xt=urn:btih:… ou https://…/arquivo.torrent', hint: 'Um magnet ou .torrent específico, postado uma vez.' }
}
const STATUS_LABELS = { posted: 'postado', skipped: 'ignorado', error: 'erro', preview: 'teste' }
const STATUS_CLASS = { posted: 'seeding', skipped: 'waiting', error: 'paused', preview: 'downloading' }
const EMPTY_SOURCE = { name: '', type: 'site', url: '', follow: '', category: 'auto', require_ptbr: true }
const ago = (unixSeconds) => timeAgo(new Date(unixSeconds * 1000).toISOString().slice(0, 19).replace('T', ' '))

const PTBR_LABELS = { dublado: 'Dublado', dual: 'Dual áudio', legendado: 'Legendado', nacional: 'Nacional', nao_se_aplica: 'Idioma não se aplica', nao: 'Sem PT-BR' }

/** AnonyBot: em cima, postar por link (colar → prévia → postar); embaixo, recolhido, o modo automático. */
function Agent ({ run, setMessage }) {
  const [showAuto, setShowAuto] = useState(false)
  return (
    <div className="agent">
      <LinkPoster run={run} setMessage={setMessage} />
      <button className="section-toggle" onClick={() => setShowAuto(s => !s)}>
        {showAuto ? '▾' : '▸'} Modo automático (fontes, agendamento e histórico)
      </button>
      {showAuto && <AgentAuto run={run} setMessage={setMessage} />}
    </div>
  )
}

function LinkPoster ({ run, setMessage }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState(null)
  const [form, setForm] = useState(null)
  const [tmdb, setTmdb] = useState(null)
  const [coverFile, setCoverFile] = useState(null) // { base64, dataUrl, name }
  const [showTmdb, setShowTmdb] = useState(false)
  const [showFiles, setShowFiles] = useState(false)
  const set = (key) => (e) => setForm(f => ({ ...f, [key]: e.target.value }))

  const analyze = run(async (e) => {
    e.preventDefault()
    setPreview(null)
    setBusy(true)
    try {
      const p = await api('/admin/agent/preview', { method: 'POST', body: { url: url.trim() } })
      setPreview(p)
      setTmdb(p.tmdb)
      setCoverFile(null)
      setShowTmdb(false)
      setShowFiles(false)
      setForm({ title: p.title, category: p.category, description: p.description, coverUrl: p.tmdb?.poster || '' })
    } finally {
      setBusy(false)
    }
  })

  // Outro resultado do TMDB: troca o nome-base do título (mantendo episódio, qualidade e a tag PT-BR) e a capa
  const pickTmdb = (r) => {
    setTmdb(r ? { type: r.type, id: r.id, poster: r.poster, overview: r.overview, year: r.year } : null)
    if (!r) return
    setForm(f => ({
      ...f,
      title: [`${r.title}${r.year ? ` (${r.year})` : ''}`, preview.suffix].filter(Boolean).join(' '),
      coverUrl: coverFile ? f.coverUrl : (r.poster || f.coverUrl)
    }))
  }

  const pickCoverFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (file.size > 3 * 1024 * 1024) return setMessage({ error: true, text: 'A capa pode ter no máximo 3 MB.' })
    setCoverFile({ base64: bytesToBase64(await fileToBytes(file)), dataUrl: URL.createObjectURL(file), name: file.name })
  }

  const post = run(async () => {
    setBusy(true)
    try {
      const done = await api('/admin/agent/post', {
        method: 'POST',
        body: {
          url: preview.url,
          title: form.title,
          category: form.category,
          description: form.description,
          tmdb,
          cover: coverFile?.base64,
          coverUrl: coverFile ? undefined : form.coverUrl.trim() || undefined
        }
      })
      setMessage({ text: <>Postado como AnonyBot: <Link to={`/t/${done.infohash}`}>{done.title}</Link></> })
      setPreview(null)
      setUrl('')
    } finally {
      setBusy(false)
    }
  })

  const coverShown = coverFile?.dataUrl || form?.coverUrl.trim() || null

  return (
    <section className="card form">
      <h3>🤖 Postar por link</h3>
      <p className="small muted">Cole um magnet ou o link de um arquivo .torrent. A IA monta título, canal e descrição, o TMDB traz a capa, e você revisa tudo antes de postar.</p>
      <form className="link-row" onSubmit={analyze}>
        <input value={url} onChange={e => setUrl(e.target.value)} placeholder="magnet:?xt=urn:btih:…   ou   https://…/arquivo.torrent" />
        <button className="btn primary" disabled={busy || !url.trim()}>{busy && !preview ? 'Analisando…' : 'Ver prévia'}</button>
      </form>

      {preview && form && (
        <div className="link-preview">
          <div className="link-preview-side">
            <Poster key={coverShown || 'sem-capa'} url={coverShown} title={form.title} className="link-preview-poster" />
            <label className="btn small">
              <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={pickCoverFile} />
              Enviar capa
            </label>
            {coverFile && <button className="btn small ghost" onClick={() => setCoverFile(null)}>Usar a URL</button>}
          </div>
          <div className="link-preview-body">
            <div className="chips">
              <span className={`chip ${preview.ptbrOk ? 'chip-p2p' : preview.video ? 'chip-ban' : ''}`}>{PTBR_LABELS[preview.ptbr] || preview.ptbr}</span>
              {preview.size && <span className="chip">{bytes(preview.size)}</span>}
              {preview.fileCount != null && <span className="chip">{preview.fileCount} arquivo{preview.fileCount === 1 ? '' : 's'}</span>}
              {tmdb ? <span className="chip chip-star">TMDB #{tmdb.id}</span> : <span className="chip">sem TMDB</span>}
            </div>
            {preview.video && !preview.ptbrOk && <div className="warn small">Não achei áudio nem legenda em português nesse torrent.</div>}

            <label>Título<input value={form.title} onChange={set('title')} /></label>
            <div className="form-grid">
              <label>Canal
                <select value={form.category} onChange={set('category')}>
                  {Object.entries(CATEGORY_LABELS).filter(([k]) => k !== 'adulto').map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>
              </label>
              <label>Capa (URL da imagem)
                <input value={coverFile ? `arquivo: ${coverFile.name}` : form.coverUrl} disabled={!!coverFile} onChange={set('coverUrl')} placeholder="https://…/capa.jpg" />
              </label>
            </div>
            <label>Descrição<textarea rows={4} value={form.description} onChange={set('description')} /></label>
            {tmdb?.overview && <div className="small muted">Sinopse do TMDB (aparece no post): {tmdb.overview}</div>}

            <button className="section-toggle" onClick={() => setShowTmdb(s => !s)}>{showTmdb ? '▾' : '▸'} Trocar filme/série no TMDB</button>
            {showTmdb && (
              <div>
                <TmdbPicker guessName={preview.name || form.title} selected={tmdb} onSelect={pickTmdb} />
                {tmdb && <button className="btn small ghost" onClick={() => setTmdb(null)}>Postar sem TMDB</button>}
              </div>
            )}

            {preview.files?.length > 0 && (
              <>
                <button className="section-toggle" onClick={() => setShowFiles(s => !s)}>{showFiles ? '▾' : '▸'} Arquivos do torrent ({preview.fileCount})</button>
                {showFiles && (
                  <ul className="files">
                    {preview.files.map(f => <li key={f.path}><span>{f.path}</span><span className="muted">{bytes(f.length)}</span></li>)}
                    {preview.fileCount > preview.files.length && <li className="muted">+ {preview.fileCount - preview.files.length} arquivos</li>}
                  </ul>
                )}
              </>
            )}

            <div className="actions">
              <button className="btn primary" disabled={busy || form.title.trim().length < 2} onClick={post}>{busy ? 'Postando…' : 'Postar como AnonyBot'}</button>
              <button className="btn ghost" onClick={() => setPreview(null)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

/** Modo automático: fontes que o admin cadastra, configuração e histórico do que o agente postou ou ignorou. */
function AgentAuto ({ run, setMessage }) {
  const [data, setData] = useState(null)
  const [settings, setSettings] = useState(null)
  const [form, setForm] = useState(EMPTY_SOURCE)
  const load = useCallback(() => api('/admin/agent').then(d => {
    setData(d)
    setSettings(s => s || d.settings)
  }).catch(err => setMessage({ error: true, text: err.message })), [setMessage])
  useEffect(() => { load() }, [load])
  // Enquanto roda, atualiza o histórico a cada 3 s
  useEffect(() => {
    if (!data?.running) return
    const timer = setTimeout(load, 3000)
    return () => clearTimeout(timer)
  }, [data, load])

  const saveSettings = run(async (patch) => {
    const next = await api('/admin/agent/settings', { method: 'PUT', body: { ...settings, ...patch } })
    setSettings(next)
    setMessage({ text: next.enabled ? `Agente ligado: roda a cada ${next.intervalMin} min${next.dryRun ? ' em modo teste' : ''}.` : 'Configurações salvas. O agente está desligado.' })
  })
  const start = run(async (sourceId) => {
    await api('/admin/agent/run', { method: 'POST', body: { sourceId } })
    setMessage({ text: settings.dryRun ? 'Rodando em modo teste: nada é postado, só avaliado.' : 'Agente rodando…' })
    setTimeout(load, 500)
  })
  const addSource = run(async (e) => {
    e.preventDefault()
    await api('/admin/agent/sources', { method: 'POST', body: form })
    setForm(EMPTY_SOURCE)
    setMessage({ text: `Fonte "${form.name}" adicionada.` })
    load()
  })
  const updateSource = run(async (s, patch) => { await api(`/admin/agent/sources/${s.id}`, { method: 'PATCH', body: patch }); load() })
  const removeSource = run(async (s) => { await api(`/admin/agent/sources/${s.id}`, { method: 'DELETE' }); load() })
  const clearLog = run(async () => { await api('/admin/agent/log', { method: 'DELETE' }); load() })

  if (!data || !settings) return <div className="post skeleton" />
  const type = SOURCE_TYPES[form.type]

  return (
    <div className="agent">
      {!data.llm && (
        <div className="banner">
          <b>IA não configurada:</b> o agente usa só regras simples pelo nome (DUBLADO, DUAL, LEGENDADO…). Defina
          <code>AGENT_API_KEY</code> no <code>server/.env</code> para ele classificar e escrever as descrições.
        </div>
      )}

      <section className="card form">
        <h3>🤖 {data.bot}</h3>
        <p className="small muted">
          Busca nas fontes abaixo, confere áudio ou legenda em português, escreve a descrição
          {data.llm ? <> com a IA (<code>{data.model}</code>)</> : ' pelas regras do nome'}
          {data.tmdb ? ', puxa capa e sinopse do TMDB' : ''} e posta como <Link to={`/u/${data.bot}`}>{data.bot}</Link>.
          Conteúdo adulto nunca é postado pelo agente.
        </p>
        <div className="form-grid">
          <label>Rodar a cada (min)<input type="number" min={10} max={1440} value={settings.intervalMin} onChange={e => setSettings(s => ({ ...s, intervalMin: e.target.value }))} /></label>
          <label>Máximo de posts por rodada<input type="number" min={1} max={25} value={settings.maxPerRun} onChange={e => setSettings(s => ({ ...s, maxPerRun: e.target.value }))} /></label>
        </div>
        <label className="checkbox"><input type="checkbox" checked={settings.dryRun} onChange={e => setSettings(s => ({ ...s, dryRun: e.target.checked }))} /> Modo teste: avalia e mostra o que postaria, sem postar</label>
        <div className="actions">
          <button className="btn primary" onClick={() => saveSettings({ enabled: !settings.enabled })}>{settings.enabled ? '⏸ Desligar agente' : '▶ Ligar agente'}</button>
          <button className="btn" onClick={() => saveSettings({})}>Salvar</button>
          <button className="btn" disabled={data.running} onClick={() => start()}>{data.running ? 'Rodando…' : 'Rodar agora'}</button>
          <span className="small muted">
            {settings.enabled ? '● ligado' : '○ desligado'}
            {data.lastRunAt && ` · última rodada ${ago(data.lastRunAt / 1000)}`}
            {data.lastSummary && ` · ${data.lastSummary.posted} postados de ${data.lastSummary.examined} avaliados${data.lastSummary.errors ? `, ${data.lastSummary.errors} erros` : ''}`}
          </span>
        </div>
      </section>

      <h3>Fontes</h3>
      <div className="admin-list">
        {data.sources.length === 0 && <div className="empty-state"><div className="empty-icon">📡</div>Nenhuma fonte cadastrada. Adicione a primeira abaixo.</div>}
        {data.sources.map(s => (
          <div key={s.id} className="admin-row">
            <div className="admin-row-main">
              <span className="strong">{s.name}</span> <span className="chip">{SOURCE_TYPES[s.type]?.label || s.type}</span>
              {' '}<span className="chip">{s.category === 'auto' ? 'canal automático' : CATEGORY_LABELS[s.category] || s.category}</span>
              {!!s.require_ptbr && <span className="chip chip-p2p">PT-BR obrigatório</span>}
              {!s.enabled && <span className="chip chip-ban">pausada</span>}
              {s.url.split(/\s+/).filter(Boolean).slice(0, 3).map(u => <div key={u} className="small"><code>{u.length > 90 ? `${u.slice(0, 90)}…` : u}</code></div>)}
              {s.url.split(/\s+/).filter(Boolean).length > 3 && <div className="tiny muted">+ {s.url.split(/\s+/).filter(Boolean).length - 3} páginas</div>}
              {s.follow && <div className="tiny muted">entra nos links com <code>{s.follow}</code></div>}
              {s.last_result && <div className="tiny muted">{s.last_result}{s.last_run_at && ` · ${ago(s.last_run_at)}`}</div>}
            </div>
            <button className="pill" disabled={data.running} onClick={() => start(s.id)}>Rodar</button>
            <button className="pill" onClick={() => updateSource(s, { require_ptbr: !s.require_ptbr })}>{s.require_ptbr ? 'Aceitar sem PT-BR' : 'Exigir PT-BR'}</button>
            <button className="pill" onClick={() => updateSource(s, { enabled: !s.enabled })}>{s.enabled ? 'Pausar' : 'Ativar'}</button>
            <button className="pill danger" onClick={() => removeSource(s)}>Remover</button>
          </div>
        ))}
      </div>

      <form className="card form" onSubmit={addSource}>
        <h3>Adicionar fonte</h3>
        <div className="form-grid">
          <label>Nome<input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="Ex.: Archive — filmes nacionais" /></label>
          <label>Tipo
            <select value={form.type} onChange={e => setForm(f => ({ ...f, type: e.target.value }))}>
              {Object.entries(SOURCE_TYPES).map(([k, t]) => <option key={k} value={k}>{t.label}</option>)}
            </select>
          </label>
        </div>
        {form.type === 'site'
          ? <label>Páginas do site<textarea rows={3} value={form.url} onChange={e => setForm(f => ({ ...f, url: e.target.value }))} placeholder={type.placeholder} /></label>
          : <label>{form.type === 'archive' ? 'Busca ou URL' : 'URL'}<input value={form.url} onChange={e => setForm(f => ({ ...f, url: e.target.value }))} placeholder={type.placeholder} /></label>}
        <div className="small muted">{type.hint}</div>
        {form.type === 'site' && (
          <>
            <label>Entrar nos links que contêm (opcional)<input value={form.follow} onChange={e => setForm(f => ({ ...f, follow: e.target.value }))} placeholder="/torrent/   ou   /filme/" /></label>
            <div className="small muted">
              Use quando os magnets ficam na página de cada item e não na listagem. O agente entra só nos links do mesmo site que
              contêm esse trecho, um nível, no máximo 30 páginas por rodada, e não volta em páginas que já resolveu.
            </div>
          </>
        )}
        <div className="form-grid">
          <label>Canal
            <select value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))}>
              <option value="auto">Automático (a IA decide)</option>
              {Object.entries(CATEGORY_LABELS).filter(([k]) => k !== 'adulto').map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
          </label>
          <label className="checkbox"><input type="checkbox" checked={form.require_ptbr} onChange={e => setForm(f => ({ ...f, require_ptbr: e.target.checked }))} /> Filmes e séries só com áudio ou legenda PT-BR</label>
        </div>
        <button className="btn primary" disabled={!form.name.trim() || !form.url.trim()}>Adicionar fonte</button>
      </form>

      <div className="page-head">
        <h3>Histórico</h3>
        <button className="btn ghost small" onClick={clearLog}>Limpar testes e erros</button>
      </div>
      <div className="admin-list">
        {data.log.length === 0 && <div className="empty-mini">Nada por aqui ainda. Rode o agente para ver o que ele encontra.</div>}
        {data.log.map(l => (
          <div key={l.id} className="admin-row">
            <span className={`status ${STATUS_CLASS[l.status]}`}>{STATUS_LABELS[l.status] || l.status}</span>
            <div className="admin-row-main">
              {l.in_catalog && l.status === 'posted'
                ? <Link to={`/t/${l.infohash}`} className="strong">{l.title}</Link>
                : <span className="strong">{l.title || <span className="muted">(sem título)</span>}</span>}
              <div className="tiny muted">{l.source_name || 'fonte removida'} · {ago(l.at)}{l.reason && ` · ${l.reason}`}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
