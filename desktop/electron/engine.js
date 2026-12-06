// Motor de torrent: download, streaming via HTTP local e regras de seed da comunidade.
import WebTorrent from 'webtorrent'
import parseTorrent from 'parse-torrent'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'

const VIDEO_EXT = /\.(mp4|m4v|webm|mkv|mov|avi|wmv|ts)$/i
// Formatos que o player interno (Chromium) tenta tocar: MKV/MP4 com H.264, x265 (HEVC), VP9 ou AV1 e áudio AAC/Opus/MP3.
// Se o arquivo não abrir, ou se o áudio for AC3/DTS (imagem sem som), o player oferece o VLC. AVI/WMV/TS vão direto para o VLC.
const BROWSER_PLAYABLE_EXT = /\.(mp4|m4v|webm|ogv|mkv|mov)$/i
const SUBTITLE_EXT = /\.(srt|vtt)$/i

// Regras da comunidade para remover um torrent já baixado (= parar de compartilhar).
// Downloads incompletos podem ser cancelados a qualquer momento.
export const SEED_RULES = {
  minRatio: 1,
  minSeedSeconds: 30 * 60
}

const REPORT_INTERVAL_MS = 30_000
const TICK_MS = 5_000
const METADATA_TIMEOUT_MS = 90_000
const PREFETCH_TTL_MS = 3 * 60_000
const MAX_CONNS = 100

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function infohashFromMagnet (magnet) {
  const m = /xt=urn:btih:([a-f0-9]{40}|[a-z2-7]{32})(?:&|$)/i.exec(magnet || '')
  if (!m) return null
  if (m[1].length === 40) return m[1].toLowerCase()
  let bits = ''
  for (const c of m[1].toUpperCase()) bits += BASE32.indexOf(c).toString(2).padStart(5, '0')
  let hex = ''
  for (let i = 0; i + 4 <= bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16)
  return hex
}

const pickVideo = (torrent) => torrent.files
  .filter(f => VIDEO_EXT.test(f.name))
  .sort((a, b) => b.length - a.length)[0]

/** "Sintel.pt.srt" -> "pt"; sem código de idioma, usa o nome do arquivo */
const subtitleLabel = (name) => /\.([a-z]{2,3}(?:-[a-z]{2})?)\.(srt|vtt)$/i.exec(name)?.[1] || name.replace(SUBTITLE_EXT, '')

export class TorrentEngine {
  constructor ({ downloadPath, statePath, apiUrl, onProfile }) {
    Object.assign(this, { downloadPath, statePath, apiUrl, onProfile })
    this.torrentsDir = path.join(path.dirname(statePath), 'torrents')
    this.token = null
    this.destroyed = false
    this.items = new Map() // infohash -> { torrent (null se pausado), meta }

    this.client = new WebTorrent({ maxConns: MAX_CONNS })
    this.client.on('error', err => console.error('[webtorrent]', err.message))
    // Servidor HTTP local que o <video> consome; aceita Range, então dá para pular no filme
    this.server = this.client.createServer({ hostname: '127.0.0.1' })
    this.listening = new Promise(resolve => this.server.listen(0, '127.0.0.1', resolve))

    this.lastTick = Date.now()
    this.tickTimer = setInterval(() => this.tick(), TICK_MS)
    this.reportTimer = setInterval(() => this.report(), REPORT_INTERVAL_MS)
    this.restore()
  }

  setToken (token) {
    this.token = token || null
    if (this.token) this.report()
  }

  // ---------- Estado persistido (para voltar a fazer seed ao reabrir o app) ----------

  restore () {
    let saved = []
    try { saved = JSON.parse(fs.readFileSync(this.statePath, 'utf8')).torrents || [] } catch {}
    for (const meta of saved) {
      if (!meta.infoHash || (!meta.magnet && !fs.existsSync(meta.torrentPath || ''))) continue
      if (meta.paused) this.items.set(meta.infoHash, { torrent: null, meta: this.newMeta(meta) })
      else this.track(meta)
    }
  }

