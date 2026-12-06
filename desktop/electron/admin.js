// Chave de ADMIN carregada do arquivo (pendrive). Fica decifrada só na memória enquanto
// o painel está desbloqueado; nunca é gravada no disco do app.
import { decryptIdentity, signEvent } from '../../shared/p2p/events.js'

export class AdminSession {
  constructor ({ p2p }) {
    this.p2p = p2p
    this.identity = null
  }

  unlock (fileText, passphrase) {
    let file
    try { file = JSON.parse(fileText) } catch { throw new Error('Arquivo de chave inválido.') }
    const identity = decryptIdentity(file, passphrase)
    const root = this.p2p.status().adminPubkey
    if (root && identity.publicKey !== root) {
      throw new Error('Esta chave não é a chave de admin desta rede.')
    }
    this.identity = identity
    return this.status()
  }

  lock () {
    this.identity = null
    return this.status()
  }

  status () {
    return { unlocked: !!this.identity, pubkey: this.identity?.publicKey || null }
  }

  /** Assina com a chave de admin e espalha pela rede P2P. Devolve o evento (o app também manda aos nós). */
  publish (kind, content) {
    if (!this.identity) throw new Error('Desbloqueie a chave de admin primeiro.')
    const event = signEvent(this.identity, kind, JSON.parse(JSON.stringify(content)))
    this.p2p.ingest(event)
    return event
  }
}
