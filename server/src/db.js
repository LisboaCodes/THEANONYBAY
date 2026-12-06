import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

export const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : fileURLToPath(new URL('../data/', import.meta.url))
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

// ---------- Replicação entre super nós ----------
// Contadores de upload/download por nó de origem (cada nó só soma o que recebeu; o total é a soma de todos).
db.exec(`
  CREATE TABLE IF NOT EXISTS stats_origin (
    username     TEXT NOT NULL COLLATE NOCASE,
    origin       TEXT NOT NULL,
    uploaded     INTEGER NOT NULL DEFAULT 0,
    downloaded   INTEGER NOT NULL DEFAULT 0,
    seed_seconds INTEGER NOT NULL DEFAULT 0,
    updated_at   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (username, origin)
  );
`)
for (const [table, column, ddl] of [
  ['users', 'updated_at', 'ALTER TABLE users ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0'],
  ['reports', 'uid', 'ALTER TABLE reports ADD COLUMN uid TEXT'],
  ['reports', 'updated_at', 'ALTER TABLE reports ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0']
]) {
  if (!columns(table).includes(column)) db.exec(ddl)
}
db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS reports_uid ON reports(uid);
  UPDATE reports SET uid = lower(hex(randomblob(12))) WHERE uid IS NULL;
  UPDATE users SET updated_at = CAST(strftime('%s', created_at) AS INTEGER) WHERE updated_at = 0;

  -- Qualquer mudança nos dados da conta marca o horário (a replicação usa "o mais recente vence")
  CREATE TRIGGER IF NOT EXISTS users_touch_insert AFTER INSERT ON users WHEN NEW.updated_at = 0
  BEGIN UPDATE users SET updated_at = CAST(strftime('%s', 'now') AS INTEGER) WHERE id = NEW.id; END;
  CREATE TRIGGER IF NOT EXISTS users_touch_update
  AFTER UPDATE OF username, password_hash, passkey, email, role, banned, bio ON users
  WHEN NEW.updated_at = OLD.updated_at
  BEGIN UPDATE users SET updated_at = CAST(strftime('%s', 'now') AS INTEGER) WHERE id = NEW.id; END;

  CREATE TRIGGER IF NOT EXISTS reports_touch_insert AFTER INSERT ON reports WHEN NEW.uid IS NULL OR NEW.updated_at = 0
  BEGIN UPDATE reports SET uid = COALESCE(NEW.uid, lower(hex(randomblob(12)))), updated_at = CAST(strftime('%s', 'now') AS INTEGER) WHERE id = NEW.id; END;
  CREATE TRIGGER IF NOT EXISTS reports_touch_update AFTER UPDATE OF resolved ON reports WHEN NEW.updated_at = OLD.updated_at
  BEGIN UPDATE reports SET updated_at = CAST(strftime('%s', 'now') AS INTEGER) WHERE id = NEW.id; END;
`)

// Denúncias com tipo e prioridade (conteúdo íntimo sem consentimento / menor de idade = prioritário)
for (const [table, column, ddl] of [
  ['reports', 'kind', "ALTER TABLE reports ADD COLUMN kind TEXT NOT NULL DEFAULT 'other'"],
  ['reports', 'priority', 'ALTER TABLE reports ADD COLUMN priority INTEGER NOT NULL DEFAULT 0']
]) {
  if (!columns(table).includes(column)) db.exec(ddl)
}

// Agente uploader: fontes cadastradas pelo admin e o histórico do que ele já viu (dados locais do nó)
db.exec(`
  CREATE TABLE IF NOT EXISTS agent_sources (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT NOT NULL,
    type         TEXT NOT NULL,                 -- rss | archive | link
    url          TEXT NOT NULL,
    category     TEXT NOT NULL DEFAULT 'auto',  -- auto = a IA decide
    require_ptbr INTEGER NOT NULL DEFAULT 1,
    enabled      INTEGER NOT NULL DEFAULT 1,
    last_run_at  INTEGER,
    last_result  TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS agent_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    source_id  INTEGER,
    item_key   TEXT NOT NULL,                   -- guid/link do item na fonte
    infohash   TEXT,
    title      TEXT,
    status     TEXT NOT NULL,                   -- posted | skipped | error | preview
    reason     TEXT,
    at         INTEGER NOT NULL DEFAULT (CAST(strftime('%s', 'now') AS INTEGER))
  );
  CREATE INDEX IF NOT EXISTS agent_log_key ON agent_log(source_id, item_key);
  CREATE INDEX IF NOT EXISTS agent_log_at ON agent_log(at);
`)

// Fonte do tipo "site": trecho que os links de detalhe precisam conter para o agente entrar neles
if (!columns('agent_sources').includes('follow')) db.exec('ALTER TABLE agent_sources ADD COLUMN follow TEXT')
