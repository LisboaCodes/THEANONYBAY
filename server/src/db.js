import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

export const dataDir = fileURLToPath(new URL('../data/', import.meta.url))
export const torrentsDir = path.join(dataDir, 'torrents')
export const coversDir = path.join(dataDir, 'covers')
for (const dir of [dataDir, torrentsDir, coversDir]) mkdirSync(dir, { recursive: true })

export const db = new DatabaseSync(process.env.DB_PATH || path.join(dataDir, 'anonybay.db'))

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'user',      -- user | mod | admin
    passkey       TEXT NOT NULL UNIQUE,              -- identifica o usuário no announce do tracker
    email         TEXT,
    banned        INTEGER NOT NULL DEFAULT 0,        -- definido por evento "ban" assinado pelo admin
    bio           TEXT NOT NULL DEFAULT '',
    bio_updated   INTEGER NOT NULL DEFAULT 0,
    uploaded      INTEGER NOT NULL DEFAULT 0,        -- bytes enviados (seed)
    downloaded    INTEGER NOT NULL DEFAULT 0,        -- bytes baixados
    seed_seconds  INTEGER NOT NULL DEFAULT 0,        -- tempo total fazendo seed
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS torrents (
    infohash    TEXT PRIMARY KEY,
    magnet      TEXT NOT NULL,
    title       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    category    TEXT NOT NULL DEFAULT 'outros',
    size        INTEGER,
    has_file    INTEGER NOT NULL DEFAULT 0,          -- 1 = temos o .torrent em data/torrents/
    files_json  TEXT,                                -- [{ path, length }]
    trackers_json TEXT NOT NULL DEFAULT '[]',        -- trackers públicos originais (para scrape)
    uploader_id INTEGER REFERENCES users(id),
    hidden      INTEGER NOT NULL DEFAULT 0,          -- removido pela moderação
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),

    -- Metadados (TMDB ou enviados pelo uploader)
    tmdb_id      INTEGER,
    tmdb_type    TEXT,                               -- movie | tv
    year         INTEGER,
    overview     TEXT,
    genres       TEXT,
    runtime      INTEGER,                            -- minutos
    tmdb_rating  REAL,
    poster_url   TEXT,                               -- URL absoluta (TMDB) ou /covers/<arquivo>
    backdrop_url TEXT,

    -- Scrape dos trackers públicos
    scrape_seeders  INTEGER NOT NULL DEFAULT 0,
    scrape_leechers INTEGER NOT NULL DEFAULT 0,
    scraped_at      INTEGER
  );

  -- Todos os eventos assinados da rede P2P (fonte da verdade do conteúdo da comunidade)
  CREATE TABLE IF NOT EXISTS events (
    id         TEXT PRIMARY KEY,
    pubkey     TEXT NOT NULL,
    kind       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    json       TEXT NOT NULL
  );

  -- Chaves P2P vinculadas a contas (quem posta só pela rede ganha uma conta anon_xxxx)
  CREATE TABLE IF NOT EXISTS user_keys (
    pubkey  TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS votes (
    infohash   TEXT NOT NULL REFERENCES torrents(infohash),
    user_id    INTEGER NOT NULL REFERENCES users(id),
    value      INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (infohash, user_id)
  );

  CREATE TABLE IF NOT EXISTS comments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id   TEXT UNIQUE,
    infohash   TEXT NOT NULL REFERENCES torrents(infohash),
    user_id    INTEGER NOT NULL REFERENCES users(id),
    body       TEXT NOT NULL,
    video_time REAL,                                 -- segundo do vídeo, para comentários marcados no player
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS comments_infohash ON comments(infohash);

  CREATE TABLE IF NOT EXISTS ratings (
    infohash TEXT NOT NULL REFERENCES torrents(infohash),
    user_id  INTEGER NOT NULL REFERENCES users(id),
    score    INTEGER NOT NULL CHECK (score BETWEEN 1 AND 5),
    created_at INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (infohash, user_id)
  );

  CREATE TABLE IF NOT EXISTS reports (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    infohash   TEXT NOT NULL REFERENCES torrents(infohash),
    user_id    INTEGER NOT NULL REFERENCES users(id),
    reason     TEXT NOT NULL,
    resolved   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Estatísticas por usuário/torrent, enviadas periodicamente pelo app
  CREATE TABLE IF NOT EXISTS peer_stats (
    user_id      INTEGER NOT NULL REFERENCES users(id),
    infohash     TEXT NOT NULL,
    uploaded     INTEGER NOT NULL DEFAULT 0,
    downloaded   INTEGER NOT NULL DEFAULT 0,
    seed_seconds INTEGER NOT NULL DEFAULT 0,
    seeding      INTEGER NOT NULL DEFAULT 0,         -- 1 = completo e compartilhando
    last_seen    INTEGER NOT NULL DEFAULT 0,         -- unix epoch (s)
    PRIMARY KEY (user_id, infohash)
  );
`)

// Migrações simples para bancos criados por versões anteriores
const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name)
for (const [table, column, ddl] of [
  ['users', 'email', 'ALTER TABLE users ADD COLUMN email TEXT'],
  ['users', 'banned', 'ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0']
]) {
  if (!columns(table).includes(column)) db.exec(ddl)
}
