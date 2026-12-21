// Test quality counts that may only go down (the spec's "what a good test is"). Each count is a kind of fault that
// let a bug through before: tests that passed on hand-built dnd5e data real data does not match (11 past fixes), a
// test file's own fake of Foundry, tests that read the module's source instead of running it, tests that check
// nothing, real waits in tests, and fixed waits (setTimeout) in module code. The raw* kinds count module code that
// does by hand a job usedtp Logger has a door for (scripts/doors.mjs), so new code goes through the door.
//   node ci/test-quality.mjs [repo dir]           one line per count that went up, exit 1 when one did
//   node ci/test-quality.mjs [repo dir] --write   store today's counts in test-quality-baseline.json (only lower)
// A repo with no test-quality-baseline.json is not checked; adopting repos commit one.
import { readdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const BASELINE_FILE = "test-quality-baseline.json";

export const KINDS = {
  handBuilt: "hand-built dnd5e data in tests (`system: {`); build actors and items from dnd5e's 2024 compendium data through the test kit",
  ownFakes: "a test file's own fake of game, ui, Hooks, foundry or CONFIG; put what the kit lacks in the helper with a KIT-GAP: comment",
  sourceReads: "a test that reads scripts/ source text instead of running it",
  noCheck: "a test with no check in it (assert, expect, throws, rejects)",
  realWaits: "a real wait over 50 ms in a test; use fake timers",
  moduleWaits: "a fixed wait (setTimeout) in module code; wait for the state it needs",
  handBuiltData: "game data written by hand in a test data file (.json, .yml) or with a quoted key (`\"system\": {`); load monsters, items and spells with dnd5e2024() or env.actor2024() from the test kit",
  rawPosition: "a token's x, y or elevation read by hand; use UsedtpLogger.doors.savedPosition(token): on v14 they follow the move animation",
  rawActiveGM: "game.users.activeGM used by hand; use UsedtpLogger.doors.isActiveGM()",
  rawVisible: "Token#isVisible used by hand; use UsedtpLogger.doors.canSee(token)",
  rawUpload: "a file upload or folder made by hand; use UsedtpLogger.doors.saveJSON(dir, name, data)",
  rawGMWhisper: "a GM-only chat message built by hand; use UsedtpLogger.doors.toGMs(data)"
};

/** Module code patterns each door replaces (doors.mjs itself is not counted). */
export const RAW = {
  rawPosition: /\._source\.(?:x|y|elevation)\b|\b(?:tokenDoc|tokenDocument|token|doc|document)\.(?:x|y|elevation)\b/g,
  rawActiveGM: /\bactiveGM\b/g,
  rawVisible: /\.isVisible\b/g,
  rawUpload: /\bcreateDirectory\b|\.upload\s*\(/g,
  rawGMWhisper: /getWhisperRecipients\s*\(|\bgmroll\b|\.filter\(\s*\(?\s*u\s*\)?\s*=>\s*u\.isGM\s*\)/g
};

function walk(root, keep) {
  const out = [];
  const go = d => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) go(p);
      else if (keep(p)) out.push(p);
    }
  };
  go(root);
  return out.sort();
}

