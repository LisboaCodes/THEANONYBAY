import { app, BrowserWindow, ipcMain, shell, Tray, Menu, nativeImage, Notification, dialog } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TorrentEngine } from './engine.js'
import { P2PNode } from './p2p.js'
import { AdminSession } from './admin.js'
import { Settings } from './settings.js'
import fs from 'node:fs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// Configuração embutida no app: chave de admin (raiz de confiança) e super nós iniciais
const appConfig = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'anonybay.config.json'), 'utf8')) } catch { return {} }
})()
const API_URL = process.env.API_URL || appConfig.nodes?.[0] || 'http://127.0.0.1:4000'
// Libera video.audioTracks no player: escolher entre áudio dublado e original nos arquivos DUAL (MKV/MP4 com várias faixas)
app.commandLine.appendSwitch('enable-blink-features', 'AudioVideoTracks')
const DEV_SERVER_URL = 'http://localhost:5173'

let win = null
let tray = null
let engine = null
let p2p = null
let admin = null
let settings = null
// Aberto pelo sistema na inicialização: começa só na bandeja
const launchedHidden = process.argv.includes('--hidden')
let quitting = false
let trayHintShown = false

// Já existe uma instância (ex.: rodando na bandeja): ela traz a janela para frente e esta sai na hora,
// sem iniciar motor/rede (sair no meio da inicialização derrubava o processo).
const isPrimaryInstance = app.requestSingleInstanceLock()
if (!isPrimaryInstance) app.exit(0)
app.on('second-instance', () => showWindow())

function showWindow () {
  if (!win) return
  win.show()
  win.focus()
}

function createWindow () {
  win = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#efe7da',
    title: 'TheAnonyBay',
    autoHideMenuBar: true,
    show: !launchedHidden, // iniciado com o sistema: fica só na bandeja, fazendo seed
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  if (app.isPackaged) win.loadFile(path.join(__dirname, '../dist/index.html'))
  else win.loadURL(DEV_SERVER_URL)

  // Links externos abrem no navegador; a janela nunca navega para fora do app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(DEV_SERVER_URL) && !url.startsWith('file://')) e.preventDefault()
  })

  // Fechar a janela não para o seed: o app continua na bandeja
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    win.hide()
    if (!trayHintShown && Notification.isSupported()) {
      trayHintShown = true
      new Notification({
        title: 'TheAnonyBay continua compartilhando',
        body: 'O app segue fazendo seed na bandeja. Clique com o botão direito no ícone para sair.'
      }).show()
    }
  })
}

// Ícone simples gerado em código (círculo marrom) para não depender de arquivo de imagem
function trayIcon () {
  const size = 16
  const buf = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - 7.5, y - 7.5)
      const i = (y * size + x) * 4
      if (d <= 7.5) buf.set([0x1d, 0x4f, 0x8a, 0xff], i) // BGRA (marrom sépia)
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size })
}

function createTray () {
  tray = new Tray(trayIcon())
  tray.setToolTip('TheAnonyBay — compartilhando')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir TheAnonyBay', click: showWindow },
    { type: 'separator' },
    { label: 'Sair (para de compartilhar)', click: () => { quitting = true; app.quit() } }
  ]))
  tray.on('click', showWindow)
}

