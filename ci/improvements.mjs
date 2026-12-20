// Every change to these checks has a target, judged 2 weeks after it starts; a change that misses gets a revert.
// improvements.json (this repo's root) lists the changes: what changed, its merge commit, what it should move,
// the value per week before, the target, and the dates. At most 5 may be open at once; a sixth waits.
//   node ci/improvements.mjs --check      the file is valid and at most 5 changes are open (CI step "improvements")
//   node ci/improvements.mjs --judge      (weekly workflow) measure each due change from the module repos'
//                                         public changelogs, releases and test-quality baselines; open a revert pull
//                                         request for each miss and one pull request recording the results
// Measures: "fixes" (fix lines released per week), "fixes:<why>" (those with that cause, ci/breakcheck.mjs WHY),
// "releases" (releases per week), "quality:<kind>" (sum of that test-quality count across the repos).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WHY } from "./breakcheck.mjs";
import { KINDS } from "./test-quality.mjs";

export const FILE = "improvements.json";
export const MAX_OPEN = 5;
export const JUDGE_DAYS = 14;
const DAY = 86400000;

/** Problems with the file: fields, measures, dates, and more than MAX_OPEN open changes. */
export function validate(data) {
  const bad = [];
  if (!Array.isArray(data?.repos) || !data.repos.length) bad.push("repos: list the module repos to measure");
  const changes = Array.isArray(data?.changes) ? data.changes : (bad.push("changes: must be a list"), []);
  for (const c of changes) {
    const at = `change "${c.id ?? "?"}"`;
    for (const f of ["id", "what", "commit", "measure", "before", "target", "better", "since", "judge", "status"])
      if (c[f] === undefined || c[f] === "") bad.push(`${at}: ${f} is missing`);
    if (c.measure && !validMeasure(c.measure)) bad.push(`${at}: measure "${c.measure}" is not fixes, fixes:<why>, releases or quality:<kind>`);
    if (c.better && !["down", "up"].includes(c.better)) bad.push(`${at}: better must be "down" or "up"`);
    if (c.status && !["open", "met", "missed"].includes(c.status)) bad.push(`${at}: status must be open, met or missed`);
    if (c.since && c.judge && Date.parse(c.judge) - Date.parse(c.since) !== JUDGE_DAYS * DAY) bad.push(`${at}: judge must be ${JUDGE_DAYS} days after since`);
  }
  const open = changes.filter(c => c.status === "open").length;
  if (open > MAX_OPEN) bad.push(`${open} changes are open; at most ${MAX_OPEN}. Wait until one is judged`);
  return bad;
}

export function validMeasure(m) {
  if (m === "fixes" || m === "releases") return true;
  const [kind, arg] = m.split(/:(.+)/);
  return (kind === "fixes" && WHY.includes(arg)) || (kind === "quality" && arg in KINDS);
}

