// Break check and fix check for a usedtp module pull request.
//
// Break check: breaks the pull request's changed lines in scripts/ one at a time, picked at random, and reruns only
// the test files that load that script, stopping at the first failure. 9 in 10 of the breaks made must make a test
// fail. In CI it runs in the background of the check job beside the tests (--background) and is told to stop when
// the check's own steps end (--result), so no merge waits longer.
// Fix check: when the pull request's CHANGELOG adds a fix line, the tests it adds or changes must fail on the code
// before the fix and pass after it.
//
// Every fix line a pull request adds must end with "(why: <cause>)" from WHY.
// Nightly (--nightly 200): breaks lines changed in the last 4 weeks and keeps one issue listing those no test caught;
// a pull request that changes one of those files must catch the break of each listed line in it.
// Use: node ci/breakcheck.mjs [--dir repo] [--base origin/main] [--budget seconds] [--max 20]
//      node ci/breakcheck.mjs --nightly 200
//      node ci/breakcheck.mjs --background <state dir>   (start beside the tests; runs until --result)
//      node ci/breakcheck.mjs --result <state dir>       (stop the breaks, wait for the fix check, pass on the result)
import { readFileSync, writeFileSync, existsSync, readdirSync, cpSync, rmSync, mkdtempSync, mkdirSync, symlinkSync, appendFileSync } from "node:fs";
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

/** Pass or fail for the breaks made: none made passes; otherwise at least NEED caught, and every must-catch caught. */
export function verdict(results) {
  const made = results.length, caught = results.filter(r => r.caught).length;
  const mustMissed = results.filter(r => r.must && !r.caught).length;
  return { made, caught, mustMissed, ok: mustMissed === 0 && (made === 0 || caught / made >= NEED) };
}

/** True when the CHANGELOG diff adds a fix line under its top version. */
export function addsFix(changelogDiff) {
  return changelogDiff.split("\n").some(l => /^\+\s*-\s*(\*\*)?(Fix|Fixed)\b/i.test(l));
}

/**
 * Why the build got a fix wrong. Every fix line a pull request adds ends with "(why: <one of these>)", so the weekly
 * job can count fixes by cause and judge each process change by the cause it was meant to remove.
 */
export const WHY = [
  "no test checked it",
  "fixed elsewhere before",
  "same fault in several modules",
  "2024 rule misread",
  "2014 rule used",
  "hand-built test data",
  "documentation not read",
  "written nowhere"
];

/** Added fix lines with no "(why: ...)" naming one of WHY. */
export function untaggedFixes(changelogDiff) {
  return changelogDiff.split("\n")
    .filter(l => /^\+\s*-\s*(\*\*)?(Fix|Fixed)\b/i.test(l))
    .filter(l => { const m = l.match(/\(why: ([^)]+)\)/i); return !m || !WHY.includes(m[1].trim().toLowerCase()); })
    .map(l => l.slice(1).trim());
}

/** Title of the one issue the nightly job keeps up to date with breaks no test caught. */
export const MISSED_TITLE = "Breaks no test caught (nightly)";

/** The missed breaks listed in that issue's body: lines "- `file:line` `code`". */
export function parseMissed(body) {
  return [...String(body ?? "").matchAll(/^- `([^`:]+):(\d+)` `(.*)`$/gm)].map(m => ({ file: m[1], line: Number(m[2]), was: m[3] }));
}

/** The issue body for missed breaks. */
export function missedBody(results) {
  const missed = results.filter(r => !r.caught);
  return ["Lines the nightly job broke on purpose that no test noticed. A pull request that changes one of these files",
    "must add a test that catches the break of each listed line in it, or the break check fails.", "",
    ...missed.map(r => `- \`${r.file}:${r.line}\` \`${r.was.trim().replace(/`/g, "'")}\``)].join("\n");
}

const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 64 << 20 });

function runTest(cwd, file, timeoutMs, live = null) {
  return new Promise(res => {
    // A test runner started from inside another (as in this repo's own tests) reports to its parent and exits 0
    // whatever happens, unless NODE_TEST_CONTEXT is cleared.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const p = spawn(process.execPath, ["--test", "--test-reporter=dot", file], { cwd, env, stdio: "ignore" });
    let cut = false;
    const stop = () => { if (!cut) { cut = true; p.kill("SIGKILL"); res("timeout"); } };
    if (live) live.add(stop);
    const t = setTimeout(stop, timeoutMs);
    p.on("exit", code => { clearTimeout(t); live?.delete(stop); if (!cut) res(code === 0 ? "pass" : "fail"); });
  });
}

