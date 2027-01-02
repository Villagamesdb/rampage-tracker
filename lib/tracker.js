import { rampageCount, findChains, isBotLobby } from "./detect.js";
import { BudgetError } from "./opendota.js";

const DAY = 86400;
const PARSE_COST = 10;
const now = () => Math.floor(Date.now() / 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const won = (slot, radiantWin) => (slot < 128) === Boolean(radiantWin);

/** Too many failures in a row: OpenDota is down or refusing us. */
class GiveUp extends Error {}

export class Tracker {
  constructor(db, api, clusters, opts = {}) {
    Object.assign(this, { db, api, clusters });
    this.opts = { hours: 60, allPros: true, parseMinKills: 10, retryMs: 5000, parseWaitMs: 3 * 60_000, parseRounds: 6, log: () => {}, ...opts };
    this.failures = 0;
  }

  /** Scans the last opts.hours before now, once. Saves and returns a summary. */
  async scan() {
    this.until = now();
    this.since = this.until - this.opts.hours * 3600;
    const { log } = this.opts;
    const count = () => this.db.prepare("SELECT COUNT(*) n FROM rampages").get().n;
    const before = count();
    const sum = { active: 0, checked: 0, unread: 0, problem: null };
    const unparsed = new Map(); // match_id -> kills

    try {
      await this.attempt("pro list", () => this.refreshPros(), 3);
      await this.attempt("league pros", () => this.refreshLeaguePros(), 3);
      await this.attempt("league matches", () => this.scanLeague(), 3);

      const pros = this.db.prepare(`SELECT * FROM pros WHERE league = 1 OR (? AND last_match > ?)
        ORDER BY league DESC, last_match DESC`).all(this.opts.allPros ? 1 : 0, this.since);
      sum.active = pros.length;
      if (!pros.length) throw new GiveUp("The pro list could not be loaded");
      log(`${pros.length} pros to check`);
      for (const pro of pros) {
        if (await this.attempt(pro.name, () => this.scanPro(pro, unparsed))) sum.checked++;
        if (sum.checked % 100 === 0) log(`${sum.checked} of ${pros.length} checked, ${this.api.remaining()} calls left`);
      }
      await this.addDetails();
      sum.unread = unparsed.size;
      await this.parse(unparsed, sum);
    } catch (e) {
      if (!(e instanceof BudgetError || e instanceof GiveUp)) throw e;
      sum.problem = e.message;
      sum.unread = unparsed.size;
    }
    sum.found = count() - before;
    this.db.prepare("INSERT OR REPLACE INTO scans (started, finished, active, checked, unread, found, problem, hours) VALUES (?,?,?,?,?,?,?,?)")
      .run(this.until, now(), sum.active, sum.checked, sum.unread, sum.found, sum.problem, this.opts.hours);
    return sum;
  }

  /** Runs one piece of work. A failure is logged and skipped, unless everything is failing. */
  async attempt(name, run, tries = 1) {
    for (let i = 1; ; i++) {
      try {
        await run();
        this.failures = 0;
        return true;
      } catch (e) {
        if (e instanceof BudgetError) throw e;
        const reason = e.cause?.code ?? e.message;
        this.opts.log(`[${name}] ${reason}`);
        if (++this.failures >= 8) throw new GiveUp(`OpenDota kept failing (${reason})`);
        if (i >= tries) return false;
        await sleep(this.opts.retryMs);
      }
    }
  }

  inWindow(m) { return m.start_time > this.since && m.start_time <= this.until; }

  saveRampage(r) {
    this.db.prepare(`INSERT INTO rampages (match_id, player_slot, account_id, player, team, hero_id, count,
        kills, deaths, assists, won, start_time, duration, region, game_mode, lobby_type, league, found_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT DO UPDATE SET count = excluded.count,
        player = COALESCE(excluded.player, player), team = COALESCE(excluded.team, team),
        league = COALESCE(excluded.league, league), region = COALESCE(excluded.region, region)`)
      .run(r.match_id, r.player_slot, r.account_id ?? null, r.player || null, r.team || null, r.hero_id, r.count,
        r.kills, r.deaths, r.assists, won(r.player_slot, r.radiant_win) ? 1 : 0, r.start_time, r.duration,
        this.clusters[r.cluster] ?? null, r.game_mode, r.lobby_type, r.league || null, now());
  }

  async refreshPros() {
    const list = await this.api.proPlayers();
    const q = this.db.prepare(`INSERT INTO pros (account_id, name, team, avatar, country, last_match)
      VALUES (?,?,?,?,?,?) ON CONFLICT DO UPDATE SET name = excluded.name, team = excluded.team,
      avatar = excluded.avatar, country = excluded.country, last_match = MAX(last_match, excluded.last_match)`);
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
    const ids = await this.api.activeLeaguePros(this.until - 60 * DAY);
    this.db.exec("UPDATE pros SET league = 0");
    const q = this.db.prepare("UPDATE pros SET league = 1 WHERE account_id = ?");
    for (const id of ids) q.run(id);
  }

  async scanLeague() {
    for (const r of await this.api.leagueRampages(this.since))
      if (this.inWindow(r)) this.saveRampage({ ...r, player: r.name, team: r.team_name, count: rampageCount(r.multi_kills) });
  }

  async scanPro(pro, unparsed) {
    // Ask for an extra day and trim here: a long scan must not let the window slide.
    const days = Math.ceil(this.opts.hours / 24) + 1;
    for (const m of await this.api.playerMatches(pro.account_id, days)) {
      if (!this.inWindow(m) || isBotLobby(m.lobby_type)) continue;
      const count = rampageCount(m.multi_kills);
      if (count) this.saveRampage({ ...m, account_id: pro.account_id, player: pro.name, team: pro.team, count });
      else if (m.version == null && m.multi_kills == null && m.kills >= Math.max(5, this.opts.parseMinKills))
        unparsed.set(m.match_id, Math.max(m.kills, unparsed.get(m.match_id) ?? 0));
    }
  }

  /** Reads a full match: records rampages by any pro, plus their timing and victims. */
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
        radiant_win: m.radiant_win, player: pro?.name ?? p.name ?? p.personaname, team: pro?.team, count,
        cluster: m.cluster, game_mode: m.game_mode, lobby_type: m.lobby_type, league: m.league?.name });
      this.db.prepare("UPDATE rampages SET chains = ?, replay_url = ?, detailed = 1 WHERE match_id = ? AND player_slot = ?")
        .run(JSON.stringify(findChains(p.kills_log)), m.replay_url ?? null, m.match_id, p.player_slot);
    }
    return true;
  }

  async addDetails() {
    const rows = this.db.prepare("SELECT DISTINCT match_id FROM rampages WHERE detailed = 0 AND start_time > ?").all(this.since);
    for (const { match_id } of rows) await this.attempt(`match ${match_id}`, () => this.inspectMatch(match_id));
  }

  /** Asks OpenDota to parse promising replays, highest kills first, and waits for the results. */
  async parse(unparsed, sum) {
    // Each match costs one request plus up to a few checks, so leave room for those.
    const room = Math.floor(this.api.remaining() / (PARSE_COST + 3));
    const ids = [...unparsed].sort((a, b) => b[1] - a[1]).slice(0, room).map(([id]) => id);
    if (unparsed.size) this.opts.log(`${unparsed.size} replays not parsed yet, requesting ${ids.length}`);
    let waiting = [];
    for (const id of ids) if (await this.attempt(`parse ${id}`, () => this.api.requestParse(id))) waiting.push(id);
    for (let round = 0; waiting.length && round < this.opts.parseRounds; round++) {
      await sleep(this.opts.parseWaitMs);
      const still = [];
      for (const id of waiting) {
        let done = false;
        await this.attempt(`match ${id}`, async () => { done = await this.inspectMatch(id); });
        if (done) unparsed.delete(id); else still.push(id);
        sum.unread = unparsed.size;
      }
      waiting = still;
      this.opts.log(`${ids.length - waiting.length} of ${ids.length} requested replays ready`);
    }
  }
}
