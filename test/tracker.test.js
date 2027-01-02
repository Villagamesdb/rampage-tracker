import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../lib/db.js";
import { OpenDota } from "../lib/opendota.js";
import { Tracker } from "../lib/tracker.js";
import { rampageCount, findChains } from "../lib/detect.js";
import { snapshot } from "../lib/snapshot.js";
import { filterRampages, summarize } from "../public/filter.js";

const now = Math.floor(Date.now() / 1000);
const kill = (time, h = "axe") => ({ time, key: `npc_dota_hero_${h}` });

function setup(handlers, opts = {}, apiOpts = {}) {
  const db = openDb(":memory:"), calls = [];
  const fetchFn = async (url, { method }) => {
    const key = `${method} ${url.pathname.replace("/api", "")}`;
    calls.push(key);
    const h = { "GET /explorer": { rows: [], err: null }, ...handlers }[key];
    const out = typeof h === "function" ? h(url) : h;
    if (out instanceof Response) return out;
    return out === undefined ? new Response("{}", { status: 404 }) : Response.json(out);
  };
  const api = new OpenDota({ fetchFn, spacingMs: 0, ...apiOpts });
  return { db, api, calls, t: new Tracker(db, api, { 132: 3, 151: 5 }, { retryMs: 0, parseWaitMs: 0, ...opts }) };
}
const pro = { account_id: 7, name: "Carry", team_name: "Team", last_match_time: new Date().toISOString() };
const match = (o) => ({ match_id: 1, player_slot: 130, radiant_win: false, hero_id: 1, kills: 15, deaths: 1, assists: 2,
  start_time: now - 7200, duration: 2000, cluster: 132, version: 21, game_mode: 22, lobby_type: 7, multi_kills: {}, ...o });
const player = (o) => ({ account_id: 7, player_slot: 130, hero_id: 1, kills: 15, deaths: 1, assists: 2, kills_log: [], ...o });
const rows = (db, f = {}) => filterRampages(snapshot(db).rampages, f);
const ramp = { multi_kills: { 2: 1, 3: 1, 4: 1, 5: 1 } };

test("detection", () => {
  assert.equal(rampageCount(null), 0);
  assert.equal(rampageCount({ 2: 3, 3: 1, 4: 1 }), 0);
  assert.equal(rampageCount({ 2: 3, 3: 2, 4: 2, 5: 2 }), 2);
  assert.equal(findChains([0, 18, 36, 54, 72].map((t) => kill(t))).length, 1);
  assert.equal(findChains([0, 18, 36, 54, 73].map((t) => kill(t))).length, 0);
  assert.equal(findChains(null).length, 0);
});

test("checks league pros only, unless asked for all", async () => {
  const h = { "GET /proPlayers": [pro, { ...pro, account_id: 8 }], "GET /players/7/matches": [], "GET /players/8/matches": [],
    "GET /explorer": (u) => ({ err: null, rows: u.searchParams.get("sql").includes("DISTINCT") ? [{ account_id: "7" }] : [] }) };
  const a = setup(h, { allPros: false });
  assert.equal((await a.t.scan()).active, 1);
  assert.ok(!a.calls.includes("GET /players/8/matches"));
  assert.equal((await setup(h).t.scan()).active, 2);
});

test("finds only rampages from the last 60 hours, outside bot games", async () => {
  const { t, db, calls } = setup({
    "GET /proPlayers": [pro, { account_id: 8, name: "Retired", last_match_time: "2020-01-01" }],
    "GET /players/7/matches": [match({ ...ramp, start_time: now - 59 * 3600 }), match({ ...ramp, match_id: 2, start_time: now - 60 * 3600 - 60 }),
      match({ ...ramp, match_id: 3, lobby_type: 4 }), match({ match_id: 4 })],
    "GET /matches/1": { ...match(), players: [
      player({ ...ramp, kills_log: [1, 2, 3, 4, 5].map((x) => kill(x)) }), { account_id: 99, player_slot: 1, ...ramp }] },
  });
  const sum = await t.scan();
  assert.deepEqual(sum, { active: 1, checked: 1, unread: 0, problem: null, found: 1 });
  const [r, ...rest] = rows(db);
  assert.equal(rest.length, 0);
  assert.deepEqual([r.match_id, r.region, r.won, r.chains[0].length], [1, 3, 1, 5]);
  assert.ok(!calls.includes("GET /players/8/matches"));
  assert.equal(snapshot(db).scan.found, 1);
  assert.equal(snapshot(db).scan.hours, 60);
});

