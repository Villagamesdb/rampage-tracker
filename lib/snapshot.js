import { readFileSync } from "node:fs";

export const constants = JSON.parse(readFileSync(new URL("../data/constants.json", import.meta.url)));
const MAX_ROWS = 10_000; // keeps the page quick to load

/** Everything the page shows, as one JSON-ready object. */
export function snapshot(db, status) {
  const one = (sql) => db.prepare(sql).get().n;
  const rampages = db.prepare(`SELECT match_id, player_slot, account_id, player, team, hero_id, count, kills, deaths, assists,
    won, start_time, duration, region, game_mode, lobby_type, league, chains, replay_url
    FROM rampages ORDER BY start_time DESC, match_id DESC LIMIT ${MAX_ROWS}`).all()
    .map((r) => ({ ...r, chains: r.chains ? JSON.parse(r.chains) : [] }));
  return {
    status: {
      lastScan: one("SELECT MAX(at) n FROM runs"),
      pros: one("SELECT COUNT(*) n FROM pros"), scanned: one("SELECT COUNT(*) n FROM pros WHERE last_scan > 0"),
      waiting: one("SELECT COUNT(*) n FROM pending WHERE status IN ('new', 'requested')"),
      ...status,
    },
    heroes: constants.heroes, regions: constants.regions, rampages,
  };
}
