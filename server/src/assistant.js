// Assistente da moderação: o admin/moderador conversa em português e a IA consulta os dados da comunidade
// por ferramentas. Ele nunca executa nada sozinho: ações (banir, ocultar, excluir…) voltam como propostas
// que a pessoa confirma no app, pelo mesmo caminho dos botões do painel.
import { randomBytes } from 'node:crypto'
import { db } from './db.js'
import { CATEGORIES } from './util.js'
import { swarmOf } from './tracker.js'
import { llmEnabled, LLM_MODEL, LLM_KEY, LLM_URL } from './agent.js'

const MAX_STEPS = 8
const MAX_HISTORY = 20
const MAX_ROWS = 50

const clampLimit = (n, fallback = 20) => Math.min(MAX_ROWS, Math.max(1, Number(n) || fallback))
const ratioOf = (u) => u.downloaded > 0 ? Math.round((u.uploaded / u.downloaded) * 100) / 100 : null

const ACTION_LABELS = {
  hide: 'Ocultar torrent',
  unhide: 'Reexibir torrent',
  delete_torrent: 'Excluir torrent',
  resolve_report: 'Marcar denúncia como resolvida',
  ban: 'Banir usuário',
  unban: 'Desbanir usuário',
  make_mod: 'Tornar moderador',
  remove_mod: 'Tirar de moderador'
}
const MOD_ACTIONS = ['hide', 'unhide', 'delete_torrent', 'resolve_report']
const ADMIN_ACTIONS = [...MOD_ACTIONS, 'ban', 'unban', 'make_mod', 'remove_mod']

// ---------- Ferramentas de consulta ----------

function findTorrent (target) {
  const t = String(target || '').trim()
  return db.prepare('SELECT infohash, title, hidden FROM torrents WHERE infohash = lower(?)').get(t) ||
    db.prepare('SELECT infohash, title, hidden FROM torrents WHERE title = ? COLLATE NOCASE').get(t) ||
    db.prepare("SELECT infohash, title, hidden FROM torrents WHERE title LIKE '%' || ? || '%' ORDER BY created_at DESC LIMIT 1").get(t)
}

const torrentRow = (t) => ({
  infohash: t.infohash,
  title: t.title,
  category: t.category,
  uploader: t.uploader,
  created_at: t.created_at,
  hidden: !!t.hidden,
  ...swarmOf(t)
})

const TORRENT_SELECT = `
  SELECT t.infohash, t.title, t.category, t.created_at, t.hidden, t.scrape_seeders, t.scrape_leechers, u.username AS uploader
  FROM torrents t LEFT JOIN users u ON u.id = t.uploader_id`

