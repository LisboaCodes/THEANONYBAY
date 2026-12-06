import { Fragment, useEffect, useRef, useState } from 'react'
import { api } from '../lib/api.js'
import { useAuth } from '../lib/auth.jsx'
import { adminPublish } from './Admin.jsx'

const STORAGE_KEY = 'anonybay.assistant'

const SUGGESTIONS = {
  admin: ['Mostre as denúncias de hoje', 'Quais torrents estão sem seed?', 'Resumo da comunidade', 'Como gero a chave de admin e guardo no pendrive?'],
  mod: ['Mostre as denúncias de hoje', 'Quais torrents estão sem seed?', 'Torrents ocultos', 'Últimos comentários']
}

/** Executa uma ação proposta pelo assistente pelos mesmos caminhos dos botões do painel. */
async function execute (a) {
  switch (a.type) {
    case 'hide':
    case 'unhide':
      await api(`/mod/torrents/${a.infohash}/hide`, { method: 'POST', body: { hidden: a.type === 'hide' } })
      return `“${a.target}” ${a.type === 'hide' ? 'ocultado' : 'reexibido'}.`
    case 'delete_torrent':
      await api(`/torrents/${a.infohash}`, { method: 'DELETE' })
      return `“${a.target}” excluído da comunidade.`
    case 'resolve_report':
      await api(`/mod/reports/${a.reportId}/resolve`, { method: 'POST' })
      return `Denúncia ${a.target} resolvida.`
    case 'ban':
    case 'unban': {
      const active = a.type === 'ban'
      await api(`/admin/users/${a.userId}/ban`, { method: 'POST', body: { active } })
      const key = await window.anony.admin.status().catch(() => ({}))
      if (!key.unlocked) return `${a.username} ${active ? 'banido' : 'desbanido'} nos super nós. Desbloqueie a chave de admin para valer também na rede P2P.`
      for (const pk of a.pubkeys) await adminPublish('ban', { target: pk, active, username: a.username.slice(0, 30) })
      return `${a.username} ${active ? 'banido' : 'desbanido'} nos super nós e na rede P2P.`
    }
    case 'make_mod':
    case 'remove_mod': {
      const key = await window.anony.admin.status().catch(() => ({}))
      if (!key.unlocked) throw new Error('Desbloqueie a chave de admin em Administração para mudar moderadores.')
      if (!a.pubkeys.length) throw new Error(`${a.username} ainda não abriu o app (não tem chave P2P).`)
      const role = a.type === 'make_mod' ? 'mod' : 'user'
      for (const pk of a.pubkeys) await adminPublish('cert', { pubkey: pk, username: a.username, role })
      return role === 'mod' ? `${a.username} agora é moderador.` : `${a.username} deixou de ser moderador.`
    }
    default:
      throw new Error('Ação desconhecida.')
  }
}

// Markdown mínimo das respostas: **negrito**, `código`, blocos ```, listas e parágrafos
function inline (text) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) =>
    part.startsWith('**') ? <b key={i}>{part.slice(2, -2)}</b>
      : part.startsWith('`') ? <code key={i}>{part.slice(1, -1)}</code>
        : <Fragment key={i}>{part}</Fragment>)
}

