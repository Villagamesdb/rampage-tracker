// OpenDota client: spaces calls out to respect the per-minute limit and counts them.
const BASE = "https://api.opendota.com/api";

export class BudgetError extends Error {}

export class OpenDota {
  constructor({ apiKey = "", maxCalls = 2800, fetchFn = fetch, spacingMs } = {}) {
    Object.assign(this, { apiKey, maxCalls, fetchFn });
    this.spacing = spacingMs ?? (apiKey ? 250 : 1100);
    this.nextSlot = 0;
    this.chain = Promise.resolve();
    this.calls = 0;
    this.reported = Infinity; // OpenDota's own count of what is left today, shared by everyone on this IP
  }

  remaining() { return Math.max(0, Math.min(this.maxCalls - this.calls, this.reported)); }

  /** Calls run one at a time, in order. */
  request(path, params = {}, opts = {}) {
    const run = this.chain.then(() => this.#send(path, params, opts));
    this.chain = run.catch(() => {});
    return run;
  }

  async #send(path, params, { method = "GET", cost = 1, retried = false } = {}) {
    if (this.remaining() < cost) throw new BudgetError("No OpenDota calls left for this scan");
    const url = new URL(BASE + path);
    for (const [k, v] of Object.entries(params)) for (const x of [v].flat()) url.searchParams.append(k, x);
    if (this.apiKey) url.searchParams.set("api_key", this.apiKey);

    const wait = this.nextSlot - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.nextSlot = Date.now() + this.spacing * cost;
    this.calls += cost;

    const res = await this.fetchFn(url, {
      method,
      headers: { "user-agent": "rampage-tracker/1.0" },
      signal: AbortSignal.timeout(30_000),
    });
    const left = res.headers.get("x-rate-limit-remaining-day");
    if (left !== null) this.reported = Number(left);
    if (res.status === 429) {
      if (/daily/i.test(await res.text())) {
        this.reported = 0;
        throw new BudgetError("OpenDota's daily limit for this internet address was reached");
      }
      // Per-minute limit: wait it out once.
      this.nextSlot = Date.now() + this.spacing * 60;
      if (!retried) return this.#send(path, params, { method, cost, retried: true });
    }
    // Never put the URL in the message: it can hold the API key.
    if (!res.ok) throw new Error(`OpenDota ${method} ${path}: HTTP ${res.status}`);
    return res.json();
  }

  proPlayers() { return this.request("/proPlayers"); }
  match(id) { return this.request(`/matches/${id}`); }
  requestParse(id) { return this.request(`/request/${id}`, {}, { method: "POST", cost: 10 }); }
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
