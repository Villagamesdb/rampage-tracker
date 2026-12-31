import { rampageCount, findChains, isBotLobby } from "./detect.js";
import { BudgetError } from "./opendota.js";

const HOUR = 3600, DAY = 86400;
const LIVE_EVERY = 5 * 60, LEAGUE_EVERY = HOUR;
// Calls per day the fixed jobs need: live (1 each) and league (10 each).
const FIXED_PER_DAY = DAY / LIVE_EVERY + (DAY / LEAGUE_EVERY) * 10;
const now = () => Math.floor(Date.now() / 1000);

export class Tracker {
  constructor(db, api, clusters, opts = {}) {
    Object.assign(this, { db, api, clusters });
    this.opts = { backfillDays: 30, parseMinKills: 10, parseBudget: 1000, ...opts };
    this.live = [];
    // Last successful run of each fixed job, kept in the database so separate runs share it.
    this.last = Object.fromEntries(db.prepare("SELECT name, at FROM runs").all().map((r) => [r.name, r.at]));
    this.retryAt = {};    // earliest retry after a failure
    this.activity = "starting";
    this.error = null;
  }

  // ---- storage ----

  saveRampage(r) {
    const known = this.db.prepare("SELECT 1 FROM rampages WHERE match_id = ? AND player_slot = ?").get(r.match_id, r.player_slot);
    this.db.prepare(`INSERT INTO rampages (match_id, player_slot, account_id, player, team, hero_id, count,
        kills, deaths, assists, won, start_time, duration, region, game_mode, lobby_type, league, found_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT DO UPDATE SET count = excluded.count,
        player = COALESCE(excluded.player, player), team = COALESCE(excluded.team, team),
        league = COALESCE(excluded.league, league), region = COALESCE(excluded.region, region)`)
      .run(r.match_id, r.player_slot, r.account_id ?? null, r.player || null, r.team || null, r.hero_id, r.count,
        r.kills, r.deaths, r.assists, r.won ? 1 : 0, r.start_time, r.duration,
        this.clusters[r.cluster] ?? null, r.game_mode, r.lobby_type, r.league || null, now());
    return !known;
  }

  static won = (slot, radiantWin) => (slot < 128) === Boolean(radiantWin);

  // ---- jobs ----

