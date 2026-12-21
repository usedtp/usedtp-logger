// Builds the test kit's dnd5e 2024 data (test-support/dnd5e-2024/) from a checkout of foundryvtt/dnd5e at one commit:
// the system's own compendium source (SRD 5.2, CC-BY-4.0), so Node tests run on the data shapes Foundry loads.
//   git clone --depth 1 --branch <tag> https://github.com/foundryvtt/dnd5e /tmp/dnd5e
//   npm install --no-save js-yaml && node ci/dnd5e-data.mjs /tmp/dnd5e
// Kept as stored: _id, name, type, system (descriptions included), items, effects, prototypeToken. Dropped: sort, folder,
// ownership, _key and _stats (Foundry sets _stats.compendiumSource on import; the kit adds it the same way).
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";

export const PACKS = { monsters: "actors24", equipment: "equipment24", spells: "spells24", classes: "classes24", feats: "feats24", origins: "origins24" };
const SKIP_DIRS = ["premades"]; // ready-made heroes, not monsters
const DROP = new Set(["_key", "sort", "folder", "ownership", "_stats"]);

const strip = o => {
  if (Array.isArray(o)) return o.map(strip);
  if (!o || typeof o !== "object") return o;
  return Object.fromEntries(Object.entries(o).filter(([k]) => !DROP.has(k)).map(([k, v]) => [k, strip(v)]));
};

function ymlFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) { if (!SKIP_DIRS.includes(e)) out.push(...ymlFiles(p)); }
    else if (e.endsWith(".yml") && e !== "_folder.yml") out.push(p);
  }
  return out.sort();
}

async function build(src, out) {
  const yaml = (await import("js-yaml")).default;
  const system = JSON.parse(readFileSync(join(src, "system.json"), "utf8"));
  const commit = execFileSync("git", ["-C", src, "rev-parse", "HEAD"]).toString().trim();
  mkdirSync(out, { recursive: true });
  const counts = {};
  for (const [pack, dir] of Object.entries(PACKS)) {
    const docs = ymlFiles(join(src, "packs/_source", dir)).map(f => strip(yaml.load(readFileSync(f, "utf8"))));
    writeFileSync(join(out, `${pack}.json.gz`), gzipSync(JSON.stringify(docs), { level: 9, mtime: 0 }));
    counts[pack] = docs.length;
  }
  const source = { system: "dnd5e", version: system.version, commit, packs: Object.fromEntries(Object.entries(PACKS).map(([k, v]) => [k, { pack: v, documents: counts[k] }])) };
  writeFileSync(join(out, "source.json"), `${JSON.stringify(source, null, 2)}\n`);
  return source;
}

if (resolve(process.argv[1] ?? "") === resolve(new URL(import.meta.url).pathname)) {
  const src = process.argv[2];
  if (!src) { console.log("Use: node ci/dnd5e-data.mjs <foundryvtt/dnd5e checkout>"); process.exit(1); }
  console.log(JSON.stringify(await build(resolve(src), resolve(new URL("../test-support/dnd5e-2024", import.meta.url).pathname))));
}
