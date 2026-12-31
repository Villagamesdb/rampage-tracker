// node server.js          serve the page and scan continuously
// node server.js --once   scan once, save and exit (for cron, Task Scheduler, ...)
// node server.js --view   serve the page without scanning
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { openDb } from "./lib/db.js";
import { OpenDota } from "./lib/opendota.js";
import { Tracker } from "./lib/tracker.js";
import { constants, snapshot } from "./lib/snapshot.js";

const here = (p) => new URL(p, import.meta.url);
if (existsSync(here(".env"))) process.loadEnvFile(here(".env"));
const env = process.env;
const num = (k, d) => (env[k] !== undefined && env[k] !== "" && Number.isFinite(Number(env[k])) ? Number(env[k]) : d);

const db = openDb(env.DB_PATH || here("data/rampages.db").pathname);
const api = new OpenDota(db, { apiKey: env.OPENDOTA_API_KEY, dailyBudget: num("DAILY_BUDGET", 2800) });
const tracker = new Tracker(db, api, constants.clusters, {
  backfillDays: num("BACKFILL_DAYS", 30), parseMinKills: num("PARSE_MIN_KILLS", 10), parseBudget: num("PARSE_BUDGET", 1000),
});

if (process.argv.includes("--once")) {
  const count = () => db.prepare("SELECT COUNT(*) n FROM rampages").get().n;
  const before = count();
  const r = await tracker.scanOnce(num("SCAN_CALLS", 600));
  console.log(`${r.ok ? "Scan finished" : "Scan stopped after repeated errors"}: ${count() - before} new, ${count()} total, ${r.calls} calls used`);
  db.close();
  process.exit(r.ok ? 0 : 1);
}
const viewOnly = process.argv.includes("--view");

const status = () => ({
  viewOnly, activity: tracker.activity, error: tracker.error,
  calls: api.usage().calls, budget: api.dailyBudget, live: tracker.live,
});

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    const file = { "/": ["index.html", "text/html"], "/filter.js": ["filter.js", "text/javascript"] }[url.pathname];
    if (file) {
      res.writeHead(200, { "content-type": `${file[1]}; charset=utf-8` });
      res.end(readFileSync(here(`public/${file[0]}`)));
    } else if (url.pathname === "/data.json") {
      const body = JSON.stringify(snapshot(db, status()));
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(body);
    } else {
      res.writeHead(404);
      res.end("Not found");
    }
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

const port = num("PORT", 3000), host = env.HOST || "127.0.0.1";
server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${port} is in use. Stop the other program or set PORT to another number.` : e.message);
  process.exit(1);
});
server.listen(port, host, () => {
  console.log(`Rampage tracker: http://${host}:${port}`);
  if (!viewOnly) tracker.run();
});
