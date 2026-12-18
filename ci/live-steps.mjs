// Live self-test steps use the test kit, so the faults the kit removes cannot come back (1.17.0).
//   node ci/live-steps.mjs [repo dir]              one line per problem, exit 1 when there is one
//   node ci/live-steps.mjs [repo dir] --write      store the current count of old-style steps in live-steps-baseline.json
//   node ci/live-steps.mjs [repo dir] --like "<words>"   the existing steps whose names share the most words: copy the closest
// Live step files are scripts/selftest*.mjs, scripts/scenarios*.mjs and scripts/**/*-suite.mjs. In them:
// - No fixed wait: setTimeout, t.pause / pause(), sleep(). Wait for a state with t.until or t.settle, let the canvas
//   finish with t.idle, and check that something does not happen with t.never. Fixed waits raced slow browsers and
//   hid real order bugs (deep dive of Dec 18, 2026: B68, B127, B66).
// - No new step written as free code: t.step calls (and calls of helpers that wrap t.step) may only go down from the
//   count in live-steps-baseline.json. New steps use t.check, the list form that places its own tokens, runs its
//   actions in order and waits for states. A repo with no baseline file has 0 old-style steps allowed.
import { readdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const BASELINE_FILE = "live-steps-baseline.json";
const LIVE = name => /^(selftest|scenarios)[\w-]*\.mjs$/.test(name) || /-suite\.mjs$/.test(name);

export const FIXED_WAITS = [
  [/\bsetTimeout\s*\(/, "setTimeout is a fixed wait"],
  [/(?:^|[^\w.])pause\s*\(|\.pause\s*\(/, "pause() is a fixed wait"],
  [/\bsleep\s*\(/, "sleep() is a fixed wait"]
];
const FIX = "wait for a state (t.until, t.settle), let the canvas finish (t.idle) or check it never happens (t.never)";

/** Every live step file in the repo's scripts/ folder. */
export function liveFiles(dir) {
  const out = [];
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (LIVE(e.name)) out.push(p);
    }
  };
  if (existsSync(join(dir, "scripts"))) walk(join(dir, "scripts"));
  return out.sort();
}

/** Code with comments and string contents blanked, so a word in a comment or a message is not read as a call. */
export function codeOnly(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === "/" && d === "/") { while (i < n && src[i] !== "\n") { out += " "; i++; } continue; }
    if (c === "/" && d === "*") { while (i < n && !(src[i] === "*" && src[i + 1] === "/")) { out += src[i] === "\n" ? "\n" : " "; i++; } out += "  "; i += 2; continue; }
    if (c === "\"" || c === "'") {
      out += c; i++;
      while (i < n && src[i] !== c && src[i] !== "\n") { if (src[i] === "\\") { out += " "; i++; } out += " "; i++; }
      out += src[i] ?? ""; i++;
      continue;
    }
    if (c === "`") {
      // Template text is blanked; ${...} code inside it is kept.
      out += c; i++;
      while (i < n && src[i] !== "`") {
        if (src[i] === "\\") { out += "  "; i += 2; continue; }
        if (src[i] === "$" && src[i + 1] === "{") {
          let depth = 0;
          do { if (src[i] === "{") depth++; else if (src[i] === "}") depth--; out += src[i]; i++; } while (i < n && depth > 0);
          continue;
        }
        out += src[i] === "\n" ? "\n" : " "; i++;
      }
      out += "`"; i++;
      continue;
    }
    out += c; i++;
  }
  return out;
}

/** Index just past the bracket that closes the one at `open` (code with strings and comments blanked). */
function closing(code, open) {
  const pairs = { "(": ")", "[": "]", "{": "}" };
  const stack = [];
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === stack[stack.length - 1]) { stack.pop(); if (!stack.length) return i + 1; }
  }
  return code.length;
}

/** End of a function body that starts at `i`: a block, or an expression up to the first , ; or closing bracket at its level. */
function bodyEnd(code, i) {
  while (/\s/.test(code[i] ?? "")) i++;
  if (code[i] === "{") return closing(code, i);
  for (let j = i; j < code.length; j++) {
    const c = code[j];
    if ("([{".includes(c)) { j = closing(code, j) - 1; continue; }
    if (",;)]}".includes(c)) return j;
  }
  return code.length;
}

/**
 * Helpers that call .step( in their own body, such as `const barStep = (name, fn) => t.step(...)` or
 * `function cardSteps(t) { ... t.step(...) }`. A call of one counts as an old-style step.
 */