const TOOLS = {
  community_stats: {
    description: 'Números gerais da comunidade: usuários, torrents, ocultos, denúncias abertas, comentários e atividade das últimas 24 h.',
    parameters: {},
    run: () => ({
      users: db.prepare('SELECT COUNT(*) n FROM users').get().n,
      banned_users: db.prepare('SELECT COUNT(*) n FROM users WHERE banned = 1').get().n,
      torrents: db.prepare('SELECT COUNT(*) n FROM torrents').get().n,
      hidden_torrents: db.prepare('SELECT COUNT(*) n FROM torrents WHERE hidden = 1').get().n,
      open_reports: db.prepare('SELECT COUNT(*) n FROM reports WHERE resolved = 0').get().n,
      comments: db.prepare('SELECT COUNT(*) n FROM comments').get().n,
      new_torrents_24h: db.prepare("SELECT COUNT(*) n FROM torrents WHERE created_at >= datetime('now', '-1 day')").get().n,
      new_users_24h: db.prepare("SELECT COUNT(*) n FROM users WHERE created_at >= datetime('now', '-1 day')").get().n,
      by_category: db.prepare('SELECT category, COUNT(*) n FROM torrents GROUP BY category ORDER BY n DESC').all()
    })
  },
  list_reports: {
    description: 'Denúncias em aberto (as prioritárias primeiro). Use since_hours para "hoje" (24) ou um período.',
    parameters: { since_hours: { type: 'number', description: 'Só denúncias das últimas N horas (opcional).' } },
    run: ({ since_hours: hours }) => db.prepare(`
      SELECT r.id, r.kind, r.reason, r.priority, r.created_at, r.infohash, t.title, t.hidden, u.username AS reporter
      FROM reports r JOIN torrents t ON t.infohash = r.infohash JOIN users u ON u.id = r.user_id
      WHERE r.resolved = 0 AND (:h = 0 OR r.created_at >= datetime('now', '-' || :h || ' hours'))
      ORDER BY r.priority DESC, r.created_at DESC LIMIT ${MAX_ROWS}`).all({ h: Math.max(0, Number(hours) || 0) })
  },
  search_torrents: {
    description: 'Busca torrents por título, canal ou uploader. Devolve seeders/leechers atuais.',
    parameters: {
      query: { type: 'string', description: 'Trecho do título (opcional).' },
      category: { type: 'string', enum: CATEGORIES, description: 'Canal (opcional).' },
      uploader: { type: 'string', description: 'Nome do usuário que postou (opcional).' },
      limit: { type: 'number' }
    },
    run: ({ query = '', category = '', uploader = '', limit }) => db.prepare(`${TORRENT_SELECT}
      WHERE (:q = '' OR t.title LIKE '%' || :q || '%') AND (:c = '' OR t.category = :c) AND (:u = '' OR u.username = :u COLLATE NOCASE)
      ORDER BY t.created_at DESC LIMIT ${clampLimit(limit)}`).all({ q: String(query), c: String(category), u: String(uploader) }).map(torrentRow)
  },
  torrents_without_seeds: {
    description: 'Torrents visíveis que estão sem nenhum seeder agora (ninguém compartilhando).',
    parameters: { limit: { type: 'number' } },
    run: ({ limit }) => {
      const rows = db.prepare(`${TORRENT_SELECT} WHERE t.hidden = 0 ORDER BY t.created_at DESC`).all().map(torrentRow).filter(t => t.seeders === 0)
      return { total: rows.length, torrents: rows.slice(0, clampLimit(limit)) }
    }
  },
  hidden_torrents: {
    description: 'Torrents ocultos pela moderação ou por denúncias.',
    parameters: {},
    run: () => db.prepare(`${TORRENT_SELECT} WHERE t.hidden = 1 ORDER BY t.created_at DESC LIMIT ${MAX_ROWS}`).all().map(torrentRow)
  },
  recent_activity: {
    description: 'Últimos uploads e comentários da comunidade.',
    parameters: { limit: { type: 'number' } },
    run: ({ limit }) => db.prepare(`
      SELECT * FROM (
        SELECT 'upload' AS type, t.created_at, u.username, t.title, NULL AS body FROM torrents t JOIN users u ON u.id = t.uploader_id
        UNION ALL
        SELECT 'comment', c.created_at, u.username, t.title, substr(c.body, 1, 200) FROM comments c JOIN users u ON u.id = c.user_id JOIN torrents t ON t.infohash = c.infohash
      ) ORDER BY created_at DESC LIMIT ${clampLimit(limit)}`).all()
  },
  find_users: {
    admin: true,
    description: 'Busca usuários por nome ou e-mail (dados privados: só o admin).',
    parameters: { query: { type: 'string', description: 'Trecho do nome ou e-mail. Vazio = mais recentes.' }, limit: { type: 'number' } },
    run: ({ query = '', limit }) => db.prepare(`
      SELECT u.username, u.email, u.role, u.banned, u.uploaded, u.downloaded, u.created_at,
             (SELECT COUNT(*) FROM torrents t WHERE t.uploader_id = u.id) AS uploads
      FROM users u WHERE (:q = '' OR u.username LIKE '%' || :q || '%' OR u.email LIKE '%' || :q || '%')
      ORDER BY u.created_at DESC LIMIT ${clampLimit(limit)}`).all({ q: String(query) })
      .map(u => ({ ...u, banned: !!u.banned, ratio: ratioOf(u) }))
  },
  user_details: {
    admin: true,
    description: 'Detalhes de um usuário: papel, ban, ratio, uploads, comentários e denúncias recebidas nos torrents dele.',
    parameters: { username: { type: 'string' } },
    required: ['username'],
    run: ({ username }) => {
      const u = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(String(username || ''))
      if (!u) return { error: 'Usuário não encontrado.' }
      return {
        username: u.username,
        email: u.email,
        role: u.role,
        banned: !!u.banned,
        ratio: ratioOf(u),
        uploaded: u.uploaded,
        downloaded: u.downloaded,
        created_at: u.created_at,
        p2p_only: u.password_hash === '!',
        uploads: db.prepare(`${TORRENT_SELECT} WHERE t.uploader_id = ? ORDER BY t.created_at DESC LIMIT 10`).all(u.id).map(torrentRow),
        comments: db.prepare('SELECT COUNT(*) n FROM comments WHERE user_id = ?').get(u.id).n,
        reports_on_uploads: db.prepare('SELECT COUNT(*) n FROM reports r JOIN torrents t ON t.infohash = r.infohash WHERE t.uploader_id = ?').get(u.id).n
      }
    }
  }
}

