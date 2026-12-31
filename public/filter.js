// Filtering and rankings, run in the browser so the page also works as a static site.

export function filterRampages(rows, f, now = Date.now() / 1000) {
  const q = (f.q ?? "").trim().toLowerCase();
  return rows.filter((r) =>
    (!f.region || (f.region === "none" ? r.region === null : r.region === Number(f.region))) &&
    (!f.hero || r.hero_id === Number(f.hero)) &&
    (!f.days || r.start_time > now - Number(f.days) * 86400) &&
    (!f.source || (f.source === "league") === Boolean(r.league)) &&
    (f.turbo !== "0" || r.game_mode !== 23) &&
    (!q || `${r.player ?? ""}\n${r.team ?? ""}`.toLowerCase().includes(q)));
}

/** Totals per group, biggest first. Rows arrive newest first, so each label is the latest name. */
function rank(rows, key, label = key) {
  const groups = new Map();
  for (const r of rows) {
    const k = key(r), g = groups.get(k) ?? { value: label(r), n: 0 };
    g.n += r.count;
    groups.set(k, g);
  }
  return [...groups.values()].sort((a, b) => b.n - a.n);
}

export function summarize(rows, f, now) {
  const hits = filterRampages(rows, f, now);
  return {
    hits,
    total: hits.reduce((n, r) => n + r.count, 0),
    players: rank(hits, (r) => r.account_id ?? r.player, (r) => r.player).slice(0, 10),
    heroes: rank(hits, (r) => r.hero_id).slice(0, 10),
    // Ignores the server filter so the list can be used to switch between servers.
    regions: rank(filterRampages(rows, { ...f, region: "" }, now), (r) => r.region),
  };
}
