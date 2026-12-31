// OpenDota client: spaces calls out to respect the per-minute limit and counts the daily budget.
const BASE = "https://api.opendota.com/api";

export class BudgetError extends Error {}

export class OpenDota {
  constructor(db, { apiKey = "", dailyBudget = 2800, fetchFn = fetch, spacingMs } = {}) {
    Object.assign(this, { db, apiKey, dailyBudget, fetchFn });
    this.spacing = spacingMs ?? (apiKey ? 250 : 1100);
    this.nextSlot = 0;
    this.chain = Promise.resolve();
    this.blockedUntil = 0;
    this.reported = null; // OpenDota's own count of what is left today, shared by everyone on this IP
  }

  static day = () => new Date().toISOString().slice(0, 10);

  usage() {
    return this.db.prepare("SELECT calls, parse FROM usage WHERE day = ?").get(OpenDota.day()) ?? { calls: 0, parse: 0 };
  }
  remaining() {
    if (Date.now() < this.blockedUntil) return 0;
    const reported = this.reported?.day === OpenDota.day() ? this.reported.left : Infinity;
    return Math.max(0, Math.min(this.dailyBudget - this.usage().calls, reported));
  }
  #spend(cost, parse) {
    this.db.prepare(`INSERT INTO usage (day, calls, parse) VALUES (?, ?, ?)
      ON CONFLICT(day) DO UPDATE SET calls = calls + excluded.calls, parse = parse + excluded.parse`)
      .run(OpenDota.day(), cost, parse ? cost : 0);
  }

  /** Calls run one at a time, in order. */
  request(path, params = {}, opts = {}) {
    const run = this.chain.then(() => this.#send(path, params, opts));
    this.chain = run.catch(() => {});
    return run;
  }

  async #send(path, params, { method = "GET", cost = 1, parse = false } = {}) {
    if (this.remaining() < cost) throw new BudgetError("daily OpenDota budget used up");
    const url = new URL(BASE + path);
    for (const [k, v] of Object.entries(params)) for (const x of [v].flat()) url.searchParams.append(k, x);
    if (this.apiKey) url.searchParams.set("api_key", this.apiKey);

    const wait = this.nextSlot - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.nextSlot = Date.now() + this.spacing * cost;
    this.#spend(cost, parse);

    const res = await this.fetchFn(url, {
      method,
      headers: { "user-agent": "rampage-tracker/1.0" },
      signal: AbortSignal.timeout(30_000),
    });
    const left = res.headers.get("x-rate-limit-remaining-day");
    if (left !== null) this.reported = { day: OpenDota.day(), left: Number(left) };
    if (res.status === 429) {
      const body = await res.text();
      // Another program on this IP may have used the allowance: back off until it resets.
      const daily = /daily/i.test(body);
      const until = daily ? new Date().setUTCHours(24, 0, 5, 0) : Date.now() + 60_000;
      this.nextSlot = Date.now() + 60_000;
      if (daily) this.blockedUntil = until;
      throw new BudgetError(daily ? "OpenDota daily limit reached" : "OpenDota minute limit reached");
    }
    // Never put the URL in the message: it can hold the API key.
    if (!res.ok) throw new Error(`OpenDota ${method} ${path}: HTTP ${res.status}`);
    return res.json();
  }

  proPlayers() { return this.request("/proPlayers"); }
  live() { return this.request("/live"); }
  match(id) { return this.request(`/matches/${id}`); }
  requestParse(id) { return this.request(`/request/${id}`, {}, { method: "POST", cost: 10, parse: true }); }
  playerMatches(id, days) {
    return this.request(`/players/${id}/matches`, {
      date: days,
      significant: 0, // include turbo and other modes
      project: ["multi_kills", "hero_id", "kills", "deaths", "assists", "start_time", "duration",
        "cluster", "version", "game_mode", "lobby_type"],
    });
  }
  /** Tracked pros who actually played league matches recently. */
  async activeLeaguePros(sinceSeconds) {
    const sql = `SELECT DISTINCT pm.account_id FROM matches m JOIN player_matches pm ON pm.match_id = m.match_id
      JOIN notable_players np ON np.account_id = pm.account_id WHERE m.start_time > ${Math.floor(sinceSeconds)}`.replace(/\s+/g, " ");
    const r = await this.request("/explorer", { sql }, { cost: 10 });
    if (r.err) throw new Error(`OpenDota explorer: ${r.err}`);
    return r.rows.map((x) => Number(x.account_id));
  }
  /** Every rampage in professional league matches, in a single query. */
  async leagueRampages(sinceSeconds) {
    const sql = `
      SELECT pm.match_id, pm.player_slot, pm.account_id, pm.hero_id, pm.kills, pm.deaths, pm.assists,
        pm.multi_kills, np.name, np.team_name, m.start_time, m.duration, m.cluster, m.radiant_win,
        m.game_mode, m.lobby_type, l.name AS league
      FROM matches m
      JOIN player_matches pm ON pm.match_id = m.match_id
      LEFT JOIN leagues l ON l.leagueid = m.leagueid
      LEFT JOIN notable_players np ON np.account_id = pm.account_id
      WHERE m.start_time > ${Math.floor(sinceSeconds)}
        AND (np.account_id IS NOT NULL OR l.tier IN ('professional', 'premium'))
        AND (pm.multi_kills->>'5')::int > 0
      ORDER BY m.start_time DESC LIMIT 1000`.replace(/\s+/g, " ").trim();
    const r = await this.request("/explorer", { sql }, { cost: 10 });
    if (r.err) throw new Error(`OpenDota explorer: ${r.err}`);
    return r.rows;
  }
}
