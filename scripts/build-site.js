// Writes the page and its data to site/, ready for GitHub Pages or any static host.
import { cpSync, rmSync, writeFileSync } from "node:fs";
import { openDb } from "../lib/db.js";
import { snapshot } from "../lib/snapshot.js";

const at = (p) => new URL(p, import.meta.url);
const db = openDb(process.env.DB_PATH || at("../data/rampages.db").pathname);
rmSync(at("../site"), { recursive: true, force: true });
cpSync(at("../public"), at("../site"), { recursive: true });
// On GitHub, the page links to the workflow that runs scans.
const data = { ...snapshot(db), repo: process.env.GITHUB_REPOSITORY ?? null };
writeFileSync(at("../site/data.json"), JSON.stringify(data));
console.log(`site/ built with ${data.rampages.length} rampages`);
db.close();