// ---------- Propostas de ação (confirmadas pela pessoa no app) ----------

function proposeAction ({ action, target, reason }, isAdmin) {
  if (!(isAdmin ? ADMIN_ACTIONS : MOD_ACTIONS).includes(action)) return { error: `Ação não permitida para o seu papel: ${action}.` }
  const base = { id: randomBytes(6).toString('hex'), type: action, label: ACTION_LABELS[action], reason: String(reason || '').slice(0, 300) || null }
  if (['hide', 'unhide', 'delete_torrent'].includes(action)) {
    const t = findTorrent(target)
    if (!t) return { error: `Torrent não encontrado: ${target}.` }
    return { ...base, infohash: t.infohash, target: t.title }
  }
  if (action === 'resolve_report') {
    const r = db.prepare('SELECT r.id, t.title FROM reports r JOIN torrents t ON t.infohash = r.infohash WHERE r.id = ?').get(Number(target))
    if (!r) return { error: `Denúncia não encontrada: ${target}.` }
    return { ...base, reportId: r.id, target: `#${r.id} · ${r.title}` }
  }
  const u = db.prepare('SELECT id, username, role FROM users WHERE username = ? COLLATE NOCASE').get(String(target || ''))
  if (!u) return { error: `Usuário não encontrado: ${target}.` }
  if (u.role === 'admin') return { error: 'O admin não pode ser banido nem rebaixado.' }
  const pubkeys = db.prepare('SELECT pubkey FROM user_keys WHERE user_id = ?').all(u.id).map(k => k.pubkey)
  return { ...base, userId: u.id, username: u.username, pubkeys, target: u.username }
}

// ---------- Conversa ----------

const ADMIN_GUIDE = `Guia da chave de admin (use quando perguntarem):
1. No terminal, na pasta do servidor: cd server e depois npm run admin -- keygen
2. Ele pede uma senha forte (mínimo 10 caracteres) duas vezes e gera o arquivo admin-key.json na raiz do projeto, cifrado com essa senha. Ele também grava a chave pública em server/data/config.json e em desktop/anonybay.config.json. Se já existir um admin-key.json, ele se recusa a sobrescrever.
3. Copie o admin-key.json para o pendrive e apague a cópia do computador. Sem o arquivo e a senha, ninguém administra a rede, nem você: faça uma segunda cópia em outro pendrive guardado em lugar seguro.
4. Reinicie o servidor (ele sai do modo desenvolvimento).
5. Autorize este computador como super nó: npm run admin -- certify-node --key E:/admin-key.json (troque E: pela letra do pendrive).
6. No app: Administração → "Desbloquear chave" → escolha o admin-key.json do pendrive e digite a senha. A chave fica só na memória e some ao bloquear ou fechar o app.
Outros comandos: npm run admin -- show (mostra a chave do nó e a de admin), npm run admin -- revoke-node --key E:/admin-key.json --pubkey <chave do nó>.`

