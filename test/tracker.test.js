import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb } from "../lib/db.js";
import { OpenDota } from "../lib/opendota.js";
import { Tracker } from "../lib/tracker.js";
import { rampageCount, findChains } from "../lib/detect.js";
import { snapshot } from "../lib/snapshot.js";
import { filterRampages, summarize } from "../public/filter.js";

const listRampages = (db, f) => filterRampages(snapshot(db).rampages, f);
const stats = (db, f) => summarize(snapshot(db).rampages, f);

const now = Math.floor(Date.now() / 1000);
const kill = (time, h = "axe") => ({ time, key: `npc_dota_hero_${h}` });

function setup(handlers, opts = {}, apiOpts = {}) {
  const db = openDb(":memory:"), calls = [];
  const fetchFn = async (url, { method }) => {
    calls.push(`${method} ${url.pathname.replace("/api", "")}`);
    const h = handlers[`${method} ${url.pathname.replace("/api", "")}`];
    const out = typeof h === "function" ? h(url) : h;
    if (out instanceof Response) return out;
    return out === undefined ? new Response("{}", { status: 404 }) : Response.json(out);
  };
  const api = new OpenDota(db, { fetchFn, spacingMs: 0, dailyBudget: 1e6, ...apiOpts });
  return { db, api, calls, t: new Tracker(db, api, { 132: 3, 151: 5 }, opts) };
}
const pro = { account_id: 7, name: "Carry", team_name: "Team", last_match_time: new Date().toISOString() };
const match = (o) => ({ match_id: 1, player_slot: 130, radiant_win: false, hero_id: 1, kills: 15, deaths: 1, assists: 2,
  start_time: now - 7200, duration: 2000, cluster: 132, version: 21, game_mode: 22, lobby_type: 7, multi_kills: {}, ...o });

test("detection", () => {
  assert.equal(rampageCount(null), 0);
  assert.equal(rampageCount({ 2: 3, 3: 1, 4: 1 }), 0);
  assert.equal(rampageCount({ 2: 3, 3: 2, 4: 2, 5: 2 }), 2);
  assert.equal(findChains([0, 18, 36, 54, 72].map((t) => kill(t))).length, 1);
  assert.equal(findChains([0, 18, 36, 54, 73].map((t) => kill(t))).length, 0);
  assert.equal(findChains(null).length, 0);
});

test("a pub rampage is found, given a region and enriched once", async () => {
  const { t, db, calls } = setup({
    "GET /proPlayers": [pro], "GET /live": [], "GET /explorer": { rows: [], err: null },
    "GET /players/7/matches": [match({ multi_kills: { 2: 1, 3: 1, 4: 1, 5: 1 } }), match({ match_id: 2 }),
      match({ match_id: 3, lobby_type: 4, multi_kills: { 5: 1 } })],
    "GET /matches/1": { ...match(), players: [
      { account_id: 7, player_slot: 130, hero_id: 1, kills: 15, deaths: 1, assists: 2, multi_kills: { 5: 1 }, kills_log: [1, 2, 3, 4, 5].map((x) => kill(x)) },
      { account_id: 99, player_slot: 1, multi_kills: { 5: 1 } }] },
  });
  while (await t.step());
  assert.equal(calls.filter((c) => c === "GET /explorer").length, 2);
  const rows = listRampages(db, {});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].region, 3);
  assert.equal(rows[0].won, 1);
  assert.equal(rows[0].chains[0].length, 5);
  assert.equal(calls.filter((c) => c === "GET /matches/1").length, 1);
  assert.equal(stats(db, { region: "5" }).total, 0);
  assert.equal(stats(db, { region: "5" }).regions.length, 1);
  assert.equal(listRampages(db, { q: "%" }).length, 0);
  assert.equal(listRampages(db, { q: "carr" }).length, 1);
});