export function stepWrappers(code) {
  const names = new Set();
  const re = /(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>|(?:async\s+)?function\s*\*?\s*(\w+)\s*\([^)]*\)\s*(?=\{)/g;
  for (const m of code.matchAll(re)) {
    const name = m[1] ?? m[2];
    const start = m.index + m[0].length;
    const end = bodyEnd(code, start);
    if (/\.step\s*\(/.test(code.slice(start, end))) names.add(name);
  }
  return names;
}

/** Old-style step call sites: .step( plus calls of the helpers that wrap it (in any live file of the repo). */
export function countSteps(dir) {
  const codes = liveFiles(dir).map(f => ({ f, code: codeOnly(readFileSync(f, "utf8")) }));
  const wrappers = new Set(codes.flatMap(({ code }) => [...stepWrappers(code)]));
  let count = 0;
  const perFile = {};
  for (const { f, code } of codes) {
    let n = (code.match(/\.step\s*\(/g) ?? []).length;
    for (const w of wrappers) n += [...code.matchAll(new RegExp(`(?<![\\w.])(?<!function\\s+)${w}\\s*\\(`, "g"))].length;
    if (n) perFile[relative(dir, f)] = n;
    count += n;
  }
  return { count, perFile, wrappers: [...wrappers].sort() };
}

/** Fixed waits in live step files, as "file:line: problem". */
export function fixedWaits(dir) {
  const bad = [];
  for (const f of liveFiles(dir)) {
    const lines = codeOnly(readFileSync(f, "utf8")).split("\n");
    lines.forEach((line, i) => {
      for (const [re, what] of FIXED_WAITS) if (re.test(line)) bad.push(`${relative(dir, f)}:${i + 1}: ${what}: ${FIX}`);
    });
  }
  return bad;
}

export function readBaseline(dir) {
  const p = join(dir, BASELINE_FILE);
  if (!existsSync(p)) return 0;
  return JSON.parse(readFileSync(p, "utf8")).steps ?? 0;
}

/** All problems: fixed waits, and more old-style steps than the baseline allows. */
export function liveSteps(dir) {
  const bad = fixedWaits(dir);
  const { count, perFile } = countSteps(dir);
  const allowed = readBaseline(dir);
  if (count > allowed) {
    bad.push(`${count} live steps written as free code (t.step or a helper around it), ${allowed} allowed by ${BASELINE_FILE}: `
      + `write new steps with t.check (the list form), copied from the closest passing step (node ci/live-steps.mjs --like "<words>"). `
      + `Per file: ${Object.entries(perFile).map(([f, n]) => `${f} ${n}`).join(", ")}`);
  }
  return { ok: !bad.length, problems: bad, count, allowed };
}

/** Step names (t.check and t.step) in the repo, closest to `words` first: start a new step by copying one of these. */
export function likeSteps(dir, words, max = 8) {
  const want = new Set(String(words).toLowerCase().split(/\W+/).filter(w => w.length > 2));
  const found = [];
  for (const f of liveFiles(dir)) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/\.(check|step)\s*\(\s*(["'`])([^"'`\n]+)\2/g)) {
      const name = m[3];
      const score = name.toLowerCase().split(/\W+/).filter(w => want.has(w)).length;
      if (score) found.push({ score, kind: m[1], name, at: `${relative(dir, f)}:${src.slice(0, m.index).split("\n").length}` });
    }
  }
  return found.sort((a, b) => b.score - a.score || (a.kind === "check" ? -1 : 1)).slice(0, max);
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flag = name => { const i = args.indexOf(name); return i >= 0 ? (args.splice(i, 2)[1] ?? "") : null; };
  const write = args.includes("--write");
  if (write) args.splice(args.indexOf("--write"), 1);
  const like = flag("--like");
  const dir = resolve(args[0] ?? ".");
  if (like !== null) {
    for (const s of likeSteps(dir, like)) console.log(`${s.at}  t.${s.kind}("${s.name}")`);
    process.exit(0);
  }
  if (write) {
    const { count } = countSteps(dir);
    writeFileSync(join(dir, BASELINE_FILE), `${JSON.stringify({ steps: count, note: "Old-style live steps (t.step or a helper around it) allowed. It may only go down: new steps use t.check." }, null, 2)}\n`);
    console.log(`${basename(dir)}: ${count} old-style live steps written to ${BASELINE_FILE}`);
    process.exit(0);
  }
  const r = liveSteps(dir);
  for (const p of r.problems) console.log(p);
  if (r.ok && r.count < r.allowed) console.log(`note: ${r.count} old-style steps now, ${r.allowed} allowed: lower the baseline with node ci/live-steps.mjs --write`);
  process.exit(r.ok ? 0 : 1);
}
