// Runs what CI runs (.github/workflows/check.yml), in a usedtp module repo, and prints only problems.
//   npm run check                      all steps: syntax, lint, rules2024, livesteps, testquality, tests, module, coverage
//                                      (testquality: test fault counts only go down; see ci/test-quality.mjs)
//                                      (livesteps: live self-test steps use the kit, no fixed waits; see ci/live-steps.mjs)
//                                      (rules2024: nothing can pick up dnd5e 2014 content; see ci/rules-2014.mjs)
//                                      (coverage only in a repo with coverage-baseline.json; see ci/coverage.mjs)
//   node ci/check.mjs --only lint      one step, or several: --only syntax,lint (CI calls steps this way, so local
//                                      and CI never differ)
//   node ci/check.mjs --dir ../other   another repo
// In a module repo: "check": "node node_modules/usedtp-logger/ci/check.mjs" in package.json scripts.
// Lint tools are installed once into LINT_DIR (default: <tmp>/usedtp-lint-<versions>); set USEDTP_LINT_DIR to move it.
import { readdirSync, readFileSync, existsSync, copyFileSync, statSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BASELINE, coverage as coverageCheck } from "./coverage.mjs";
import { find2014 } from "./rules-2014.mjs";
import { liveSteps as liveStepsCheck } from "./live-steps.mjs";
import { testQuality as testQualityCheck, BASELINE_FILE as QUALITY_FILE } from "./test-quality.mjs";
import { validate as validateImprovements, FILE as IMPROVEMENTS_FILE } from "./improvements.mjs";

