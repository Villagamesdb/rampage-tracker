// Pure functions that decide whether something was a rampage.

/** Dota keeps a multi-kill streak alive for 18 seconds after each kill. */
export const STREAK_GAP = 18;

/**
 * OpenDota's multi_kills counts every step of a streak, e.g. {"2":3,"3":1,"4":1,"5":1},
 * so "5" is the number of rampages. null means the replay has not been parsed.
 */
export function rampageCount(multiKills) {
  return Number(multiKills?.["5"]) || 0;
}

/** Bot lobbies don't count. */
export const isBotLobby = (lobbyType) => lobbyType === 4 || lobbyType === 10;

/** Finds the kill chains of 5+ in a kills_log, for the time and victims of each rampage. */
export function findChains(killsLog = []) {
  const kills = [...(killsLog || [])].sort((a, b) => a.time - b.time);
  const chains = [];
  let cur = [];
  for (const k of kills) {
    if (cur.length && k.time - cur.at(-1).time > STREAK_GAP) {
      if (cur.length >= 5) chains.push(cur);
      cur = [];
    }
    cur.push({ time: k.time, victim: k.key.replace("npc_dota_hero_", "") });
  }
  if (cur.length >= 5) chains.push(cur);
  return chains;
}