/** The body of each test(...) or it(...) call in a source, found by matching brackets outside strings. */
export function testBodies(src) {
  const out = [];
  const re = /(?:^|[^\w.])(?:test|it)\s*\(\s*(["'`])/g;
  let m;
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length - 1, depth = 0, q = null;
    const start = src.indexOf("(", m.index);
    for (i = start; i < src.length; i++) {
      const c = src[i];
      if (q) { if (c === "\\") i++; else if (c === q) q = null; continue; }
      if (c === '"' || c === "'" || c === "`") q = c;
      else if (c === "(") depth++;
      else if (c === ")" && --depth === 0) break;
    }
    out.push(src.slice(start, i + 1));
    re.lastIndex = i;
  }
  return out;
}

const CHECKS = /\bassert\b|\bexpect\s*\(|\.(equal|deepEqual|strictEqual|ok|match|throws|rejects|notEqual)\s*\(/;

/** Counts of each kind in one repo, with where each was found. */
export function counts(dir) {
  const tests = walk(join(dir, "tests"), p => /\.m?js$/.test(p));
  const data = walk(join(dir, "tests"), p => /\.(json|ya?ml)$/i.test(p));
  const testFiles = tests.filter(p => /\.test\.m?js$/.test(p));
  const scripts = walk(join(dir, "scripts"), p => /\.m?js$/.test(p) && !/(^|\/)(selftest|scenarios)[\w-]*\.mjs$|-suite\.mjs$|\/selftest\//.test(p));
  const found = Object.fromEntries(Object.keys(KINDS).map(k => [k, []]));
  const add = (kind, file, src, re) => { for (const _ of src.matchAll(re)) found[kind].push(relative(dir, file)); };
  for (const f of tests) {
    const src = readFileSync(f, "utf8");
    add("handBuilt", f, src, /\bsystem\s*:\s*\{/g);
    add("handBuiltData", f, src, /["'`]system["'`]\s*:\s*\{/g);
  }
  // Data files next to the tests: each document's system block, in JSON or YAML (1.24.0; before, these were not read).
  for (const f of data) add("handBuiltData", f, readFileSync(f, "utf8"), /"system"\s*:\s*\{|^[ \t-]*system[ \t]*:[ \t]*(?:\{|$)/gm);
  for (const f of testFiles) {
    const src = readFileSync(f, "utf8");
    add("ownFakes", f, src, /\b(?:globalThis|global)\s*(?:\.\s*(?:game|ui|Hooks|foundry|CONFIG)|\[\s*["'](?:game|ui|Hooks|foundry|CONFIG)["']\s*\])\s*=(?!=)/g);
    add("sourceReads", f, src, /readFileSync\s*\([^)]*["'`][^"'`]*scripts\//g);
    for (const body of testBodies(src)) if (!CHECKS.test(body)) found.noCheck.push(relative(dir, f));
    for (const m of src.matchAll(/\b(?:setTimeout\s*\([^;]*?,\s*|(?<![.\w])(?:sleep|delay|wait)\s*\()(\d+)\s*\)/g)) if (Number(m[1]) > 50) found.realWaits.push(relative(dir, f));
  }
  for (const f of scripts) {
    const src = readFileSync(f, "utf8");
    add("moduleWaits", f, src, /\bsetTimeout\s*\(/g);
    if (/(^|\/)doors\.mjs$/.test(f)) continue;
    for (const [kind, re] of Object.entries(RAW)) add(kind, f, src, re);
  }
  return found;
}

/** Problems for counts above the baseline; skipped when the repo has no baseline. */
export function testQuality(dir) {
  const path = join(dir, BASELINE_FILE);
  if (!existsSync(path)) return { ok: true, skipped: true, problems: [] };
  const base = JSON.parse(readFileSync(path, "utf8"));
  const found = counts(dir);
  const problems = [];
  for (const [kind, where] of Object.entries(found)) {
    const allowed = base[kind] ?? 0;
    if (where.length > allowed) {
      const files = [...new Set(where)].join(", ");
      problems.push(`${kind}: ${where.length}, up from ${allowed} (${files}). ${KINDS[kind]}`);
    }
  }
  return { ok: !problems.length, problems };
}

/** Stores today's counts; a count never goes up this way, only down. A kind the baseline lacks starts at today's count. */
export function writeBaseline(dir) {
  const path = join(dir, BASELINE_FILE);
  const old = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  const now = Object.fromEntries(Object.entries(counts(dir)).map(([k, v]) => [k, old && k in old ? Math.min(old[k], v.length) : v.length]));
  writeFileSync(path, JSON.stringify(now, null, 2) + "\n");
  return now;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const dir = resolve(process.argv.slice(2).find(a => !a.startsWith("--")) ?? ".");
  if (process.argv.includes("--write")) { console.log(JSON.stringify(writeBaseline(dir))); process.exit(0); }
  const r = testQuality(dir);
  if (r.skipped) console.log(`off: no ${BASELINE_FILE}`);
  for (const p of r.problems) console.log(p);
  process.exit(r.ok ? 0 : 1);
}