function systemPrompt (user) {
  const isAdmin = user.role === 'admin'
  return `Você é o assistente da moderação da comunidade TheAnonyBay (cliente de torrent com rede P2P híbrida). Fala português do Brasil, direto e curto.
Quem está falando: ${user.username} (${isAdmin ? 'admin, dono da rede' : 'moderador'}). Agora: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC.
Regras:
- Use as ferramentas para consultar dados reais; nunca invente números, nomes ou denúncias.
- Você não executa nada. Para qualquer mudança, chame propose_action: ela vira um botão "Confirmar" para a pessoa. Quando a pessoa pede uma ação ("oculta X", "bane Y"), chame propose_action direto, sem perguntar antes se ela quer: a confirmação já é o botão. Depois diga que a ação está aguardando confirmação.
- Proponha só o que foi pedido (ou o que for claramente necessário para o pedido). Para várias ações, chame propose_action uma vez por item.
- ${isAdmin ? 'Bans e moderadores só valem na rede P2P inteira com a chave de admin desbloqueada no app; sem ela, o ban vale apenas nos super nós.' : 'Moderadores podem ocultar, reexibir e excluir torrents e resolver denúncias. Bans e papéis são só do admin.'}
- Você não tem acesso à internet nem a sites externos: trabalha só com os dados da comunidade. Se pedirem para buscar ou baixar algo de um site, diga isso em uma frase, sem sermão, e lembre que magnets e links de .torrent se postam em Administração → 🤖 Agente → Postar por link.
- Respostas com listas: use tópicos curtos com o título e o dado principal.
${isAdmin ? ADMIN_GUIDE : ''}`
}

function toolSchemas (isAdmin) {
  const schemas = Object.entries(TOOLS)
    .filter(([, t]) => isAdmin || !t.admin)
    .map(([name, t]) => ({
      type: 'function',
      function: { name, description: t.description, parameters: { type: 'object', properties: t.parameters, required: t.required || [] } }
    }))
  schemas.push({
    type: 'function',
    function: {
      name: 'propose_action',
      description: 'Propõe uma ação de moderação para a pessoa confirmar no app. Alvo: título ou infohash (torrents), id (denúncias) ou nome de usuário.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: isAdmin ? ADMIN_ACTIONS : MOD_ACTIONS },
          target: { type: 'string' },
          reason: { type: 'string', description: 'Motivo curto (aparece para a pessoa).' }
        },
        required: ['action', 'target']
      }
    }
  })
  return schemas
}

async function chat (messages, tools) {
  const res = await fetch(`${LLM_URL}/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(90000),
    headers: { authorization: `Bearer ${LLM_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: LLM_MODEL, temperature: 0.2, max_tokens: 1500, messages, tools })
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(`IA: ${data.error?.message || `HTTP ${res.status}`}`), { statusCode: 502 })
  return data.choices?.[0]?.message || { content: '' }
}

/**
 * Uma volta da conversa. history = [{ role: 'user' | 'assistant', content }].
 * Devolve a resposta em texto e as ações propostas (ainda não executadas).
 */
export async function askAssistant (user, history = []) {
  if (!llmEnabled()) throw Object.assign(new Error('Assistente sem IA configurada: defina AGENT_API_KEY no server/.env.'), { statusCode: 503 })
  const isAdmin = user.role === 'admin'
  const tools = toolSchemas(isAdmin)
  const messages = [
    { role: 'system', content: systemPrompt(user) },
    ...history.slice(-MAX_HISTORY)
      .filter(m => ['user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content.trim())
      .map(m => ({ role: m.role, content: m.content.slice(0, 4000) }))
  ]
  if (messages.at(-1)?.role !== 'user') throw Object.assign(new Error('Mande uma mensagem.'), { statusCode: 400 })

  const actions = []
  for (let step = 0; step < MAX_STEPS; step++) {
    const reply = await chat(messages, tools)
    if (!reply.tool_calls?.length) return { reply: reply.content || '…', actions }
    messages.push({ role: 'assistant', content: reply.content || null, tool_calls: reply.tool_calls })
    for (const call of reply.tool_calls) {
      let result
      try {
        const args = JSON.parse(call.function.arguments || '{}')
        if (call.function.name === 'propose_action') {
          result = proposeAction(args, isAdmin)
          if (!result.error) actions.push(result)
        } else {
          const tool = TOOLS[call.function.name]
          result = !tool || (tool.admin && !isAdmin) ? { error: 'Ferramenta indisponível.' } : tool.run(args)
        }
      } catch (err) {
        result = { error: err.message }
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result).slice(0, 12000) })
    }
  }
  return { reply: 'Precisei de passos demais para responder. Tente uma pergunta mais específica.', actions }
}