  save () {
    const torrents = [...this.items.values()].filter(({ meta }) => !meta.prefetch).map(({ meta }) => meta)
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true })
    fs.writeFileSync(this.statePath, JSON.stringify({ torrents }, null, 2))
  }

  // ---------- Torrents ----------

  newMeta (fields) {
    return {
      infoHash: null,
      magnet: null,
      torrentPath: null, // cópia local do .torrent (quando veio de arquivo)
      path: null, // pasta dos dados; null = pasta padrão de downloads
      title: null,
      mode: 'download', // 'download' = tudo; 'stream' = só o vídeo e as legendas
      paused: false,
      prefetch: false, // pré-carregado ao abrir a página (some se não for usado)
      addedAt: Date.now(),
      completedAt: null,
      seedSeconds: 0,
      totalUp: 0,
      totalDown: 0,
      unreportedUp: 0,
      unreportedDown: 0,
      unreportedSeedSeconds: 0,
      last: null, // { name, length, progress } guardado ao pausar
      ...fields
    }
  }

  track (fields) {
    const meta = this.newMeta(fields)
    const source = meta.torrentPath ? fs.readFileSync(meta.torrentPath) : meta.magnet
    // Começa sem nenhuma peça selecionada; a seleção depende do modo (ver applySelection)
    const torrent = this.client.add(source, { path: meta.path || this.downloadPath, deselect: true })
    const item = this.attach(torrent, meta)
    torrent.once('ready', () => this.applySelection(item))
    return item
  }

  attach (torrent, meta) {
    // Contamos só bytes trocados com peers (verificação de arquivos do disco não conta)
    torrent.on('download', bytes => { meta.totalDown += bytes; meta.unreportedDown += bytes })
    torrent.on('upload', bytes => { meta.totalUp += bytes; meta.unreportedUp += bytes })
    torrent.on('done', () => this.markComplete(meta))
    // No modo assistir só o vídeo é baixado, e o torrent inteiro nunca fica "done": vale o arquivo
    torrent.once('ready', () => {
      const video = pickVideo(torrent)
      if (!video) return
      if (video.done) this.markComplete(meta, 'stream')
      else video.once('done', () => this.markComplete(meta, 'stream'))
    })
    torrent.on('error', err => console.error(`[torrent ${meta.infoHash}]`, err.message))
    const item = { torrent, meta }
    this.items.set(meta.infoHash, item)
    return item
  }

  markComplete (meta, via = 'download') {
    if (meta.prefetch || meta.completedAt) return
    if (via === 'stream' && meta.mode !== 'stream') return
    meta.completedAt = Date.now()
    this.save()
  }

  /** Seleciona as peças conforme o modo: tudo, só vídeo+legendas, ou nada (pré-carga). */
  applySelection ({ torrent, meta }) {
    if (!torrent?.ready || meta.prefetch) return
    if (meta.mode === 'stream') {
      const video = pickVideo(torrent)
      if (video) {
        video.select()
        torrent.files.filter(f => SUBTITLE_EXT.test(f.name)).forEach(f => f.select())
        return
      }
    }
    torrent.select(0, torrent.pieces.length - 1, false)
  }

  saveTorrentFile (infoHash, buf) {
    fs.mkdirSync(this.torrentsDir, { recursive: true })
    const file = path.join(this.torrentsDir, `${infoHash}.torrent`)
    fs.writeFileSync(file, buf)
    return file
  }

  /**
   * Adiciona um torrent. `source` é { magnet } ou { torrentFile } (bytes do .torrent).
   * mode: 'download' (tudo), 'stream' (só vídeo+legendas) ou 'prefetch' (só metadados e peers).
   * `dir` aponta para uma pasta que já tem os arquivos (para semear o que você já baixou).
   */
  async add (source, title, { dir, mode = 'download' } = {}) {
    await this.listening
    let infoHash
    let fields
    if (source?.infoHash) {
      // Torrent que já está na lista do usuário (ex.: adicionado por magnet sem postar na comunidade)
      infoHash = String(source.infoHash).toLowerCase()
      if (!this.items.has(infoHash)) throw new Error('Esse torrent não está na sua lista.')
    } else if (source?.torrentFile) {
      const buf = Buffer.from(source.torrentFile)
      const parsed = await parseTorrent(buf).catch(() => null)
      if (!parsed?.infoHash) throw new Error('Arquivo .torrent inválido.')
      infoHash = parsed.infoHash
      if (!this.items.has(infoHash)) fields = { torrentPath: this.saveTorrentFile(infoHash, buf) }
    } else {
      infoHash = infohashFromMagnet(source?.magnet)
      if (!infoHash) throw new Error('Magnet link inválido.')
      fields = { magnet: source.magnet }
    }

    let item = this.items.get(infoHash)
    if (!item) {
      item = this.track({
        ...fields,
        infoHash,
        title: title || null,
        path: dir || null,
        mode: mode === 'download' ? 'download' : 'stream',
        prefetch: mode === 'prefetch'
      })
      if (mode === 'prefetch') item.meta.prefetchTimer = setTimeout(() => this.dropPrefetch(infoHash), PREFETCH_TTL_MS)
      else this.save()
    } else {
      if (item.meta.paused) item = this.resume(infoHash)
      if (title && !item.meta.title) item.meta.title = title
      if (mode !== 'prefetch' && item.meta.prefetch) {
        // Pré-carga promovida a download/stream: agora é de verdade
        clearTimeout(item.meta.prefetchTimer)
        delete item.meta.prefetchTimer
        item.meta.prefetch = false
        item.meta.mode = mode === 'download' ? 'download' : 'stream'
        this.save()
      } else if (mode === 'download' && item.meta.mode === 'stream') {
        item.meta.mode = 'download'
        this.save()
      }
      this.applySelection(item)
    }

    const { torrent } = item
    if (!torrent.ready) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(
          'Ninguém está compartilhando esse torrent agora. Ele continua na sua lista de downloads e começa assim que aparecer alguém.'
        )), METADATA_TIMEOUT_MS)
        torrent.once('ready', () => { clearTimeout(timer); resolve() })
        torrent.once('error', err => { clearTimeout(timer); reject(err) })
      })
    }
    return item
  }

  /** Limites de banda em KB/s (0 = sem limite) e pasta padrão para novos downloads. */
  applySettings ({ maxDownloadKBps = 0, maxUploadKBps = 0, downloadPath, lowMemoryMode = 'auto' } = {}) {
    this.client.throttleDownload(maxDownloadKBps > 0 ? maxDownloadKBps * 1024 : -1)
    this.client.throttleUpload(maxUploadKBps > 0 ? maxUploadKBps * 1024 : -1)
    if (downloadPath) this.downloadPath = downloadPath
    this.lowMemoryMode = lowMemoryMode
  }

  /** Pouca RAM livre (ou modo forçado): evita trabalho opcional como o pré-carregamento. */
  lowMemory () {
    if (this.lowMemoryMode === 'on') return true
    if (this.lowMemoryMode === 'off') return false
    return os.freemem() < 700 * 1024 * 1024
  }

  /** Conecta aos peers e baixa os metadados antes do usuário clicar em Assistir. */
  prefetch (source, title) {
    if (this.lowMemory()) return
    this.add(source, title, { mode: 'prefetch' }).catch(() => {})
  }

  dropPrefetch (infoHash) {
    const item = this.items.get(infoHash)
    if (!item?.meta.prefetch) return
    this.items.delete(infoHash)
    if (item.torrent) this.client.remove(item.torrent, { destroyStore: false }, () => {})
  }

  /** Cria um torrent a partir de um arquivo ou pasta do PC e já começa a semear. */
  async createTorrent (inputPath, { announce = [], title } = {}) {
    await this.listening
    if (!fs.existsSync(inputPath)) throw new Error('Arquivo ou pasta não encontrado.')
    const torrent = await new Promise((resolve, reject) => {
      const t = this.client.seed(inputPath, { announce, createdBy: 'TheAnonyBay' }, resolve)
      t.once('error', err => reject(new Error(/duplicate/i.test(err.message) ? 'Você já está compartilhando esse conteúdo.' : err.message)))
    })
    const meta = this.newMeta({
      infoHash: torrent.infoHash,
      torrentPath: this.saveTorrentFile(torrent.infoHash, torrent.torrentFile),
      path: torrent.path,
      title: title || torrent.name,
      completedAt: Date.now()
    })
    this.attach(torrent, meta)
    this.save()
    return { infoHash: torrent.infoHash, name: torrent.name, length: torrent.length, torrentFile: new Uint8Array(torrent.torrentFile) }
  }

  async stream (source, title) {
    const { torrent, meta } = await this.add(source, title, { mode: 'stream' })
    const file = pickVideo(torrent)
    if (!file) throw new Error('Esse torrent não tem nenhum arquivo de vídeo.')
    return {
      infoHash: meta.infoHash,
      fileName: file.name,
      url: this.streamUrl(file),
      browserPlayable: BROWSER_PLAYABLE_EXT.test(file.name),
      subtitles: torrent.files
        .filter(f => SUBTITLE_EXT.test(f.name))
        .map(f => ({ label: subtitleLabel(f.name), url: this.streamUrl(f) }))
    }
  }

  streamUrl (file) {
    return `http://127.0.0.1:${this.server.address().port}${file.streamURL}`
  }

  // ---------- Pausar / retomar ----------

  /** Pausa de verdade: desliga o torrent (fecha as conexões) mantendo os arquivos. */
  async pause (infoHash) {
    const item = this.items.get(infoHash)
    if (!item || item.meta.paused) return
    const { torrent, meta } = item
    // Logo depois de retomar, o progresso ainda pode estar zerado (conferindo o disco): guarda o último conhecido
    const progress = meta.completedAt && meta.mode !== 'stream' ? 1 : Math.max(torrent.progress || 0, meta.last?.progress || 0)
    meta.last = { name: torrent.name || meta.last?.name || null, length: torrent.length || meta.last?.length || 0, progress }
    meta.paused = true
    await this.report()
    item.torrent = null
    await new Promise(resolve => this.client.remove(torrent, { destroyStore: false }, () => resolve()))
    this.save()
  }

  /** Retoma: adiciona de novo; as peças que já estão no disco são verificadas e reaproveitadas. */
  resume (infoHash) {
    const item = this.items.get(infoHash)
    if (!item?.meta.paused) return item
    const fresh = this.track({ ...item.meta, paused: false })
    this.save()
    return fresh
  }

  /** Abre o vídeo no VLC (ou mpv) instalado. Retorna false se nenhum player foi encontrado. */
  openExternalPlayer (infoHash) {
    const item = this.items.get(infoHash)
    const file = item?.torrent?.ready && pickVideo(item.torrent)
    if (!file) throw new Error('Vídeo ainda não disponível.')
    const candidates = process.platform === 'win32'
      ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
          .filter(Boolean).map(dir => path.join(dir, 'VideoLAN', 'VLC', 'vlc.exe'))
      : process.platform === 'darwin'
        ? ['/Applications/VLC.app/Contents/MacOS/VLC', '/Applications/mpv.app/Contents/MacOS/mpv']
        : ['/usr/bin/vlc', '/usr/bin/mpv', '/snap/bin/vlc']
    const player = candidates.find(p => fs.existsSync(p))
    if (!player) return false
    spawn(player, [this.streamUrl(file)], { detached: true, stdio: 'ignore' }).unref()
    return true
  }

  folderOf (infoHash) {
    const item = this.items.get(infoHash)
    const name = item?.torrent?.name || item?.meta.last?.name
    return name ? path.join(item.meta.path || this.downloadPath, name) : this.downloadPath
  }

  removalCheck ({ torrent, meta }) {
    if (!meta.completedAt) return { ok: true } // cancelar download incompleto: sempre pode
    // Os arquivos sumiram do disco: não há mais nada para compartilhar
    if (torrent?.ready && (torrent.progress || 0) < 0.01) return { ok: true }
    const ratio = meta.totalDown > 0 ? meta.totalUp / meta.totalDown : Infinity
    if (ratio >= SEED_RULES.minRatio || meta.seedSeconds >= SEED_RULES.minSeedSeconds) return { ok: true }
    const minutesLeft = Math.ceil((SEED_RULES.minSeedSeconds - meta.seedSeconds) / 60)
    return {
      ok: false,
      reason: `Compartilhe por mais ${minutesLeft} min ou até chegar a ratio ${SEED_RULES.minRatio.toFixed(1)} (agora: ${ratio.toFixed(2)}).`
    }
  }

  async remove (infoHash, deleteFiles = false) {
    const item = this.items.get(infoHash)
    if (!item) return
    const check = this.removalCheck(item)
    if (!check.ok) throw new Error(check.reason)
    await this.report() // não perde o que foi enviado desde o último relatório
    // Nunca apaga arquivos de uma pasta escolhida pelo usuário (torrent criado ou semeado do PC)
    const destroyStore = deleteFiles && !item.meta.path
    if (item.torrent) {
      await new Promise(resolve => this.client.remove(item.torrent, { destroyStore }, () => resolve()))
    } else if (destroyStore && item.meta.last?.name) {
      fs.rmSync(path.join(this.downloadPath, item.meta.last.name), { recursive: true, force: true })
    }
    if (item.meta.torrentPath) fs.rmSync(item.meta.torrentPath, { force: true })
    this.items.delete(infoHash)
    this.save()
  }

  list () {
    return [...this.items.values()].filter(({ meta }) => !meta.prefetch).map(({ torrent: t, meta }) => {
      const check = this.removalCheck({ torrent: t, meta })
      const done = !!meta.completedAt
      return {
        infoHash: meta.infoHash,
        title: meta.title || t?.name || meta.last?.name || 'Buscando informações…',
        name: t?.name || meta.last?.name || null,
        mode: meta.mode,
        paused: meta.paused,
        ready: !!t?.ready,
        done,
        progress: t ? (meta.mode === 'stream' && done ? 1 : t.progress || 0) : (meta.last?.progress || 0),
        length: t?.length || meta.last?.length || 0,
        downloadSpeed: t?.downloadSpeed || 0,
        uploadSpeed: t?.uploadSpeed || 0,
        numPeers: t?.numPeers || 0,
        timeRemaining: t && Number.isFinite(t.timeRemaining) ? t.timeRemaining : null,
        totalUp: meta.totalUp,
        totalDown: meta.totalDown,
        ratio: meta.totalDown > 0 ? meta.totalUp / meta.totalDown : null,
        seedSeconds: Math.floor(meta.seedSeconds),
        ownFolder: !!meta.path,
        hasVideo: !!t?.files?.some(f => VIDEO_EXT.test(f.name)),
        canRemove: check.ok,
        removeReason: check.reason || null
      }
    })
  }

  // ---------- Contabilidade de seed ----------

  tick () {
    const now = Date.now()
    const elapsed = (now - this.lastTick) / 1000
    this.lastTick = now
    for (const { torrent, meta } of this.items.values()) {
      if (torrent && meta.completedAt) {
        meta.seedSeconds += elapsed
        meta.unreportedSeedSeconds += elapsed
      }
    }
  }

  async report () {
    if (!this.token || this.reporting || this.destroyed) return
    this.reporting = true
    const sent = [...this.items.values()].filter(({ meta }) => !meta.prefetch || meta.unreportedDown > 0).map(({ torrent, meta }) => ({
      meta,
      body: {
        infohash: meta.infoHash,
        uploaded: Math.floor(meta.unreportedUp),
        downloaded: Math.floor(meta.unreportedDown),
        seedSeconds: Math.floor(meta.unreportedSeedSeconds),
        seeding: !!(torrent && meta.completedAt),
        length: torrent?.length || meta.last?.length || 0
      }
    }))
    try {
      if (sent.length) {
        const res = await fetch(`${this.apiUrl}/stats`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}` },
          body: JSON.stringify({ reports: sent.map(s => s.body) })
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        // Subtrai só o que foi enviado: bytes que chegaram durante o fetch ficam para o próximo
        for (const { meta, body } of sent) {
          meta.unreportedUp -= body.uploaded
          meta.unreportedDown -= body.downloaded
          meta.unreportedSeedSeconds -= body.seedSeconds
        }
        this.onProfile?.(await res.json())
      }
      this.save()
    } catch (err) {
      console.warn('[stats] não foi possível enviar estatísticas:', err.message)
    } finally {
      this.reporting = false
    }
  }

  async destroy () {
    if (this.destroyed) return
    clearInterval(this.tickTimer)
    clearInterval(this.reportTimer)
    this.tick()
    await this.report()
    this.destroyed = true
    this.save()
    await new Promise(resolve => this.client.destroy(() => resolve()))
  }
}
