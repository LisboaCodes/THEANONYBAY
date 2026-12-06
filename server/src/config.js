// Configuração do super nó. A chave pública de admin é a raiz de confiança da rede;
// sem ela o nó roda em "modo desenvolvimento" (a própria chave do nó faz o papel de admin).
import fs from 'node:fs'
import path from 'node:path'
import { dataDir } from './db.js'

export const configFile = path.join(dataDir, 'config.json')

export function readConfig () {
  try { return JSON.parse(fs.readFileSync(configFile, 'utf8')) } catch { return {} }
}

export function writeConfig (patch) {
  const next = { ...readConfig(), ...patch }
  fs.writeFileSync(configFile, JSON.stringify(next, null, 2))
  return next
}

/** Chave de admin configurada (env tem prioridade). null = modo desenvolvimento. */
export const configuredAdminPubkey = () => {
  const key = process.env.ADMIN_PUBKEY || readConfig().adminPubkey || null
  return /^[a-f0-9]{64}$/.test(key || '') ? key : null
}
