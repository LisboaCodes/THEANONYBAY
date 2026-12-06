import { useEffect, useState } from 'react'

/** Lista de torrents do motor local, atualizada a cada segundo. */
export function useTorrents (intervalMs = 1000) {
  const [torrents, setTorrents] = useState([])
  useEffect(() => {
    let alive = true
    const load = () => window.anony?.list().then(list => alive && setTorrents(list)).catch(() => {})
    load()
    const timer = setInterval(load, intervalMs)
    return () => { alive = false; clearInterval(timer) }
  }, [intervalMs])
  return torrents
}
