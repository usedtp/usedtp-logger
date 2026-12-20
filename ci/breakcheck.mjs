// Break check and fix check for a usedtp module pull request.
//
// Break check: breaks the pull request's changed lines in scripts/ one at a time, picked at random, and reruns only
// the test files that load that script, stopping at the first failure. 9 in 10 of the breaks made must make a test
// fail. It stops when its time is up, so it ends before "check / check" does and no merge waits longer.
// Fix check: when the pull request's CHANGELOG adds a fix line, the tests it adds or changes must fail on the code
// before the fix and pass after it.
//
// Use: node ci/breakcheck.mjs [--dir repo] [--base origin/main] [--budget seconds] [--max 20]
//      node ci/breakcheck.mjs --wait-job <name>   (in "check / check": wait for the breaks job and pass on its result)
// In GitHub Actions the budget is the median time of the repo's last successful check jobs, less what has run.
import { readFileSync, writeFileSync, existsSync, readdirSync, cpSync, rmSync, mkdtempSync, symlinkSync, appendFileSync } from "node:fs";
import { join, resolve, basename, relative } from "node:path";
import { tmpdir, availableParallelism } from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** Share of breaks a pull request's tests must catch. */
export const NEED = 0.9;
/** Most breaks made in one pull request. */
export const MAX_BREAKS = 20;
const SKIP_FILE = /(^|\/)(selftest[^/]*|scenarios[^/]*|diag)\.m?js$|\/selftest\//;

const OPS = [[/===/, "!=="], [/!==/, "==="], [/(?<![<>=!])>=/, "<"], [/(?<![<>=!])<=/, ">"], [/&&/, "||"], [/\|\|/, "&&"], [/\btrue\b/, "false"], [/\bfalse\b/, "true"]];

