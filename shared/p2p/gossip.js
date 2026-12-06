// Propagação de eventos entre peers via Hyperswarm (DHT + hole punching).
// Protocolo: mensagens JSON separadas por quebra de linha.
//   inv    { ids }     "estes são os eventos que eu tenho"
//   get    { ids }     "me mande estes"
//   events { events }  eventos completos; quem recebe algo novo repassa aos outros peers
import { EventEmitter } from 'node:events'
import { TOPIC } from './events.js'

const MAX_LINE_BYTES = 8 * 1024 * 1024
const MAX_IDS_PER_GET = 5000
const EVENTS_PER_MESSAGE = 200

export class Gossip extends EventEmitter {
  /**
   * @param {object} opts
   * @param {Function} opts.Hyperswarm  classe do pacote `hyperswarm` (injetada por quem usa)
   * @param {object}   opts.store       { has(id), get(id), ids(), add(event) -> boolean, count() }
   */
  constructor ({ Hyperswarm, store }) {
    super()
    this.Hyperswarm = Hyperswarm
    this.store = store
    this.peers = new Set()
  }

  async start () {
    this.swarm = new this.Hyperswarm()
    this.swarm.on('connection', (conn) => this.onConnection(conn))
    this.discovery = this.swarm.join(TOPIC, { server: true, client: true })
    this.discovery.flushed().then(() => this.emit('ready')).catch(() => {})
  }

  onConnection (conn) {
    this.peers.add(conn)
    this.emit('peers', this.peers.size)
    let buffer = ''
    conn.on('data', (chunk) => {
      buffer += chunk.toString()
      if (buffer.length > MAX_LINE_BYTES) return conn.destroy()
      let nl
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        if (line) this.onMessage(conn, line)
      }
    })
    conn.on('error', () => {})
    conn.on('close', () => {
      this.peers.delete(conn)
      this.emit('peers', this.peers.size)
    })
    this.send(conn, { t: 'inv', ids: this.store.ids() })
  }

  onMessage (conn, line) {
    let msg
    try { msg = JSON.parse(line) } catch { return conn.destroy() }
    if (msg.t === 'inv' && Array.isArray(msg.ids)) {
      const missing = msg.ids.filter(id => typeof id === 'string' && !this.store.has(id)).slice(0, MAX_IDS_PER_GET)
      if (missing.length) this.send(conn, { t: 'get', ids: missing })
    } else if (msg.t === 'get' && Array.isArray(msg.ids)) {
      const events = msg.ids.slice(0, MAX_IDS_PER_GET).map(id => this.store.get(id)).filter(Boolean)
      for (let i = 0; i < events.length; i += EVENTS_PER_MESSAGE) {
        this.send(conn, { t: 'events', events: events.slice(i, i + EVENTS_PER_MESSAGE) })
      }
    } else if (msg.t === 'events' && Array.isArray(msg.events)) {
      const fresh = msg.events.filter(e => this.store.add(e))
      if (fresh.length) {
        this.broadcast(fresh, conn)
        this.emit('events', fresh)
      }
    }
  }

  send (conn, msg) {
    try { conn.write(JSON.stringify(msg) + '\n') } catch {}
  }

  broadcast (events, except) {
    for (const peer of this.peers) if (peer !== except) this.send(peer, { t: 'events', events })
  }

  /** Publica um evento local (já assinado). */
  publish (event) {
    const fresh = this.store.add(event)
    if (fresh) {
      this.broadcast([event])
      this.emit('events', [event])
    }
    return fresh
  }

  status () {
    return { peers: this.peers.size, events: this.store.count() }
  }

  async destroy () {
    await this.swarm?.destroy().catch(() => {})
  }
}