function Markdown ({ text }) {
  const blocks = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.startsWith('```')) {
      const code = []
      while (++i < lines.length && !lines[i].startsWith('```')) code.push(lines[i])
      blocks.push(<pre key={blocks.length}><code>{code.join('\n')}</code></pre>)
    } else if (/^\s*([-*]|\d+\.)\s/.test(line)) {
      const ordered = /^\s*\d+\./.test(line)
      const items = []
      while (i < lines.length && /^\s*([-*]|\d+\.)\s/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*]|\d+\.)\s/, ''))
      i--
      const List = ordered ? 'ol' : 'ul'
      blocks.push(<List key={blocks.length}>{items.map((it, j) => <li key={j}>{inline(it)}</li>)}</List>)
    } else if (line.trim()) {
      blocks.push(<p key={blocks.length}>{inline(line.replace(/^#+\s*/, ''))}</p>)
    }
  }
  return <>{blocks}</>
}

function ActionCard ({ action, state, onConfirm, onDismiss }) {
  return (
    <div className={`action-card ${state?.status || ''}`}>
      <div>
        <b>{action.label}</b> · {action.target}
        {action.reason && <div className="small muted">Motivo: {action.reason}</div>}
        {state?.text && <div className={`small ${state.status === 'error' ? 'warn' : 'good'}`}>{state.text}</div>}
      </div>
      {!state?.status || state.status === 'error'
        ? (
          <div className="action-buttons">
            <button className={`btn small ${['ban', 'delete_torrent'].includes(action.type) ? 'danger' : 'primary'}`} onClick={onConfirm}>Confirmar</button>
            <button className="btn small ghost" onClick={onDismiss}>Ignorar</button>
          </div>
          )
        : state.status === 'running' ? <span className="small muted">Executando…</span> : null}
    </div>
  )
}

export default function Assistant () {
  const { user } = useAuth()
  const [messages, setMessages] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(STORAGE_KEY)) || [] } catch { return [] }
  })
  const [actionState, setActionState] = useState({})
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const endRef = useRef(null)

  useEffect(() => {
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(messages)) } catch {}
    endRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, busy])

  const send = async (text) => {
    const content = text.trim()
    if (!content || busy) return
    const next = [...messages, { role: 'user', content }]
    setMessages(next)
    setInput('')
    setBusy(true)
    try {
      const { reply, actions } = await api('/assistant', { method: 'POST', body: { messages: next.map(({ role, content }) => ({ role, content })) } })
      setMessages(m => [...m, { role: 'assistant', content: reply, actions }])
    } catch (err) {
      setMessages(m => [...m, { role: 'assistant', content: `⚠ ${err.message}`, error: true }])
    } finally {
      setBusy(false)
    }
  }

  const confirm = async (action) => {
    setActionState(s => ({ ...s, [action.id]: { status: 'running' } }))
    try {
      const text = await execute(action)
      setActionState(s => ({ ...s, [action.id]: { status: 'done', text: `✓ ${text}` } }))
    } catch (err) {
      setActionState(s => ({ ...s, [action.id]: { status: 'error', text: err.message } }))
    }
  }
  const dismiss = (action) => setActionState(s => ({ ...s, [action.id]: { status: 'dismissed', text: 'Ignorada.' } }))

  const clear = () => { setMessages([]); setActionState({}) }

  return (
    <div className="assistant">
      <div className="page-head">
        <h1>💬 Assistente</h1>
        {messages.length > 0 && <button className="btn ghost small" onClick={clear}>Nova conversa</button>}
      </div>

      <div className="chat">
        {messages.length === 0 && (
          <div className="chat-empty">
            <p>Pergunte sobre a comunidade ou peça uma ação de moderação. Eu consulto os dados e, para qualquer mudança, deixo um botão para você confirmar.</p>
            <div className="suggestions">
              {SUGGESTIONS[user.role === 'admin' ? 'admin' : 'mod'].map(s => <button key={s} className="pill" onClick={() => send(s)}>{s}</button>)}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={`bubble ${m.role} ${m.error ? 'error' : ''}`}>
            {m.role === 'assistant' ? <Markdown text={m.content} /> : m.content}
            {m.actions?.map(a => (
              <ActionCard key={a.id} action={a} state={actionState[a.id]} onConfirm={() => confirm(a)} onDismiss={() => dismiss(a)} />
            ))}
          </div>
        ))}
        {busy && <div className="bubble assistant typing">Consultando…</div>}
        <div ref={endRef} />
      </div>

      <form className="chat-input" onSubmit={e => { e.preventDefault(); send(input) }}>
        <textarea
          rows={2}
          value={input}
          placeholder="Ex.: bane o usuário fulano por spam · quais torrents estão sem seed?"
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input) } }}
        />
        <button className="btn primary" disabled={busy || !input.trim()}>Enviar</button>
      </form>
    </div>
  )
}
