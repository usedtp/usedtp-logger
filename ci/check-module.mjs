// Checks a usedtp module repo before merge: module.json fields, listed files, CHANGELOG entry, version order.
// Use: node ci/check-module.mjs [repo dir]   (exit 1 and one line per problem when something is wrong)
import { readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const cmp = (a, b) => { const x = a.match(SEMVER).slice(1).map(Number), y = b.match(SEMVER).slice(1).map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

export function checkModule(dir, { tags } = {}) {
  const errs = [];
  let m;
  try { m = JSON.parse(readFileSync(join(dir, "module.json"), "utf8")); }
  catch (err) { return [`module.json: ${err.message}`]; }
  if (typeof m.id !== "string" || !/^[a-z0-9][a-z0-9_-]*$/.test(m.id)) errs.push(`module.json id "${m.id}" must be lower case letters, digits, - or _`);
  if (!m.title) errs.push("module.json has no title");
  const versionOk = typeof m.version === "string" && SEMVER.test(m.version);
  if (!versionOk) errs.push(`module.json version "${m.version}" must look like 1.2.3`);
  if (!m.compatibility?.minimum) errs.push("module.json has no compatibility.minimum");
  if (!m.compatibility?.verified) errs.push("module.json has no compatibility.verified");
  const paths = [...(m.esmodules ?? []), ...(m.scripts ?? []), ...(m.styles ?? []), ...(m.languages ?? []).map(l => l.path)];
  for (const p of paths) if (!p || !existsSync(join(dir, p))) errs.push(`module.json lists ${p}, which does not exist`);
  (m.relationships?.requires ?? []).forEach((r, i) => {
    if (!r.id) errs.push(`module.json relationships.requires[${i}].id is missing`);
    if (r.type === "module" && !r.manifest) errs.push(`module.json relationships.requires[${i}].manifest is missing`);
  });
  if (versionOk) {
    const log = existsSync(join(dir, "CHANGELOG.md")) ? readFileSync(join(dir, "CHANGELOG.md"), "utf8") : null;
    if (log === null) errs.push("CHANGELOG.md is missing");
    else if (!new RegExp(`^## \\[?${m.version.replace(/\./g, "\\.")}\\]?(\\s|$)`, "m").test(log)) errs.push(`CHANGELOG.md has no "## ${m.version}" heading`);
    const newest = (tags ?? []).filter(t => SEMVER.test(t)).sort(cmp).pop();
    if (newest && cmp(m.version, newest) < 0) errs.push(`version ${m.version} is below the newest release ${newest}`);
  }
  return errs;
}

function gitTags(dir) {
  try { return execFileSync("git", ["-C", dir, "tag", "--list"], { encoding: "utf8" }).split("\n").filter(Boolean); }
  catch { return []; }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const dir = resolve(process.argv[2] ?? ".");
  const errs = checkModule(dir, { tags: gitTags(dir) });
  for (const e of errs) console.log(`FAIL ${e}`);
  console.log(errs.length ? `FAILED: ${errs.length} problem(s)` : "ok: module.json and CHANGELOG.md");
  process.exit(errs.length ? 1 : 0);
}
