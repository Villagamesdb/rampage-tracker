import { DatabaseSync } from "node:sqlite";

export function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS pros (
      account_id INTEGER PRIMARY KEY,
      name TEXT, team TEXT, avatar TEXT, country TEXT,
      last_match INTEGER DEFAULT 0,   -- newest known match, unix seconds
      last_scan INTEGER DEFAULT 0,
      next_scan INTEGER DEFAULT 0,
      league INTEGER DEFAULT 0,       -- played a league match in the last 60 days
      hot INTEGER DEFAULT 0           -- seen in a live game since the last scan
    );
    CREATE INDEX IF NOT EXISTS pros_next ON pros(next_scan);
    CREATE TABLE IF NOT EXISTS rampages (
      match_id INTEGER, player_slot INTEGER, account_id INTEGER,
      player TEXT, team TEXT, hero_id INTEGER,
      count INTEGER, kills INTEGER, deaths INTEGER, assists INTEGER,
      won INTEGER, start_time INTEGER, duration INTEGER,
      region INTEGER, game_mode INTEGER, lobby_type INTEGER,
      league TEXT, chains TEXT, replay_url TEXT,
      detailed INTEGER DEFAULT 0, detail_tries INTEGER DEFAULT 0,
      found_at INTEGER,
      PRIMARY KEY (match_id, player_slot)
    );
    CREATE INDEX IF NOT EXISTS rampages_time ON rampages(start_time);
    -- Matches with a promising scoreline whose replay OpenDota has not parsed yet.
    CREATE TABLE IF NOT EXISTS pending (
      match_id INTEGER PRIMARY KEY, start_time INTEGER, kills INTEGER,
      status TEXT DEFAULT 'new',      -- new, requested, done, failed
      checks INTEGER DEFAULT 0, next_check INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS runs (name TEXT PRIMARY KEY, at INTEGER); -- last success of each regular job
    CREATE TABLE IF NOT EXISTS usage (day TEXT PRIMARY KEY, calls INTEGER DEFAULT 0, parse INTEGER DEFAULT 0);
  `);
  return db;
}
