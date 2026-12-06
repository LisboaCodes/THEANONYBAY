// Quem manda na rede. A raiz de confiança é a chave de ADMIN (arquivo no pendrive do dono).
//
//   admin ──certifica──> super nós (role "node", com URL) ──certificam──> usuários (role "user")
//   admin ──certifica──> moderadores (role "mod")         admin ──assina──> bans
//
// Servidor e app usam esta mesma lógica, então todos chegam à mesma conclusão sem consultar ninguém.

export class Trust {
  constructor (getAdminPubkey) {
    this.getAdminPubkey = getAdminPubkey
    this.certs = new Map() // chave certificada -> [eventos cert]
    this.bans = new Map() // chave banida -> [eventos ban]
  }

  get admin () { return this.getAdminPubkey() }

  ingest (e) {
    if (e.kind === 'cert') push(this.certs, e.content.pubkey, e)
    else if (e.kind === 'ban') push(this.bans, e.content.target, e)
  }

  /** Último certificado emitido pelo admin para a chave (ignora os de outros emissores). */
  adminCert (pubkey) {
    return latest((this.certs.get(pubkey) || []).filter(c => c.pubkey === this.admin))
  }

  isNode (pubkey) {
    return !!pubkey && this.adminCert(pubkey)?.content.role === 'node'
  }

  /** Certificado válido mais recente: papéis especiais só do admin; "user" também de super nós. */
  certOf (pubkey) {
    const valid = (this.certs.get(pubkey) || []).filter(c =>
      c.pubkey === this.admin || (c.content.role === 'user' && this.isNode(c.pubkey)))
    // Um papel dado pelo admin (mod, revoked…) prevalece sobre o "user" emitido por um nó
    const fromAdmin = this.adminCert(pubkey)
    if (fromAdmin && fromAdmin.content.role !== 'user') return fromAdmin.content
    return latest(valid)?.content || null
  }

  roleOf (pubkey) {
    if (pubkey && pubkey === this.admin) return 'admin'
    const role = this.certOf(pubkey)?.role
    return role === 'revoked' ? null : role || null
  }

  /** Pode editar/ocultar posts: admin, moderadores e super nós (que agem em nome deles pela API). */
  isMod (pubkey) {
    const role = this.roleOf(pubkey)
    return role === 'admin' || role === 'mod' || role === 'node'
  }

  isBanned (pubkey) {
    if (!pubkey || pubkey === this.admin) return false
    const ban = latest((this.bans.get(pubkey) || []).filter(b => b.pubkey === this.admin))
    return !!ban?.content.active
  }

  /** Super nós autorizados pelo admin, com a URL de cada um (lista de failover). */
  nodes () {
    const out = []
    for (const pubkey of this.certs.keys()) {
      const cert = this.adminCert(pubkey)
      if (cert?.content.role === 'node') out.push({ pubkey, name: cert.content.username, url: cert.content.url || null, since: cert.created_at })
    }
    return out.sort((a, b) => a.since - b.since)
  }
}

function push (map, key, value) {
  if (!map.has(key)) map.set(key, [])
  map.get(key).push(value)
}

function latest (events) {
  let best = null
  for (const e of events) if (!best || e.created_at > best.created_at || (e.created_at === best.created_at && e.id > best.id)) best = e
  return best
}
