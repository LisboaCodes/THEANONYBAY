import { useEffect, useState } from 'react'

// Preferências de conteúdo, guardadas neste computador.
const KEY = 'anonybay.prefs'
const DEFAULTS = {
  showAdult: false, // conteúdo +18 no feed (exige confirmar idade)
  blurAdult: true // capas +18 borradas até passar o mouse
}

const read = () => {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY)) } } catch { return { ...DEFAULTS } }
}

export function setPrefs (patch) {
  const next = { ...read(), ...patch }
  try { localStorage.setItem(KEY, JSON.stringify(next)) } catch {}
  window.dispatchEvent(new CustomEvent('anonybay:prefs', { detail: next }))
  return next
}

export function usePrefs () {
  const [prefs, setState] = useState(read)
  useEffect(() => {
    const onChange = (e) => setState(e.detail)
    window.addEventListener('anonybay:prefs', onChange)
    return () => window.removeEventListener('anonybay:prefs', onChange)
  }, [])
  return prefs
}

export const isAdult = (t) => t?.category === 'adulto'
