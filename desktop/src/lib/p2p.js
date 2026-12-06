import { useEffect, useState } from 'react'
import { api } from './api.js'

/**
 * Publica uma ação da comunidade: assina com a chave do app, espalha pela rede P2P
 * e entrega também ao servidor (se ele estiver fora do ar, chega depois pela própria rede).
 */
export async function publish (kind, content) {
  const event = await window.anony.p2p.publish(kind, content)
  await api('/events', { method: 'POST', body: event }).catch(() => {})
  return event
}

/** Lê da API e, se o servidor não responder, do catálogo local da rede P2P. */
export async function withFallback (fromApi, fromP2P) {
  try {
    return { data: await fromApi(), offline: false }
  } catch (err) {
    if (err.status) throw err // o servidor respondeu com erro de verdade (404, 403…)
    const data = await fromP2P()
    if (data == null) throw err
    return { data, offline: true }
  }
}

export function useP2PStatus () {
  const [status, setStatus] = useState(null)
  useEffect(() => {
    window.anony?.p2p.status().then(setStatus).catch(() => {})
    const off = window.anony?.p2p.onStatus(setStatus)
    const timer = setInterval(() => window.anony?.p2p.status().then(setStatus).catch(() => {}), 5000)
    return () => { off?.(); clearInterval(timer) }
  }, [])
  return status
}
