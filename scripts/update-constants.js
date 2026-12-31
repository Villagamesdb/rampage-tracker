// Refreshes data/constants.json (heroes, regions, clusters) from odota/dotaconstants.
import { writeFileSync } from "node:fs";
const base = "https://raw.githubusercontent.com/odota/dotaconstants/master/build/";
const get = async (n) => {
  const r = await fetch(`${base}${n}.json`);
  if (!r.ok) throw new Error(`${n}: HTTP ${r.status}`);
  return r.json();
};
const [heroes, regions, clusters] = await Promise.all(["heroes", "region", "cluster"].map(get));
const out = { heroes: {}, regions, clusters };
for (const h of Object.values(heroes))
  out.heroes[h.id] = { name: h.localized_name, key: h.name.replace("npc_dota_hero_", "") };
writeFileSync(new URL("../data/constants.json", import.meta.url), JSON.stringify(out, null, 1));
console.log(`${Object.keys(out.heroes).length} heroes, ${Object.keys(regions).length} regions`);
