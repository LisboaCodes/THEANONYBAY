import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { addNodes, api, getToken, setToken } from './api.js'

const AuthContext = createContext(null)

/**
 * Liga a chave P2P deste app à conta: o servidor confere a assinatura e emite um certificado
 * ("esta chave é fulano") que circula pela rede — assim outros peers mostram o seu nome.
 */
async function linkP2PIdentity (me) {
  const p2p = window.anony?.p2p
  if (!p2p) return
  const config = await api('/config')
  // Em produção a chave de admin vem embutida no app; a do nó só vale em modo desenvolvimento
  await p2p.setAdminPubkey(config.adminPubkey)
  addNodes(config.nodes?.map(n => n.url))
  const { cert } = await api('/me/key', { method: 'POST', body: await p2p.linkProof(me.id) })
  await p2p.ingest(cert)
}

export function AuthProvider ({ children }) {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(!!getToken())

  const applySession = useCallback(({ token, user }) => {
    setToken(token)
    window.anony?.setToken(token)
    setUser(user)
  }, [])

  const logout = useCallback(() => {
    setToken(null)
    window.anony?.setToken(null)
    setUser(null)
  }, [])

  const refresh = useCallback(async () => {
    try {
      const me = await api('/me')
      setUser(me)
      linkP2PIdentity(me).catch(err => console.warn('[p2p] não foi possível vincular a chave:', err.message))
    } catch (err) {
      if (err.status === 401) logout()
    }
  }, [logout])

  useEffect(() => {
    const token = getToken()
    if (!token) return
    window.anony?.setToken(token)
    refresh().finally(() => setLoading(false))
  }, [refresh])

  // O processo principal envia o perfil atualizado depois de cada relatório de seed
  // (mescla para não perder campos privados como announceUrl, que só vêm de /me)
  useEffect(() => window.anony?.onProfile((profile) => setUser(prev => prev && { ...prev, ...profile })), [])

  const startSession = async (path, username, password, email) => {
    applySession(await api(path, { method: 'POST', body: { username, password, email: email || undefined } }))
    await refresh()
  }
  const login = (username, password) => startSession('/auth/login', username, password)
  const register = (username, password, email) => startSession('/auth/register', username, password, email)

  return (
    <AuthContext.Provider value={{ user, setUser, loading, login, register, logout, refresh }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
