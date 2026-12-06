// Configurações do app (ficam em userData/settings.json).
import fs from 'node:fs'
import path from 'node:path'

export const DEFAULT_SETTINGS = {
  downloadPath: null, // null = Downloads/TheAnonyBay
  maxDownloadKBps: 0, // 0 = sem limite
  maxUploadKBps: 0,
  startWithSystem: false,
  startMinimized: true, // ao iniciar com o sistema, vai direto para a bandeja
  lowMemoryMode: 'auto' // 'auto' | 'on' | 'off': sem pré-carregamento quando a memória está curta
}

export class Settings {
  constructor (file) {
    this.file = file
    try { this.values = { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(file, 'utf8')) } } catch { this.values = { ...DEFAULT_SETTINGS } }
  }

  get () { return { ...this.values } }

  set (patch) {
    for (const [key, value] of Object.entries(patch || {})) {
      if (!(key in DEFAULT_SETTINGS)) continue
      if (key === 'maxDownloadKBps' || key === 'maxUploadKBps') this.values[key] = Math.max(0, Math.min(1_000_000, Math.floor(Number(value) || 0)))
      else if (key === 'downloadPath') this.values[key] = value ? path.resolve(String(value)) : null
      else if (key === 'lowMemoryMode') this.values[key] = ['auto', 'on', 'off'].includes(value) ? value : 'auto'
      else this.values[key] = !!value
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(this.file, JSON.stringify(this.values, null, 2))
    return this.get()
  }
}
