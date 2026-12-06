const { contextBridge, ipcRenderer } = require('electron')

// Os handlers no processo principal devolvem { data } ou { error }
const call = async (channel, ...args) => {
  const res = await ipcRenderer.invoke(channel, ...args)
  if (res?.error) throw new Error(res.error)
  return res?.data
}

const subscribe = (channel) => (cb) => {
  const handler = (_e, payload) => cb(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

contextBridge.exposeInMainWorld('anony', {
  setToken: (token) => call('auth:token', token),
  // source: { magnet } ou { torrentFile: Uint8Array }; opts.dir = pasta que já tem os arquivos
  add: (source, title, opts) => call('torrent:add', source, title, opts),
  prefetch: (source, title) => call('torrent:prefetch', source, title),
  createTorrent: (inputPath, opts) => call('torrent:create', inputPath, opts),
  stream: (source, title) => call('torrent:stream', source, title),
  list: () => call('torrent:list'),
  pause: (infoHash) => call('torrent:pause', infoHash),
  resume: (infoHash) => call('torrent:resume', infoHash),
  remove: (infoHash, deleteFiles) => call('torrent:remove', infoHash, deleteFiles),
  openFolder: (infoHash) => call('torrent:openFolder', infoHash),
  openExternalPlayer: (infoHash) => call('player:external', infoHash),
  pick: (kind) => call('dialog:pick', kind),
  onProfile: subscribe('profile'),
  config: () => call('app:config'),
  settings: {
    get: () => call('settings:get'),
    set: (patch) => call('settings:set', patch)
  },
  setApiBase: (url) => call('app:apiBase', url),

  // Chave de admin (arquivo do pendrive, decifrado só na memória do app)
  admin: {
    status: () => call('admin:status'),
    unlock: (fileText, passphrase) => call('admin:unlock', fileText, passphrase),
    lock: () => call('admin:lock'),
    publish: (kind, content) => call('admin:publish', kind, content)
  },

  p2p: {
    status: () => call('p2p:status'),
    setAdminPubkey: (pubkey) => call('p2p:setAdminPubkey', pubkey),
    publish: (kind, content) => call('p2p:publish', kind, content),
    ingest: (events) => call('p2p:ingest', events),
    linkProof: (userId) => call('p2p:linkProof', userId),
    feed: (query) => call('p2p:feed', query),
    detail: (infohash) => call('p2p:detail', infohash),
    onStatus: subscribe('p2p:status')
  }
})
