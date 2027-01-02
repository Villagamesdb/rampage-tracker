// Scans the last 60 hours (HOURS) once, saves the results and exits.
import { openDb } from "./lib/db.js";
import { OpenDota } from "./lib/opendota.js";
import { Tracker } from "./lib/tracker.js";
import { constants } from "./lib/snapshot.js";
import { here, env, num } from "./lib/config.js";

const db = openDb(env.DB_PATH || here("data/rampages.db").pathname);
const api = new OpenDota({ apiKey: env.OPENDOTA_API_KEY, maxCalls: num("MAX_CALLS", 2800) });
const tracker = new Tracker(db, api, constants.clusters, {
  hours: num("HOURS", 60), allPros: env.PROS !== "league", parseMinKills: num("PARSE_MIN_KILLS", 10), log: console.log });

const r = await tracker.scan();
db.close();
console.log(`${r.found} new rampages. Checked ${r.checked} of ${r.active} pros, ${r.unread} matches left unread, ${api.calls} calls used.`);
if (r.problem) {
  console.error(`Scan ended early: ${r.problem}`);
  process.exitCode = 1;
}