/** Lint tool versions. CI and local runs both install exactly these. */
export const LINT_PACKAGES = ["eslint@9.39.1", "@eslint/js@9.39.1", "globals@17.15.0"];
export const STEPS = ["syntax", "lint", "rules2024", "livesteps", "testquality", "improvements", "tests", "module", "coverage"];
const CI_DIR = fileURLToPath(new URL(".", import.meta.url));
const SOURCE_DIRS = ["scripts", "tests", "test-support", "ci"];
const LINT_DIRS = ["scripts", "tests"];

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 << 20, ...opts });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? r.error.message : ""}`.trim() };
};

function files(dir) {
  const out = [];
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.m?js$/.test(e.name)) out.push(p);
    }
  };
  for (const s of SOURCE_DIRS) if (existsSync(join(dir, s))) walk(join(dir, s));
  return out;
}

/**
 * Relative import paths in scripts/ that name no file. node --check does not resolve imports, and a dynamic
 * import() of a missing file fails only when it runs: logger 1.12.0 shipped import("./reports-app.mjs") from
 * scripts/selftest/, which Foundry could not load (live self-test B29, 2026-12-12).
 */
export function missingImports(dir) {
  const bad = [];
  const re = /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s*)(["'])(\.{1,2}\/[^"'\n]+)\1/gm;
  for (const f of files(dir)) {
    if (!f.startsWith(join(dir, "scripts"))) continue;
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(re)) if (!existsSync(join(dirname(f), m[2]))) bad.push(`${f}: import "${m[2]}" names no file`);
  }
  return bad;
}

function syntax(dir) {
  const bad = [];
  for (const f of files(dir)) { const r = run(process.execPath, ["--check", f]); if (!r.ok) bad.push(r.out); }
  bad.push(...missingImports(dir));
  return { ok: !bad.length, out: bad.join("\n") };
}

export function lintDir() {
  return process.env.USEDTP_LINT_DIR || join(tmpdir(), `usedtp-lint-${LINT_PACKAGES.join("_").replace(/[@/]/g, "-")}`);
}

function lint(dir) {
  const tools = lintDir();
  const bin = join(tools, "node_modules", ".bin", process.platform === "win32" ? "eslint.cmd" : "eslint");
  if (!existsSync(bin)) {
    const r = run("npm", ["install", "--silent", "--no-save", "--no-audit", "--no-fund", "--prefix", tools, ...LINT_PACKAGES], { shell: process.platform === "win32" });
    if (!r.ok) return { ok: false, out: `could not install ${LINT_PACKAGES.join(" ")}:\n${r.out}` };
  }
  // The config must sit next to its node_modules, so it can import @eslint/js and globals.
  copyFileSync(join(CI_DIR, "eslint.config.mjs"), join(tools, "eslint.config.mjs"));
  const dirs = LINT_DIRS.filter(d => existsSync(join(dir, d)));
  if (!dirs.length) return { ok: true, out: "" };
  return run(bin, ["--no-warn-ignored", "-c", join(tools, "eslint.config.mjs"), ...dirs], { cwd: dir, shell: process.platform === "win32" });
}

function tests(dir) {
  let pkg = {};
  try { pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")); } catch { return { ok: false, out: "no readable package.json" }; }
  if (!pkg.scripts?.test) return { ok: false, out: "package.json has no test script" };
  if (Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length && !existsSync(join(dir, "node_modules"))) {
    return { ok: false, out: "node_modules is missing: run npm install first" };
  }
  // With a coverage baseline, the tests write V8 coverage for the coverage step (USEDTP_COVERAGE_DIR in CI).
  // NODE_TEST_CONTEXT is set when this runs inside node --test; passed on, the repo's own test run reports to
  // the outer runner and exits 0 even when its tests fail.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  if (existsSync(join(dir, BASELINE))) {
    covDir = process.env.USEDTP_COVERAGE_DIR ?? mkdtempSync(join(tmpdir(), "usedtp-cov-"));
    rmSync(covDir, { recursive: true, force: true });
    mkdirSync(covDir, { recursive: true });
    env.NODE_V8_COVERAGE = covDir;
  }
  const r = run("npm", ["test", "--silent"], { cwd: dir, env, shell: process.platform === "win32" });
  testsFailed = !r.ok;
  return r;
}
let covDir = process.env.USEDTP_COVERAGE_DIR;
let testsFailed = false;

function coverage(dir) {
  if (testsFailed) return { ok: false, out: "not measured: the tests failed" };
  const r = coverageCheck(dir, { coverageDir: covDir });
  return { ok: r.ok, out: r.problems.join("\n"), ...(r.skipped ? { skipped: true } : {}) };
}

function module(dir) {
  return run(process.execPath, [join(CI_DIR, "check-module.mjs"), dir]);
}

/** Nothing in code, tests or QA macros can pick up dnd5e's 2014 content (ci/rules-2014.mjs). */
function rules2024(dir) {
  const bad = find2014(dir);
  return { ok: !bad.length, out: bad.join("\n") };
}

/** Live self-test steps: no fixed waits, and no more free-code steps than live-steps-baseline.json allows (ci/live-steps.mjs). */
function livesteps(dir) {
  const r = liveStepsCheck(dir);
  return { ok: r.ok, out: r.problems.join("\n") };
}

/** Test quality counts may only go down from test-quality-baseline.json (ci/test-quality.mjs). */
function testquality(dir) {
  const r = testQualityCheck(dir);
  return { ok: r.ok, out: r.problems.join("\n"), ...(r.skipped ? { skipped: true } : {}) };
}

/** improvements.json (usedtp-logger only): valid, and at most 5 process changes open (ci/improvements.mjs). */
function improvements(dir) {
  const path = join(dir, IMPROVEMENTS_FILE);
  if (!existsSync(path)) return { ok: true, out: "", skipped: true };
  let data;
  try { data = JSON.parse(readFileSync(path, "utf8")); } catch (e) { return { ok: false, out: `${IMPROVEMENTS_FILE}: ${e.message}` }; }
  const bad = validateImprovements(data);
  return { ok: !bad.length, out: bad.join("\n") };
}

const RUN = { syntax, lint, rules2024, livesteps, testquality, improvements, tests, module, coverage };

/** Runs the steps and returns [{ step, ok, out }]. */
export function check(dir, steps = STEPS) {
  return steps.map(step => ({ step, ...RUN[step](dir) }));
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  const only = arg("--only");
  const dir = resolve(arg("--dir") ?? ".");
  const asked = only ? only.split(",").map(x => x.trim()).filter(Boolean) : STEPS;
  const unknown = asked.filter(x => !STEPS.includes(x));
  if (unknown.length) { console.log(`FAIL unknown step "${unknown.join(", ")}"; steps: ${STEPS.join(", ")}`); process.exit(2); }
  if (!existsSync(dir) || !statSync(dir).isDirectory()) { console.log(`FAIL no directory ${dir}`); process.exit(2); }
  const results = check(dir, asked);
  const failed = results.filter(r => !r.ok);
  for (const r of failed) console.log(`FAIL ${r.step}\n${r.out.split("\n").map(l => `  ${l}`).join("\n")}`);
  console.log(failed.length ? `FAILED: ${failed.map(r => r.step).join(", ")}` : `ok: ${results.map(r => r.step + (r.skipped ? ` (off: no ${{ testquality: QUALITY_FILE, improvements: IMPROVEMENTS_FILE }[r.step] ?? "coverage-baseline.json"})` : "")).join(", ")}`);
  process.exit(failed.length ? 1 : 0);
}
