// Serves the results page. Scanning is separate: npm run scan
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { openDb } from "./lib/db.js";
import { snapshot } from "./lib/snapshot.js";
import { here, env, num } from "./lib/config.js";

const db = openDb(env.DB_PATH || here("data/rampages.db").pathname);
const files = { "/": ["index.html", "text/html"], "/filter.js": ["filter.js", "text/javascript"] };

const server = createServer((req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  try {
    let body, type;
    if (Object.hasOwn(files, pathname)) {
      type = files[pathname][1];
      body = readFileSync(here(`public/${files[pathname][0]}`));
    } else if (pathname === "/data.json") {
      type = "application/json";
      body = JSON.stringify(snapshot(db));
    }
    res.writeHead(body ? 200 : 404, { "content-type": `${type ?? "text/plain"}; charset=utf-8`, "cache-control": "no-store" });
    res.end(body ?? "Not found");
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
server.listen(port, host, () => console.log(`Rampage tracker: http://${host}:${port}`));
