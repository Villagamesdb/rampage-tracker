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
      league INTEGER DEFAULT 0        -- played a league match in the last 60 days
    );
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
    CREATE TABLE IF NOT EXISTS scans (
      started INTEGER PRIMARY KEY, finished INTEGER,
      active INTEGER, checked INTEGER,   -- pros to check, and how many were reached
      unread INTEGER,                    -- promising matches whose replay stayed unparsed
      found INTEGER, problem TEXT,
      hours INTEGER DEFAULT 24           -- length of the period covered
    );
  `);
  // Databases from before the period was adjustable.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('scans') WHERE name = 'hours'").get())
    db.exec("ALTER TABLE scans ADD COLUMN hours INTEGER DEFAULT 24");
  return db;
}
