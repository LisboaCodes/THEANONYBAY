// Popula o banco com um admin e alguns filmes abertos (Blender Foundation, Creative Commons)
// para testar download, streaming e o tracker. Uso: npm run seed
import { randomBytes } from 'node:crypto'
import { db } from './db.js'
import { hashPassword, newPasskey } from './util.js'
import { prepareTorrent } from './catalog.js'
import { tmdbEnabled, searchTmdb } from './tmdb.js'
import { linkKey, serverIdentity, store } from './p2p.js'
import { signEvent } from '../../shared/p2p/events.js'

const TRACKERS = [
  'udp://explodie.org:6969',
  'udp://tracker.opentrackr.org:1337',
  'udp://tracker.empire-js.us:1337',
  'wss://tracker.btorrent.xyz',
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.webtorrent.dev'
]

const MOVIES = [
  {
    infohash: '08ada5a7a6183aae1e09d831df6748d566095a10', name: 'Sintel', year: 2010, slug: 'sintel', category: 'animacao',
    description: 'Curta de fantasia da Blender Foundation. Licença Creative Commons BY 3.0.'
  },
  {
    infohash: 'dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c', name: 'Big Buck Bunny', year: 2008, slug: 'big-buck-bunny', category: 'animacao',
    description: 'Comédia animada da Blender Foundation. Licença Creative Commons BY 3.0.'
  },
  {
    infohash: '209c8226b299b308beaf2b9cd3fb49212dbd13ec', name: 'Tears of Steel', year: 2012, slug: 'tears-of-steel', category: 'filmes',
    description: 'Ficção científica live-action com efeitos feitos no Blender. Creative Commons BY 3.0.'
  },
  {
    infohash: 'c9e15763f722f23e98a29decdfae341b98d53056', name: 'Cosmos Laundromat', year: 2015, slug: 'cosmos-laundromat', category: 'animacao',
    description: 'Piloto animado da Blender Foundation. Creative Commons BY 4.0.'
  }
]

const magnetOf = (m) =>
  `magnet:?xt=urn:btih:${m.infohash}&dn=${encodeURIComponent(m.name)}` +
  TRACKERS.map(tr => `&tr=${encodeURIComponent(tr)}`).join('') +
  `&ws=${encodeURIComponent('https://webtorrent.io/torrents/')}`

let admin = db.prepare("SELECT * FROM users WHERE username = 'admin'").get()
if (!admin) {
  const password = process.env.ADMIN_PASSWORD || randomBytes(9).toString('base64url')
  const { lastInsertRowid } = db.prepare("INSERT INTO users (username, password_hash, passkey, role, bio) VALUES ('admin', ?, ?, 'admin', 'Conta da equipe.')")
    .run(await hashPassword(password), newPasskey())
  admin = { id: lastInsertRowid }
  console.log(`Conta admin criada -> usuário: admin | senha: ${password}`)
} else {
  console.log('Conta admin já existe.')
}
// A chave do servidor assina pela conta admin
linkKey(admin.id, serverIdentity.publicKey)

for (const m of MOVIES) {
  if (db.prepare('SELECT 1 FROM torrents WHERE infohash = ?').get(m.infohash)) continue

  let torrentFile = null
  try {
    const res = await fetch(`https://webtorrent.io/torrents/${m.slug}.torrent`, { signal: AbortSignal.timeout(15000) })
    if (res.ok) torrentFile = Buffer.from(await res.arrayBuffer())
  } catch {}

  let tmdb = null
  if (tmdbEnabled()) {
    const [hit] = await searchTmdb(m.name, 'movie', m.year).catch(() => [])
    if (hit) tmdb = { type: 'movie', id: hit.id }
  }

  const content = await prepareTorrent({
    torrentFile,
    magnet: torrentFile ? null : magnetOf(m),
    title: `${m.name} (${m.year})`,
    description: m.description,
    category: m.category,
    tmdb
  })
  // Passa pelo JSON como passaria pela rede (remove campos undefined antes de assinar)
  store.add(signEvent(serverIdentity, 'post', JSON.parse(JSON.stringify(content))))
  console.log(`+ ${m.name} ${torrentFile ? '(.torrent)' : '(magnet)'}${tmdb ? ' + TMDB' : ''}`)
}
if (!tmdbEnabled()) console.log('Dica: defina TMDB_API_KEY para puxar capas e sinopses automaticamente.')