function registerIpc () {
  const handle = (channel, fn) => ipcMain.handle(channel, async (_e, ...args) => {
    try { return { data: await fn(...args) } } catch (err) { return { error: err.message } }
  })

  handle('auth:token', (token) => engine.setToken(token))
  handle('torrent:add', async (source, title, opts) => (await engine.add(source, title, opts)).meta.infoHash)
  handle('torrent:prefetch', (source, title) => engine.prefetch(source, title))
  handle('torrent:create', (inputPath, opts) => engine.createTorrent(inputPath, opts))
  handle('torrent:stream', (source, title) => engine.stream(source, title))
  handle('torrent:list', () => engine.list())
  handle('torrent:pause', (infoHash) => engine.pause(infoHash))
  handle('torrent:resume', (infoHash) => { engine.resume(infoHash) })
  handle('torrent:remove', (infoHash, deleteFiles) => engine.remove(infoHash, !!deleteFiles))
  handle('torrent:openFolder', (infoHash) => shell.showItemInFolder(engine.folderOf(infoHash)))
  handle('player:external', (infoHash) => engine.openExternalPlayer(infoHash))
  // kind: 'file' | 'folder' — devolve o caminho escolhido ou null
  handle('dialog:pick', async (kind) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      properties: [kind === 'folder' ? 'openDirectory' : 'openFile']
    })
    return canceled ? null : filePaths[0]
  })

  // Rede P2P
  handle('p2p:status', () => p2p.status())
  handle('p2p:setAdminPubkey', (pubkey) => p2p.setAdminPubkey(pubkey))
  handle('app:config', () => ({ adminPubkey: appConfig.adminPubkey || null, nodes: appConfig.nodes || [API_URL] }))
  // O app troca de super nó quando um cai; as estatísticas de seed acompanham
  handle('app:apiBase', (url) => { if (/^https?:\/\//.test(url)) engine.apiUrl = url.replace(/\/$/, '') })

  // Chave de admin (pendrive)
  handle('admin:status', () => admin.status())
  handle('admin:unlock', (fileText, passphrase) => admin.unlock(fileText, passphrase))
  handle('admin:lock', () => admin.lock())
  handle('admin:publish', (kind, content) => admin.publish(kind, content))

  // Configurações
  handle('settings:get', () => ({ ...settings.get(), defaultDownloadPath: path.join(app.getPath('downloads'), 'TheAnonyBay'), lowMemoryNow: engine.lowMemory() }))
  handle('settings:set', (patch) => {
    const next = settings.set(patch)
    engine.applySettings(next)
    applyLoginItem(next)
    return next
  })
  handle('p2p:publish', (kind, content) => p2p.publish(kind, content))
  handle('p2p:ingest', (events) => p2p.ingest(events))
  handle('p2p:linkProof', (userId) => p2p.linkProof(userId))
  handle('p2p:feed', (query) => p2p.feed(query))
  handle('p2p:detail', (infohash) => p2p.detail(infohash))
}

function applyLoginItem ({ startWithSystem, startMinimized }) {
  if (!app.isPackaged) return // em desenvolvimento não registra o Electron "cru" no sistema
  app.setLoginItemSettings({ openAtLogin: startWithSystem, args: startMinimized ? ['--hidden'] : [] })
}

app.whenReady().then(() => {
  if (!isPrimaryInstance) return
  settings = new Settings(path.join(app.getPath('userData'), 'settings.json'))
  engine = new TorrentEngine({
    downloadPath: settings.get().downloadPath || path.join(app.getPath('downloads'), 'TheAnonyBay'),
    statePath: path.join(app.getPath('userData'), 'torrents.json'),
    apiUrl: API_URL,
    onProfile: (profile) => win?.webContents.send('profile', profile)
  })
  p2p = new P2PNode({
    dir: path.join(app.getPath('userData'), 'p2p'),
    builtinAdmin: appConfig.adminPubkey,
    onStatus: (status) => win?.webContents.send('p2p:status', status)
  })
  p2p.start().catch(err => console.error('[p2p]', err.message))
  admin = new AdminSession({ p2p })
  engine.applySettings(settings.get())
  applyLoginItem(settings.get())
  registerIpc()
  createWindow()
  createTray()
})

// Antes de sair: envia as últimas estatísticas e salva o estado
app.on('before-quit', async (e) => {
  quitting = true
  if (engine && !engine.destroyed) {
    e.preventDefault()
    await Promise.all([engine.destroy(), p2p?.destroy()])
    app.quit()
  }
})