function copyRepo(dir) {
  const to = mkdtempSync(join(tmpdir(), "usedtp-break-"));
  cpSync(dir, to, { recursive: true, filter: s => !/(^|\/)(node_modules|\.git)(\/|$)/.test(relative(dir, s)) });
  if (existsSync(join(dir, "node_modules"))) symlinkSync(join(dir, "node_modules"), join(to, "node_modules"));
  return to;
}

/**
 * deadline: a time in ms, or a function that turns true when the time is up. A break still being tested then is cut
 * short and left out. workers: how many breaks run at once (default: one per CPU).
 */
export async function breaks(dir, base, deadline, max, seed, must = [], { workers: want = availableParallelism() } = {}) {
  const over = typeof deadline === "function" ? deadline : () => Date.now() >= deadline;
  const left = () => (typeof deadline === "function" ? 10 * 60 * 1000 : Math.max(1000, deadline - Date.now()));
  const live = new Set();
  const watch = setInterval(() => { if (over()) for (const stop of [...live]) stop(); }, 100);
  const diff = sh("git", ["diff", "-U0", `${base}...HEAD`, "--", "scripts"], dir);
  const tests = readdirSync(join(dir, "tests")).filter(f => f.endsWith(".test.mjs"))
    .map(f => ({ file: `tests/${f}`, text: readFileSync(join(dir, "tests", f), "utf8") }));
  const lines = changedLines(diff).flatMap(c => {
    const src = readFileSync(join(dir, c.file), "utf8").split("\n");
    const broken = breakLine(src[c.line - 1] ?? "");
    return broken === null ? [] : [{ ...c, was: src[c.line - 1], broken }];
  });
  // Lines the nightly job found unchecked, in files this pull request changes, come first and must all be caught.
  const changedFiles = new Set(changedLines(diff).map(l => l.file));
  const forced = must.filter(m => changedFiles.has(m.file)).flatMap(m => {
    const src = readFileSync(join(dir, m.file), "utf8").split("\n");
    const i = src.findIndex(l => l.trim() === m.was.trim());
    const broken = i < 0 ? null : breakLine(src[i]);
    return broken === null ? [] : [{ file: m.file, line: i + 1, was: src[i], broken, must: true }];
  });
  const key = l => `${l.file}:${l.line}`, seen = new Set(forced.map(key));
  const todo = [...forced, ...shuffle(lines.filter(l => !seen.has(key(l))), seed).slice(0, Math.max(0, max - forced.length))];
  const workers = Math.max(1, Math.min(want, todo.length));
  const copies = Array.from({ length: workers }, () => copyRepo(dir));
  const results = [];
  let next = 0;
  await Promise.all(copies.map(async copy => {
    while (next < todo.length && !over()) {
      const b = todo[next++];
      const path = join(copy, b.file), orig = readFileSync(path, "utf8"), src = orig.split("\n");
      src[b.line - 1] = b.broken;
      writeFileSync(path, src.join("\n"));
      let caught = false, finished = true;
      for (const t of testsFor(b.file, tests)) {
        if (over()) { finished = false; break; }
        const r = await runTest(copy, t, left(), live);
        if (r === "timeout") { finished = false; break; }
        if (r === "fail") { caught = true; break; }
      }
      writeFileSync(path, orig);
      // A break the time limit cut short is left out: it was neither caught nor missed.
      if (caught || finished) results.push({ ...b, caught });
    }
  }));
  clearInterval(watch);
  for (const c of copies) rmSync(c, { recursive: true, force: true });
  return { reachable: lines.length, results };
}

export async function fixCheck(dir, base) {
  const log = sh("git", ["diff", "-U0", `${base}...HEAD`, "--", "CHANGELOG.md"], dir);
  if (!addsFix(log)) return { applies: false };
  const untagged = untaggedFixes(log);
  if (untagged.length) return { applies: true, ok: false, why: `fix lines must end with "(why: ...)" naming one of: ${WHY.join("; ")}. Missing on: ${untagged.join(" | ")}` };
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

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
}

async function missedIssue(repo) {
  try {
    const list = await api(`/repos/${repo}/issues?state=open&per_page=100`);
    return list.find(i => i.title === MISSED_TITLE && !i.pull_request) ?? null;
  } catch { return null; }
}