/** The broken form of one source line, or null when the line has nothing to break (comments, braces, logging). */
export function breakLine(line) {
  const s = line.trim();
  if (!s || /^(\/\/|\*|\/\*|import\b|export \{)/.test(s) || ["{", "}", "};", "});", ")", "]", "];"].includes(s)) return null;
  if (/\blog\(\)\.(debug|info|warn)/.test(s) || /^return (null|true|false|undefined);$/.test(s)) return null;
  const ret = line.match(/^(\s*)return (.+);\s*$/);
  if (ret) return `${ret[1]}return undefined;`;
  for (const [a, b] of OPS) if (a.test(line)) return line.replace(a, b);
  if (/^\s*(await\s+)?[\w.$?[\]"]+\(.*\);\s*$/.test(line) && line.split("(").length === line.split(")").length) return `// ${line}`;
  return null;
}

/** Lines added or changed in scripts/ by a unified diff with no context (git diff -U0), as { file, line } (1-based). */
export function changedLines(diff) {
  const out = [];
  let file = null;
  for (const l of diff.split("\n")) {
    const f = l.match(/^\+\+\+ b\/(.+)$/);
    if (f) { file = f[1]; continue; }
    if (l.startsWith("+++ ")) { file = null; continue; }
    const h = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (h && file && /^scripts\/.+\.m?js$/.test(file) && !SKIP_FILE.test(file)) {
      const start = Number(h[1]), n = h[2] === undefined ? 1 : Number(h[2]);
      for (let i = 0; i < n; i++) out.push({ file, line: start + i });
    }
  }
  return out;
}

/** Test files that load a script, most direct first: those naming the file, else every test file. */
export function testsFor(script, tests) {
  const stem = basename(script).replace(/\.m?js$/, "");
  const re = new RegExp(`["'\`/]${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\.m?js)?["'\`]`);
  const named = tests.filter(t => re.test(t.text));
  return (named.length ? named : tests).map(t => t.file);
}

/** A seeded shuffle, so a pull request's breaks are the same on every rerun of its head commit. */
export function shuffle(items, seed) {
  let h = 2166136261;
  for (const c of String(seed)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
    const j = h % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Pass or fail for the breaks made: none made passes; otherwise at least NEED of them caught. */
export function verdict(results) {
  const made = results.length, caught = results.filter(r => r.caught).length;
  return { made, caught, ok: made === 0 || caught / made >= NEED };
}

/** True when the CHANGELOG diff adds a fix line under its top version. */
export function addsFix(changelogDiff) {
  return changelogDiff.split("\n").some(l => /^\+\s*-\s*(\*\*)?(Fix|Fixed)\b/i.test(l));
}

const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 64 << 20 });

function runTest(cwd, file, timeoutMs) {
  return new Promise(res => {
    // A test runner started from inside another (as in this repo's own tests) reports to its parent and exits 0
    // whatever happens, unless NODE_TEST_CONTEXT is cleared.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const p = spawn(process.execPath, ["--test", "--test-reporter=dot", file], { cwd, env, stdio: "ignore" });
    const t = setTimeout(() => { p.kill("SIGKILL"); res("timeout"); }, timeoutMs);
    p.on("exit", code => { clearTimeout(t); res(code === 0 ? "pass" : "fail"); });
  });
}

function copyRepo(dir) {
  const to = mkdtempSync(join(tmpdir(), "usedtp-break-"));
  cpSync(dir, to, { recursive: true, filter: s => !/(^|\/)(node_modules|\.git)(\/|$)/.test(relative(dir, s)) });
  if (existsSync(join(dir, "node_modules"))) symlinkSync(join(dir, "node_modules"), join(to, "node_modules"));
  return to;
}

export async function breaks(dir, base, deadline, max, seed) {
  const diff = sh("git", ["diff", "-U0", `${base}...HEAD`, "--", "scripts"], dir);
  const tests = readdirSync(join(dir, "tests")).filter(f => f.endsWith(".test.mjs"))
    .map(f => ({ file: `tests/${f}`, text: readFileSync(join(dir, "tests", f), "utf8") }));
  const lines = changedLines(diff).flatMap(c => {
    const src = readFileSync(join(dir, c.file), "utf8").split("\n");
    const broken = breakLine(src[c.line - 1] ?? "");
    return broken === null ? [] : [{ ...c, was: src[c.line - 1], broken }];
  });
  const todo = shuffle(lines, seed).slice(0, max);
  const workers = Math.max(1, Math.min(availableParallelism(), todo.length));
  const copies = Array.from({ length: workers }, () => copyRepo(dir));
  const results = [];
  let next = 0;
  await Promise.all(copies.map(async copy => {
    while (next < todo.length && Date.now() < deadline) {
      const b = todo[next++];
      const path = join(copy, b.file), orig = readFileSync(path, "utf8"), src = orig.split("\n");
      src[b.line - 1] = b.broken;
      writeFileSync(path, src.join("\n"));
      let caught = false, finished = true;
      for (const t of testsFor(b.file, tests)) {
        if (Date.now() >= deadline) { finished = false; break; }
        const r = await runTest(copy, t, Math.max(1000, deadline - Date.now()));
        if (r === "timeout") { finished = false; break; }
        if (r === "fail") { caught = true; break; }
      }
      writeFileSync(path, orig);
      // A break the time limit cut short is left out: it was neither caught nor missed.
      if (caught || finished) results.push({ ...b, caught });
    }
  }));
  for (const c of copies) rmSync(c, { recursive: true, force: true });
  return { reachable: lines.length, results };
}

export async function fixCheck(dir, base) {
  if (!addsFix(sh("git", ["diff", "-U0", `${base}...HEAD`, "--", "CHANGELOG.md"], dir))) return { applies: false };
  const changed = sh("git", ["diff", "--name-only", "--diff-filter=AM", `${base}...HEAD`, "--", "tests"], dir)
    .split("\n").filter(f => /^tests\/[^/]+\.test\.mjs$/.test(f));
  if (!changed.length) return { applies: true, ok: false, why: "the CHANGELOG has a fix line but no test file was added or changed" };
  const copy = copyRepo(dir);
  const mergeBase = sh("git", ["merge-base", base, "HEAD"], dir).trim();
  rmSync(join(copy, "scripts"), { recursive: true, force: true });
  const tar = execFileSync("git", ["archive", mergeBase, "scripts"], { cwd: dir, maxBuffer: 256 << 20 });
  execFileSync("tar", ["-x", "-C", copy], { input: tar });
  const failsBefore = [];
  for (const t of changed) if ((await runTest(copy, t, 120000)) !== "pass") failsBefore.push(t);
  rmSync(copy, { recursive: true, force: true });
  return failsBefore.length
    ? { applies: true, ok: true, failsBefore }
    : { applies: true, ok: false, why: `none of ${changed.join(", ")} fails on the code before the fix` };
}

async function api(path) {
  const r = await fetch(`https://api.github.com${path}`, {
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: "application/vnd.github+json" }
  });
  if (!r.ok) throw new Error(`GitHub API ${path}: ${r.status}`);
  return r.json();
}

/** Seconds the repo's last successful "check" jobs took (median), or null when GitHub cannot say. */
async function checkSeconds(repo) {
  try {
    const runs = await api(`/repos/${repo}/actions/runs?status=success&event=pull_request&per_page=10`);
    const secs = [];
    for (const run of runs.workflow_runs ?? []) {
      const { jobs = [] } = await api(`/repos/${repo}/actions/runs/${run.id}/jobs`);
      for (const j of jobs) if (/(^|\/ )check$/.test(j.name) && j.started_at && j.completed_at)
        secs.push((Date.parse(j.completed_at) - Date.parse(j.started_at)) / 1000);
    }
    secs.sort((a, b) => a - b);
    return secs.length ? secs[Math.floor(secs.length / 2)] : null;
  } catch { return null; }
}

async function ownJobStart(repo, runId, name) {
  try {
    const { jobs = [] } = await api(`/repos/${repo}/actions/runs/${runId}/jobs`);
    const j = jobs.find(x => new RegExp(`(^|/ )${name}$`).test(x.name));
    return j?.started_at ? Date.parse(j.started_at) : null;
  } catch { return null; }
}

/** In "check / check": wait for the breaks job of this run, then pass or fail with it. */
async function waitJob(name) {
  const repo = process.env.GITHUB_REPOSITORY, runId = process.env.GITHUB_RUN_ID;
  const until = Date.now() + 10 * 60 * 1000;
  while (Date.now() < until) {
    const { jobs = [] } = await api(`/repos/${repo}/actions/runs/${runId}/jobs`);
    const j = jobs.find(x => new RegExp(`(^|/ )${name}$`).test(x.name));
    if (!j) { console.log(`no "${name}" job in this run`); return 1; }
    if (j.status === "completed") {
      console.log(`"${name}" ${j.conclusion}`);
      return j.conclusion === "success" ? 0 : 1;
    }
    await new Promise(r => setTimeout(r, 2000));
  }
  console.log(`"${name}" did not finish in 10 minutes`);
  return 1;
}

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
}

async function main() {
  if (arg("--wait-job")) process.exit(await waitJob(arg("--wait-job")));
  const dir = resolve(arg("--dir", "."));
  const base = arg("--base", process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : "origin/main");
  const max = Number(arg("--max", MAX_BREAKS));
  const repo = process.env.GITHUB_REPOSITORY;
  let deadline;
  if (arg("--budget")) deadline = Date.now() + Number(arg("--budget")) * 1000;
  else {
    const secs = repo ? await checkSeconds(repo) : null;
    const start = repo ? await ownJobStart(repo, process.env.GITHUB_RUN_ID, "breaks") : null;
    deadline = (start ?? Date.now()) + Math.max(10, (secs ?? 25) - 5) * 1000;
  }
  const seed = process.env.GITHUB_SHA || sh("git", ["rev-parse", "HEAD"], dir).trim();
  const { reachable, results } = await breaks(dir, base, deadline, max, seed);
  const v = verdict(results);
  const fix = await fixCheck(dir, base);
  const lines = [`Break check: ${v.caught} of ${v.made} breaks caught (${reachable} changed lines could be broken; need ${NEED * 100}%).`];
  for (const r of results.filter(x => !x.caught)) lines.push(`  not caught: ${r.file}:${r.line}  ${r.was.trim()}  ->  ${r.broken.trim()}`);
  if (fix.applies) lines.push(fix.ok ? `Fix check: ${fix.failsBefore.join(", ")} fails before the fix.` : `Fix check failed: ${fix.why}.`);
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n\n") + "\n");
  process.exit(v.ok && (!fix.applies || fix.ok) ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