/** Fix lines per version from a CHANGELOG: { "1.2.0": ["- Fix: ... (why: ...)"] }. */
export function fixesByVersion(changelog) {
  const out = {};
  let v = null;
  for (const l of changelog.split("\n")) {
    const h = l.match(/^## \[?(\d+\.\d+\.\d+)\]?/);
    if (h) { v = h[1]; out[v] = []; continue; }
    if (v && /^\s*-\s*(\*\*)?(Fix|Fixed)\b/i.test(l)) out[v].push(l.trim());
  }
  return out;
}

/** Value per week of a measure over [from, to), from releases [{ repo, version, at }], changelogs and baselines. */
export function measure(m, { releases, changelogs, baselines }, from, to) {
  const weeks = (to - from) / (7 * DAY);
  const inWindow = releases.filter(r => r.at >= from && r.at < to);
  if (m === "releases") return inWindow.length / weeks;
  if (m.startsWith("quality:")) {
    const kind = m.slice(8);
    return Object.values(baselines).reduce((n, b) => n + (b?.[kind] ?? 0), 0);
  }
  const why = m.startsWith("fixes:") ? m.slice(6) : null;
  let n = 0;
  for (const r of inWindow) for (const line of fixesByVersion(changelogs[r.repo] ?? "")[r.version] ?? [])
    if (!why || new RegExp(`\\(why: ${why.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)`, "i").test(line)) n++;
  return n / weeks;
}

/** Each due open change with its value and verdict. */
export function judge(data, sources, now) {
  return data.changes
    .filter(c => c.status === "open" && Date.parse(c.judge) <= now)
    .map(c => {
      const value = measure(c.measure, sources, Date.parse(c.since), Date.parse(c.judge));
      const met = c.better === "down" ? value <= c.target : value >= c.target;
      return { ...c, value: Math.round(value * 100) / 100, met };
    });
}

async function get(path, raw = false) {
  const r = await fetch(`https://api.github.com${path}`, {
    headers: { ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}), accept: raw ? "application/vnd.github.raw" : "application/vnd.github+json" }
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub API ${path}: ${r.status}`);
  return raw ? r.text() : r.json();
}

/** Releases, changelogs and test-quality baselines of the module repos, read from GitHub (all public). */
export async function sources(repos) {
  const releases = [], changelogs = {}, baselines = {};
  for (const repo of repos) {
    for (const r of (await get(`/repos/${repo}/releases?per_page=100`)) ?? [])
      releases.push({ repo, version: r.tag_name.replace(/^v/, ""), at: Date.parse(r.published_at) });
    changelogs[repo] = (await get(`/repos/${repo}/contents/CHANGELOG.md`, true)) ?? "";
    const b = await get(`/repos/${repo}/contents/test-quality-baseline.json`, true);
    baselines[repo] = b ? JSON.parse(b) : null;
  }
  return { releases, changelogs, baselines };
}

const git = (dir, ...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });

async function pull(repo, head, title, body) {
  const r = await fetch(`https://api.github.com/repos/${repo}/pulls`, {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: "application/vnd.github+json" },
    body: JSON.stringify({ title, head, base: "main", body })
  });
  if (!r.ok) throw new Error(`open pull request ${head}: ${r.status}`);
}

/** Weekly: judge due changes, open a revert pull request per miss and one pull request recording the results. */
async function weekly(dir) {
  const path = join(dir, FILE), data = JSON.parse(readFileSync(path, "utf8"));
  const results = judge(data, await sources(data.repos), Date.now());
  if (!results.length) { console.log("No change is due."); return 0; }
  const repo = process.env.GITHUB_REPOSITORY, day = new Date().toISOString().slice(0, 10);
  git(dir, "config", "user.name", "github-actions[bot]");
  git(dir, "config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com");
  for (const r of results.filter(x => !x.met)) {
    const branch = `revert-${r.id}-${day}`;
    git(dir, "checkout", "-q", "-B", branch, "origin/main");
    const parents = git(dir, "rev-list", "--parents", "-n", "1", r.commit).trim().split(" ").length - 1;
    git(dir, "revert", "--no-edit", ...(parents > 1 ? ["-m", "1"] : []), r.commit);
    git(dir, "push", "-q", "origin", branch);
    await pull(repo, branch, `Revert "${r.what}": missed its target`,
      `${r.what} was to move ${r.measure} ${r.better} from ${r.before} to ${r.target} a week by ${r.judge}. It measured ${r.value}. This reverts ${r.commit}. Its checks start when someone pushes to this branch.`);
  }
  git(dir, "checkout", "-q", "-B", `judged-${day}`, "origin/main");
  for (const r of results) Object.assign(data.changes.find(c => c.id === r.id), { status: r.met ? "met" : "missed", measured: r.value });
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
  git(dir, "commit", "-qam", `Judged ${results.length} process change(s)`);
  git(dir, "push", "-q", "origin", `judged-${day}`);
  await pull(repo, `judged-${day}`, `Judged process changes ${day}`,
    results.map(r => `- ${r.what}: ${r.measure} ${r.value} a week against a target of ${r.target} (${r.met ? "met" : "missed, revert opened"})`).join("\n"));
  return 0;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const dir = resolve(process.argv.find((a, i) => i > 1 && !a.startsWith("--")) ?? ".");
  if (process.argv.includes("--judge")) weekly(dir).then(c => process.exit(c), e => { console.log(e.message); process.exit(1); });
  else {
    const path = join(dir, FILE);
    if (!existsSync(path)) { console.log(`off: no ${FILE}`); process.exit(0); }
    const bad = validate(JSON.parse(readFileSync(path, "utf8")));
    for (const b of bad) console.log(b);
    process.exit(bad.length ? 1 : 0);
  }
}