async function writeIssue(repo, issue, body) {
  const method = issue ? "PATCH" : "POST";
  const path = issue ? `/repos/${repo}/issues/${issue.number}` : `/repos/${repo}/issues`;
  const r = await fetch(`https://api.github.com${path}`, {
    method, headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: "application/vnd.github+json" },
    body: JSON.stringify(issue ? { body, state: body.includes("- `") ? "open" : "closed" } : { title: MISSED_TITLE, body })
  });
  if (!r.ok) throw new Error(`GitHub API ${path}: ${r.status}`);
}

/** Nightly: break lines changed in the last 4 weeks that pull requests did not reach, and keep the issue current. */
async function nightly(dir, count) {
  const repo = process.env.GITHUB_REPOSITORY;
  const since = sh("git", ["rev-list", "-1", "--before=28.days", "HEAD"], dir).trim() || sh("git", ["rev-list", "--max-parents=0", "HEAD"], dir).trim().split("\n")[0];
  const { reachable, results } = await breaks(dir, since, Date.now() + 40 * 60 * 1000, count, new Date().toISOString().slice(0, 10));
  const v = verdict(results);
  console.log(`Nightly: ${v.caught} of ${v.made} breaks caught (${reachable} lines changed in 4 weeks could be broken).`);
  if (repo) {
    const issue = await missedIssue(repo);
    if (issue || results.some(r => !r.caught)) await writeIssue(repo, issue, missedBody(results));
  }
  return 0;
}

/** The break check and the fix check of a pull request: { code, lines }. */
export async function prCheck(dir, base, deadline, { max = MAX_BREAKS, seed, must = [], workers } = {}) {
  const [{ reachable, results }, fix] = await Promise.all([breaks(dir, base, deadline, max, seed, must, { workers }), fixCheck(dir, base)]);
  const v = verdict(results);
  const lines = [`Break check: ${v.caught} of ${v.made} breaks caught (${reachable} changed lines could be broken; need ${NEED * 100}%).`];
  for (const r of results.filter(x => !x.caught)) lines.push(`  not caught${r.must ? " (listed by the nightly job; must be caught)" : ""}: ${r.file}:${r.line}  ${r.was.trim()}  ->  ${r.broken.trim()}`);
  if (fix.applies) lines.push(fix.ok ? `Fix check: ${fix.failsBefore.join(", ")} fails before the fix.` : `Fix check failed: ${fix.why}.`);
  return { code: v.ok && (!fix.applies || fix.ok) ? 0 : 1, lines };
}

/** Background mode: run until <state>/stop exists, then write <state>/result.json. */
export async function background(dir, base, state, options = {}) {
  mkdirSync(state, { recursive: true });
  let out;
  try { out = await prCheck(dir, base, () => existsSync(join(state, "stop")), options); }
  catch (err) { out = { code: 1, lines: [`Break check stopped with an error: ${err?.stack ?? err}`] }; }
  writeFileSync(join(state, "result.json"), JSON.stringify(out));
  return out;
}

/** Tell the background run to stop and wait for its result (the fix check always finishes). */
export async function result(state, { wait = 10 * 60 * 1000 } = {}) {
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "stop"), "");
  const file = join(state, "result.json"), until = Date.now() + wait;
  while (!existsSync(file)) {
    if (Date.now() > until) return { code: 1, lines: [`Break check: no result in ${wait / 1000} s; it did not start or stopped without one.`] };
    await new Promise(r => setTimeout(r, 100));
  }
  return JSON.parse(readFileSync(file, "utf8"));
}

function report({ code, lines }) {
  console.log(lines.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n\n") + "\n");
  return code;
}

async function main() {
  if (arg("--nightly")) process.exit(await nightly(resolve(arg("--dir", ".")), Number(arg("--nightly"))));
  if (arg("--result")) process.exit(report(await result(resolve(arg("--result")))));
  const dir = resolve(arg("--dir", "."));
  const base = arg("--base", process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : "origin/main");
  const repo = process.env.GITHUB_REPOSITORY;
  const options = {
    max: Number(arg("--max", MAX_BREAKS)),
    seed: process.env.GITHUB_SHA || sh("git", ["rev-parse", "HEAD"], dir).trim(),
    must: repo ? parseMissed((await missedIssue(repo))?.body) : []
  };
  // Beside the tests, half the CPUs, so the tests keep theirs.
  if (arg("--background")) { await background(dir, base, resolve(arg("--background")), { ...options, workers: Math.max(1, Math.floor(availableParallelism() / 2)) }); process.exit(0); }
  process.exit(report(await prCheck(dir, base, Date.now() + Number(arg("--budget", 30)) * 1000, options)));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