  async refreshPros() {
    const list = await this.api.proPlayers();
    const q = this.db.prepare(`INSERT INTO pros (account_id, name, team, avatar, country, last_match)
      VALUES (?,?,?,?,?,?) ON CONFLICT DO UPDATE SET name = excluded.name, team = excluded.team,
      avatar = excluded.avatar, country = excluded.country,
      -- Someone who started playing again shouldn't wait out a long idle interval.
      next_scan = CASE WHEN excluded.last_match > last_match THEN MIN(next_scan, unixepoch() + 43200) ELSE next_scan END,
      last_match = MAX(last_match, excluded.last_match)`);
    this.db.exec("BEGIN");
    try {
      for (const p of list) {
        if (!p.account_id) continue;
        const last = p.last_match_time ? Math.floor(new Date(p.last_match_time) / 1000) : 0;
        q.run(p.account_id, p.name || p.personaname || String(p.account_id), p.team_name || null,
          p.avatarmedium || null, p.country_code || p.loccountrycode || null, last || 0);
      }
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  async refreshLeaguePros() {
    const ids = await this.api.activeLeaguePros(now() - 60 * DAY);
    this.db.exec("UPDATE pros SET league = 0");
    const q = this.db.prepare("UPDATE pros SET league = 1 WHERE account_id = ?");
    for (const id of ids) q.run(id);
  }

  async refreshLive() {
    const games = (await this.api.live()) ?? [];
    const t = now();
    const isPro = this.db.prepare("SELECT account_id, name, team FROM pros WHERE account_id = ?");
    // Scan a pro about 20 minutes after they were last seen in a live game.
    const heat = this.db.prepare("UPDATE pros SET hot = 1, last_match = MAX(last_match, ?), next_scan = ? WHERE account_id = ?");
    this.live = [];
    for (const g of games) {
      // OpenDota keeps finished games in this list for hours.
      if (!g || g.deactivate_time || t - g.last_update_time > 15 * 60) continue;
      const pros = [];
      for (const p of g.players ?? []) {
        const pro = p.account_id && isPro.get(p.account_id);
        if (!pro) continue;
        heat.run(g.activate_time || t, t + 20 * 60, pro.account_id);
        pros.push({ ...pro, hero_id: p.hero_id });
      }
      if (pros.length) this.live.push({
        match_id: String(g.match_id ?? ""), game_time: g.game_time, mmr: g.average_mmr, spectators: g.spectators,
        radiant_score: g.radiant_score, dire_score: g.dire_score,
        teams: g.team_name_radiant && g.team_name_dire ? `${g.team_name_radiant} vs ${g.team_name_dire}` : null, pros,
      });
    }
    this.live.sort((a, b) => b.pros.length - a.pros.length || b.spectators - a.spectators);
  }

  async refreshLeague() {
    // Parses can land days late, so later runs still look back a week.
    const days = Math.min(this.opts.backfillDays, Math.ceil((now() - (this.last.league ?? 0)) / DAY) + 7);
    const rows = await this.api.leagueRampages(now() - days * DAY);
    for (const r of rows) this.saveRampage({
      ...r, player: r.name, team: r.team_name, count: rampageCount(r.multi_kills),
      won: Tracker.won(r.player_slot, r.radiant_win),
    });
  }

  async scanPro(pro) {
    const t = now();
    const gap = pro.last_scan ? Math.ceil((t - pro.last_scan) / DAY) + 7 : this.opts.backfillDays;
    const matches = await this.api.playerMatches(pro.account_id, Math.min(gap, this.opts.backfillDays));
    let last = pro.last_match;
    for (const m of matches) {
      last = Math.max(last, m.start_time ?? 0);
      if (isBotLobby(m.lobby_type)) continue;
      const count = rampageCount(m.multi_kills);
      if (count) this.saveRampage({ ...m, account_id: pro.account_id, player: pro.name, team: pro.team, count,
        won: Tracker.won(m.player_slot, m.radiant_win) });
      // Valve deletes replays after roughly a week, so older matches can't be parsed any more.
      else if (m.version == null && m.multi_kills == null && m.kills >= Math.max(5, this.opts.parseMinKills) && t - m.start_time < 6 * DAY)
        this.db.prepare("INSERT OR IGNORE INTO pending (match_id, start_time, kills) VALUES (?,?,?)").run(m.match_id, m.start_time, m.kills);
    }
    const idle = t - last;
    // Sized so a full rotation of ~6000 pros fits the free tier. A bigger budget scans more often.
    const base = pro.league ? DAY / 2 : idle < DAY ? DAY : idle < 7 * DAY ? 3 * DAY : idle < 30 * DAY ? 7 * DAY : 30 * DAY;
    const wait = Math.max(2 * HOUR, Math.round(base * Math.min(1, 2800 / this.api.dailyBudget)));
    this.db.prepare("UPDATE pros SET last_scan = ?, next_scan = ?, last_match = ?, hot = 0 WHERE account_id = ?")
      .run(t, t + wait, last, pro.account_id);
  }

  /** Reads a full match: records rampages by any tracked pro, plus their timing and victims. */
  async inspectMatch(id) {
    const m = await this.api.match(id);
    if (m.version == null) return false;
    const isPro = this.db.prepare("SELECT name, team FROM pros WHERE account_id = ?");
    const isKnown = this.db.prepare("SELECT 1 FROM rampages WHERE match_id = ? AND player_slot = ?");
    for (const p of m.players ?? []) {
      const count = rampageCount(p.multi_kills);
      if (!count) continue;
      const pro = p.account_id && isPro.get(p.account_id);
      if (!pro && !isKnown.get(m.match_id, p.player_slot)) continue;
      this.saveRampage({ ...m, ...p, match_id: m.match_id, start_time: m.start_time, duration: m.duration,
        player: pro?.name ?? p.name ?? p.personaname, team: pro?.team, count, cluster: m.cluster,
        game_mode: m.game_mode, lobby_type: m.lobby_type, league: m.league?.name,
        won: Tracker.won(p.player_slot, m.radiant_win) });
      this.db.prepare("UPDATE rampages SET chains = ?, replay_url = ?, detailed = 1 WHERE match_id = ? AND player_slot = ?")
        .run(JSON.stringify(findChains(p.kills_log)), m.replay_url ?? null, m.match_id, p.player_slot);
    }
    return true;
  }

  async checkPending(row) {
    const t = now();
    const set = this.db.prepare("UPDATE pending SET status = ?, checks = ?, next_check = ? WHERE match_id = ?");
    if (row.status === "new") {
      await this.api.requestParse(row.match_id);
      set.run("requested", 0, t + 10 * 60, row.match_id);
    } else if (await this.inspectMatch(row.match_id)) {
      set.run("done", row.checks + 1, 0, row.match_id);
    } else {
      const checks = row.checks + 1;
      set.run(checks >= 4 ? "failed" : "requested", checks, t + checks * 40 * 60, row.match_id);
    }
  }

  // ---- scheduling ----

  #mark(name) {
    this.last[name] = now();
    this.db.prepare("INSERT INTO runs VALUES (?, ?) ON CONFLICT DO UPDATE SET at = excluded.at").run(name, this.last[name]);
  }

  /** Picks the most valuable thing to do next. Returns null when there is nothing to do. */
  nextJob() {
    const t = now(), left = this.api.remaining();
    const due = (name, every, cost) => left >= cost && t - (this.last[name] ?? 0) >= every && t >= (this.retryAt[name] ?? 0);
    const fixed = (name, run) => ({ name, run: async () => { await run(); this.#mark(name); } });
    if (due("pros", DAY, 1)) return fixed("pros", () => this.refreshPros());
    if (due("leaguePros", DAY, 10)) return fixed("leaguePros", () => this.refreshLeaguePros());
    if (due("live", LIVE_EVERY, 1)) return fixed("live", () => this.refreshLive());
    if (due("league", LEAGUE_EVERY, 10)) return fixed("league", () => this.refreshLeague());

    // Everything below shares what is left after the fixed jobs have enough to run until UTC midnight.
    // A single scheduled scan has its own call limit instead.
    const spare = this.once ? left : left - Math.ceil(FIXED_PER_DAY * (1 - (t % DAY) / DAY));
    if (spare < 1) return null;

    // A failing match must not block the queue, so give up on details after three tries.
    const bare = this.db.prepare(`SELECT match_id, MIN(detail_tries) AS tries FROM rampages
      WHERE detailed = 0 AND detail_tries < 3 GROUP BY match_id ORDER BY tries, start_time DESC LIMIT 1`).get();
    if (bare) return { name: "detail", run: async () => {
      this.db.prepare("UPDATE rampages SET detail_tries = detail_tries + 1 WHERE match_id = ?").run(bare.match_id);
      await this.inspectMatch(bare.match_id);
    } };

    const hot = this.db.prepare("SELECT * FROM pros WHERE hot = 1 AND next_scan <= ? ORDER BY next_scan LIMIT 1").get(t);
    if (hot) return this.#scanJob(hot);

    const check = this.db.prepare("SELECT * FROM pending WHERE status = 'requested' AND next_check <= ? ORDER BY next_check LIMIT 1").get(t);
    if (check) return this.#pendingJob("check", check);

    // Parses cost 10 calls each: keep them under 30% of the day so scanning always moves on.
    const used = this.api.usage();
    if (spare >= 10 && used.parse + 10 <= Math.min(this.opts.parseBudget, used.calls * 0.3)) {
      const fresh = this.db.prepare(`SELECT * FROM pending WHERE status = 'new' AND next_check <= ? AND start_time > ?
        ORDER BY kills DESC, start_time DESC LIMIT 1`).get(t, t - 6 * DAY);
      if (fresh) return this.#pendingJob("parse", fresh);
    }

    const pro = this.db.prepare(`SELECT * FROM pros WHERE next_scan <= ?
      ORDER BY league DESC, last_match DESC, team IS NULL, account_id LIMIT 1`).get(t);
    return pro ? this.#scanJob(pro) : null;
  }

  #scanJob(pro) {
    return { name: "scan", label: `scanning ${pro.name}`, run: () => this.scanPro(pro),
      failed: () => this.db.prepare("UPDATE pros SET next_scan = ?, hot = 0 WHERE account_id = ?").run(now() + HOUR, pro.account_id) };
  }
  #pendingJob(name, row) {
    return { name, run: () => this.checkPending(row),
      failed: () => this.db.prepare(`UPDATE pending SET checks = checks + 1, next_check = ?,
        status = CASE WHEN checks >= 3 THEN 'failed' ELSE status END WHERE match_id = ?`).run(now() + HOUR, row.match_id) };
  }

  /** Runs one job. Returns true if it did something. */
  async step() {
    const labels = { pros: "updating the pro list", leaguePros: "finding active league pros", live: "checking live games", league: "checking league matches",
      detail: "reading rampage details", parse: "requesting a replay parse", check: "checking a parsed replay" };
    const job = this.nextJob();
    if (!job) { this.activity = this.api.remaining() ? "up to date" : "daily call budget used, resumes at 00:00 UTC"; return false; }
    this.activity = job.label ?? labels[job.name];
    try {
      await job.run();
      this.error = null;
      return true;
    } catch (e) {
      // Running out of calls says nothing about this item, so leave it queued.
      if (!(e instanceof BudgetError)) job.failed?.();
      this.retryAt[job.name] = now() + 60;
      this.error = e.cause?.code ? `Can't reach OpenDota (${e.cause.code})` : e.message;
      console.error(`[${job.name}] ${this.error}`);
      return false;
    }
  }

  /** One scheduled scan: works until it is caught up or has used maxCalls, then returns. */
  async scanOnce(maxCalls) {
    this.once = true;
    const start = this.api.usage().calls;
    let failures = 0;
    // A day change resets the counter, which only makes this one scan a little longer.
    while (this.api.usage().calls - start < maxCalls && failures < 5) {
      if (await this.step()) failures = 0;
      else if (this.error) { failures++; this.error = null; }
      else break;
    }
    if (failures < 5) this.#mark("scan");
    return { ok: failures < 5, calls: this.api.usage().calls - start };
  }

  async run() {
    this.running = true;
    while (this.running) if (!(await this.step())) await new Promise((r) => setTimeout(r, 5000));
  }
}
