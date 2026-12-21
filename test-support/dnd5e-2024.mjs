// Real dnd5e 2024 documents for Node tests: the dnd5e system's own compendium source (SRD 5.2), pinned in
// dnd5e-2024/source.json. Use these instead of writing monsters, items or spells by hand: hand-built game data in a
// test, in code or in a .json or .yml file, is counted by ci/test-quality.mjs and may only go down.
//   import { dnd5e2024 } from "usedtp-logger/test-kit";
//   const wolf = dnd5e2024("monsters", "Wolf");                       // the stored data, a fresh copy each call
//   const oil = dnd5e2024("equipment", "Oil", { type: "consumable" }); // a name used twice: pick by type or _id
//   const a = env.actor2024("Wolf", { name: "Test Wolf" });            // installWorld: an actor as Foundry loads it
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const DIR = new URL("./dnd5e-2024/", import.meta.url);
export const DND5E_2024 = JSON.parse(readFileSync(new URL("source.json", DIR), "utf8"));
export const PACKS_2024 = Object.keys(DND5E_2024.packs);
const COMPENDIUM = { monsters: "actors24", equipment: "equipment24", spells: "spells24", classes: "classes24", feats: "feats24", origins: "origins24" };

const cache = new Map();
function docs(pack) {
  if (!PACKS_2024.includes(pack)) throw new Error(`dnd5e2024: no pack "${pack}"; packs: ${PACKS_2024.join(", ")}`);
  if (!cache.has(pack)) cache.set(pack, JSON.parse(gunzipSync(readFileSync(new URL(`${pack}.json.gz`, DIR))).toString()));
  return cache.get(pack);
}

/**
 * One document by name from a dnd5e 2024 pack, as stored, plus _stats.compendiumSource as Foundry sets it on import.
 * A fresh deep copy each call. Throws when the name is missing, or used more than once and { type } or { _id } does
 * not pick one.
 */
export function dnd5e2024(pack, name, { type = null, _id = null } = {}) {
  const found = docs(pack).filter(d => d.name === name && (!type || d.type === type) && (!_id || d._id === _id));
  if (!found.length) {
    const stem = String(name).toLowerCase().slice(0, 3);
    const near = docs(pack).filter(d => d.name.toLowerCase().startsWith(stem)).slice(0, 8).map(d => d.name);
    throw new Error(`dnd5e2024: no "${name}" in ${pack}${type ? ` of type ${type}` : ""}${near.length ? `; close: ${near.join(", ")}` : ""}`);
  }
  if (found.length > 1) throw new Error(`dnd5e2024: "${name}" is in ${pack} ${found.length} times; pass { type } or { _id }: ${found.map(d => `${d.type} ${d._id}`).join(", ")}`);
  const doc = structuredClone(found[0]);
  doc._stats = { compendiumSource: `Compendium.dnd5e.${COMPENDIUM[pack]}.${pack === "monsters" ? "Actor" : "Item"}.${doc._id}` };
  return doc;
}

/** Every name in a pack, to find the one a test needs. */
export const names2024 = pack => docs(pack).map(d => d.name);