test("an unparsed match gets a parse request and is then recorded", async () => {
  let parsed = false;
  const { t, db, calls } = setup({
    "GET /proPlayers": [pro], "GET /live": [], "GET /explorer": { rows: [], err: null },
    "GET /players/7/matches": [match({ version: null, multi_kills: null }), match({ match_id: 5, version: null, multi_kills: null, kills: 4 })],
    "POST /request/1": { job: { jobId: 1 } },
    "GET /matches/1": () => ({ ...match({ version: parsed ? 21 : null }), players: [{ account_id: 7, player_slot: 130, hero_id: 1, multi_kills: parsed ? { 5: 1 } : null, kills_log: [], kills: 15, deaths: 1, assists: 2 }] }),
  });
  db.prepare("INSERT INTO usage VALUES (?, 500, 0)").run(OpenDota.day());
  const drain = async () => { while (await t.step()); };
  await drain();
  assert.deepEqual(calls.filter((c) => c.startsWith("POST")), ["POST /request/1"]);
  db.exec("UPDATE pending SET next_check = 0"); await drain();
  assert.equal(listRampages(db, {}).length, 0);
  parsed = true;
  db.exec("UPDATE pending SET next_check = 0"); await drain();
  assert.equal(listRampages(db, {}).length, 1);
  assert.equal(db.prepare("SELECT status FROM pending").get().status, "done");
});

test("league rampages and live games", async () => {
  const { t, db } = setup({
    "GET /proPlayers": [pro],
    "GET /live": [
      { match_id: "9", last_update_time: now, activate_time: now - 600, deactivate_time: 0, spectators: 1, players: [{ account_id: 7, hero_id: 1 }] },
      { match_id: "8", last_update_time: now - 9999, players: [{ account_id: 7, hero_id: 1 }] }, null],
    "GET /explorer": { err: null, rows: [{ ...match({ multi_kills: { 5: 1 } }), account_id: 7, name: "Carry", team_name: "Team", league: "TI" }] },
  });
  await t.refreshPros(); await t.refreshLive(); await t.refreshLeague();
  assert.equal(t.live.length, 1);
  assert.equal(db.prepare("SELECT hot FROM pros").get().hot, 1);
  assert.equal(listRampages(db, { source: "league" }).length, 1);
  assert.equal(listRampages(db, { source: "pub" }).length, 0);
});

test("stops at the daily budget and on a daily 429", async () => {
  const a = setup({ "GET /proPlayers": [pro] }, {}, { dailyBudget: 1 });
  assert.equal(await a.t.step(), true);
  assert.equal(await a.t.step(), false);
  assert.equal(a.calls.length, 1);
  const c = setup({ "GET /proPlayers": () => Response.json([pro], { headers: { "x-rate-limit-remaining-day": "3" } }) });
  await c.t.step();
  assert.equal(c.api.remaining(), 3);
  const b = setup({ "GET /proPlayers": () => new Response('{"error":"daily api limit exceeded"}', { status: 429 }) });
  await b.t.step(); await b.t.step();
  assert.equal(b.calls.length, 1);
  assert.equal(b.api.remaining(), 0);
});

test("a failing player does not block the others", async () => {
  const { t, db, calls } = setup({
    "GET /proPlayers": [pro, { account_id: 8, name: "Mid" }], "GET /live": [], "GET /explorer": { rows: [], err: null },
    "GET /players/8/matches": [match({ multi_kills: { 5: 1 } })],
  });
  for (let i = 0; i < 12; i++) await t.step();
  assert.equal(calls.filter((c) => c === "GET /players/7/matches").length, 1);
  assert.equal(listRampages(db, {}).length, 1);
});

test("a scheduled scan stops at its call limit and the next one continues", async () => {
  const pros = [1, 2, 3, 4].map((account_id) => ({ ...pro, account_id }));
  const h = { "GET /proPlayers": pros, "GET /live": [], "GET /explorer": { rows: [], err: null } };
  for (const p of pros) h[`GET /players/${p.account_id}/matches`] = [];
  const { t, db, api, calls } = setup(h, {}, { dailyBudget: 100 });
  assert.deepEqual(await t.scanOnce(24), { ok: true, calls: 24 });
  const next = new Tracker(db, api, {}, {});
  assert.deepEqual(await next.scanOnce(24), { ok: true, calls: 2 });
  assert.equal(calls.filter((c) => c === "GET /proPlayers").length, 1);
  assert.equal(new Set(calls.filter((c) => c.includes("/players/"))).size, 4);
});

test("a scheduled scan gives up when OpenDota is unreachable", async () => {
  const { t } = setup({});
  t.db.prepare("INSERT INTO pros (account_id, name) VALUES (1,'a'),(2,'b'),(3,'c')").run();
  assert.equal((await t.scanOnce(100)).ok, false);
});
