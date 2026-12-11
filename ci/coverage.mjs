/*
 * Coverage floor for scripts/ (testing fix 7). Opt-in: runs only in a repo that commits coverage-baseline.json.
 *   node <logger>/ci/coverage.mjs [--dir <repo>]           fail when a file drops below its baseline figure,
 *                                                          or a scripts/ file is never loaded by any test
 *   node <logger>/ci/coverage.mjs [--dir <repo>] --write   write the current figures as the baseline (turns it on)
 * How: runs `npm test` once with NODE_V8_COVERAGE set, so every node process the tests start writes its V8
 * coverage. A line counts as run when its first non-blank character ran in any process. Figures are whole
 * percents, rounded down, so a run that differs by a fraction of a line does not fail. A file the baseline marks
 * null was not loaded by any test when the baseline was written; it may stay so, but a new file must be loaded.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const BASELINE = "coverage-baseline.json";
const SKIP_LINE = /^\s*(\/\/.*|\/?\*.*|[{}()[\];,]*)?\s*$/; // blank, comment, or only brackets

/** Every .mjs/.js file under dir/scripts, as repo-relative paths with / separators. */
export function scriptFiles(dir) {
  const root = join(dir, "scripts");
  const out = [];
  const walk = d => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(m?js)$/.test(name)) out.push(relative(dir, p).split(sep).join("/"));
    }
  };
  if (existsSync(root)) walk(root);
  return out.sort();
}

/** Per byte offset, how often it ran: ranges come outer first, so inner ranges overwrite. */
function counts(source, functions) {
  const c = new Int32Array(source.length).fill(-1);
  for (const fn of functions) for (const r of fn.ranges) c.fill(r.count, r.startOffset, Math.min(r.endOffset, source.length));
  return c;
}

/** The lines that count, each with the offset of its first non-blank character. */
function codeLines(source) {
  const lines = [];
  let offset = 0;
  for (const text of source.split("\n")) {
    if (!SKIP_LINE.test(text)) lines.push(offset + text.search(/\S/));
    offset += text.length + 1;
  }
  return lines;
}

/** Reads a NODE_V8_COVERAGE folder. @returns {Map<string, number>} repo-relative file → whole percent of lines run */
export function figures(dir, coverageDir) {
  const files = scriptFiles(dir);
  const urls = new Map(files.map(f => [pathToFileURL(resolve(dir, f)).href, f]));
  const ran = new Map(); // file → Set of line offsets that ran
  for (const name of readdirSync(coverageDir)) {
    if (!name.endsWith(".json")) continue;
    let data;
    try { data = JSON.parse(readFileSync(join(coverageDir, name), "utf8")); } catch { continue; }
    for (const script of data.result ?? []) {
      const file = urls.get(script.url.split("?")[0]);
      if (!file) continue;
      const source = readFileSync(resolve(dir, file), "utf8");
      const c = counts(source, script.functions);
      const set = ran.get(file) ?? new Set();
      for (const at of codeLines(source)) if (c[at] > 0) set.add(at);
      ran.set(file, set);
    }
  }
  const out = new Map();
  for (const f of files) {
    if (!ran.has(f)) { out.set(f, null); continue; }
    const total = codeLines(readFileSync(resolve(dir, f), "utf8")).length;
    out.set(f, total === 0 ? 100 : Math.floor((100 * ran.get(f).size) / total));
  }
  return out;
}

/** process.env without NODE_TEST_CONTEXT: inside node --test it makes the repo's own test run exit 0 on failure. */
function outerEnv() {
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  return env;
}

/** Runs the repo's tests with coverage on. @returns {{ figures?: Map, error?: string }} */
export function measure(dir) {
  const cov = mkdtempSync(join(tmpdir(), "usedtp-cov-"));
  try {
    const r = spawnSync("npm", ["test", "--silent"], { cwd: dir, encoding: "utf8", env: { ...outerEnv(), NODE_V8_COVERAGE: cov } });
    if (r.status !== 0) return { error: `tests failed, so coverage was not measured:\n${(r.stdout + r.stderr).trim()}` };
    return { figures: figures(dir, cov) };
  } finally {
    rmSync(cov, { recursive: true, force: true });
  }
}

/** Compares figures with the baseline. @returns {string[]} problems, empty when the floor holds */
export function compare(baseline, current) {
  const problems = [];
  for (const [file, pct] of current) {
    if (pct === null) {
      // A file the baseline already lists as unloaded (null) may stay so; a new one may not.
      if (!(file in baseline) || baseline[file] !== null) problems.push(`${file}: no test loads it`);
      continue;
    }
    if (file in baseline && pct < baseline[file]) problems.push(`${file}: ${pct}% of lines run, baseline ${baseline[file]}%`);
  }
  for (const file of Object.keys(baseline)) if (!current.has(file)) problems.push(`${file}: in ${BASELINE} but not in scripts/ (remove it there)`);
  return problems;
}

/** @returns {{ ok: boolean, skipped?: boolean, problems: string[], written?: string }} */
export function coverage(dir, { write = false, coverageDir } = {}) {
  const path = join(dir, BASELINE);
  if (!write && !existsSync(path)) return { ok: true, skipped: true, problems: [] };
  // coverageDir: what a tests run with NODE_V8_COVERAGE already wrote (check.mjs), so the tests run once.
  const m = coverageDir && existsSync(coverageDir) && readdirSync(coverageDir).length ? { figures: figures(dir, coverageDir) } : measure(dir);
  if (m.error) return { ok: false, problems: [m.error] };
  if (write) {
    // null marks a file no test loads yet: allowed to stay that way, listed so someone writes its test.
    writeFileSync(path, JSON.stringify(Object.fromEntries(m.figures), null, 2) + "\n");
    const unloaded = [...m.figures].filter(([, p]) => p === null).map(([f]) => f);
    return { ok: true, problems: [], unloaded, written: path };
  }
  const baseline = JSON.parse(readFileSync(path, "utf8"));
  const problems = compare(baseline, m.figures);
  return { ok: problems.length === 0, problems };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--dir");
  const dir = resolve(at >= 0 ? args[at + 1] : process.cwd());
  const r = coverage(dir, { write: args.includes("--write") });
  for (const p of r.problems) console.log(`FAIL coverage ${p}`);
  if (r.written) console.log(`wrote ${relative(process.cwd(), r.written) || r.written}${r.unloaded.length ? `; no test loads: ${r.unloaded.join(", ")}` : ""}`);
  process.exitCode = r.ok ? 0 : 1;
}
