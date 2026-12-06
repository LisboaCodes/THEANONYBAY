// Anti-spam da rede P2P: limita quantos eventos cada chave publica, contando pela data em que o
// evento foi assinado. Usa a data do evento (e não a de chegada) para não bloquear a sincronização
// inicial, quando um app novo recebe de uma vez o histórico de todo mundo.
// Admin, super nós e moderadores (decidido por quem chama) não têm limite.

const LIMITS = [
  { window: 60, max: 30 }, // 30 eventos por minuto
  { window: 3600, max: 400 } // 400 por hora
]

export class EventRateLimiter {
  constructor () {
    this.counts = new Map() // `${pubkey}:${janela}:${bucket}` -> quantidade
  }

  /** Conta o evento e diz se ele cabe nos limites da chave. */
  allow (event) {
    const keys = LIMITS.map(l => `${event.pubkey}:${l.window}:${Math.floor(event.created_at / l.window)}`)
    if (keys.some((k, i) => (this.counts.get(k) || 0) >= LIMITS[i].max)) return false
    for (const k of keys) this.counts.set(k, (this.counts.get(k) || 0) + 1)
    if (this.counts.size > 200_000) this.counts.clear() // memória limitada; recomeça a contagem
    return true
  }
}

/** Limite simples por IP para a API (POST /events). */
export class IpRateLimiter {
  constructor ({ max = 120, windowMs = 60_000 } = {}) {
    Object.assign(this, { max, windowMs })
    this.hits = new Map()
  }

  allow (ip) {
    const now = Date.now()
    const entry = this.hits.get(ip)
    if (!entry || now - entry.start > this.windowMs) {
      this.hits.set(ip, { start: now, count: 1 })
      if (this.hits.size > 50_000) this.hits.clear()
      return true
    }
    entry.count++
    return entry.count <= this.max
  }
}