test("filters and rankings", async () => {
  const { t, db } = setup({ "GET /proPlayers": [pro], "GET /players/7/matches": [match(ramp)] });
  await t.scan();
  const all = snapshot(db).rampages;
  assert.equal(summarize(all, { region: "5" }).total, 0);
  assert.equal(summarize(all, { region: "5" }).regions.length, 1);
  assert.equal(rows(db, { q: "carr" }).length, 1);
  assert.equal(rows(db, { q: "%" }).length, 0);
  assert.equal(summarize(all, { days: "1" }, now + 90000).total, 0);
  assert.equal(summarize(all, { days: "1" }, now).total, 1);
});

test("league rampages are found and labelled", async () => {
  const { t, db } = setup({
    "GET /proPlayers": [pro], "GET /players/7/matches": [],
    "GET /explorer": (u) => ({ err: null, rows: u.searchParams.get("sql").includes("DISTINCT") ? [{ account_id: "7" }]
      : [{ ...match(ramp), account_id: 7, name: "Carry", team_name: "Team", league: "TI" }] }),
  });
  await t.scan();
  assert.equal(rows(db, { source: "league" }).length, 1);
  assert.equal(rows(db, { source: "pub" }).length, 0);
});

test("requests unparsed replays and waits for them", async () => {
  let looks = 0;
  const bare = { version: null, multi_kills: null };
  const { t, db, calls } = setup({
    "GET /proPlayers": [pro],
    "GET /players/7/matches": [match(bare), match({ ...bare, match_id: 5, kills: 4 }), match({ ...bare, match_id: 6 })],
    "POST /request/1": {}, "POST /request/6": {},
    "GET /matches/1": () => (++looks < 2 ? match(bare) : { ...match(), players: [player(ramp)] }),
    "GET /matches/6": match(bare),
  }, { parseRounds: 3 });
  const sum = await t.scan();
  assert.deepEqual(calls.filter((c) => c.startsWith("POST")), ["POST /request/1", "POST /request/6"]);
  assert.equal(rows(db).length, 1);
  assert.deepEqual([sum.found, sum.unread, sum.problem], [1, 1, null]);
});

test("keeps results and says so when calls run out", async () => {
  const pros = [7, 8, 9].map((account_id) => ({ ...pro, account_id }));
  const h = { "GET /proPlayers": pros, "GET /players/7/matches": [match(ramp)], "GET /players/8/matches": [], "GET /players/9/matches": [] };
  const a = setup(h, {}, { maxCalls: 23 });
  const sum = await a.t.scan();
  assert.deepEqual([sum.checked, sum.active, sum.found], [2, 3, 1]);
  assert.match(sum.problem, /calls left/);
  const b = setup({ ...h, "GET /players/8/matches": () => new Response('{"error":"daily api limit exceeded"}', { status: 429 }) });
  assert.match((await b.t.scan()).problem, /daily limit/);
  assert.equal(rows(b.db).length, 1);
});

test("one failing player is skipped, a dead API ends the scan", async () => {
  const a = setup({ "GET /proPlayers": [pro, { ...pro, account_id: 8 }], "GET /players/8/matches": [match(ramp)] });
  const sum = await a.t.scan();
  assert.deepEqual([sum.checked, sum.active, sum.found], [1, 2, 1]);
  const b = setup({ "GET /explorer": undefined });
  assert.ok((await b.t.scan()).problem);
});

test("waits out one per-minute limit", async () => {
  let n = 0;
  const { t } = setup({ "GET /proPlayers": [pro], "GET /players/7/matches": () => (n++ ? [] : new Response("minute rate limit exceeded", { status: 429 })) });
  assert.equal((await t.scan()).checked, 1);
});
