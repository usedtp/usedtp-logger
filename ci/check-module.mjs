// Checks a usedtp module repo before merge: module.json fields, listed files, CHANGELOG entry, version order, the
// usedtp-logger minimum against the logger APIs the code calls, and the shipped adapter.
// Use: node ci/check-module.mjs [repo dir]   (exit 1 and one line per problem when something is wrong)
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const cmp = (a, b) => { const x = a.match(SEMVER).slice(1).map(Number), y = b.match(SEMVER).slice(1).map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

/** From this logger version on, an adopter's scripts/diag.mjs must be templates/diag.mjs with only its id and title set. */
export const ADAPTER_FROM = "1.9.0";
const TEMPLATE = fileURLToPath(new URL("../templates/diag.mjs", import.meta.url));
const ownLines = text => text.replace(/^const (MODULE_ID|TITLE) = .*$/gm, "const $1 = ?;").trim();

function checkAdapter(dir, m) {
  const req = (m.relationships?.requires ?? []).find(r => r.id === "usedtp-logger");
  const min = req?.compatibility?.minimum;
  if (!min || !SEMVER.test(min) || cmp(min, ADAPTER_FROM) < 0 || !existsSync(TEMPLATE)) return [];
  const file = join(dir, "scripts/diag.mjs");
  if (!existsSync(file)) return [];
  if (ownLines(readFileSync(file, "utf8")) === ownLines(readFileSync(TEMPLATE, "utf8"))) return [];
  return ["scripts/diag.mjs differs from usedtp-logger templates/diag.mjs; copy the template and change only MODULE_ID and TITLE"];
}

/**
 * Logger APIs and the logger version that added them. A module that calls one must require at least that version,
 * or an older logger passes Foundry's dependency check and fails at runtime (UL-12). Add a line when the API grows.
 */
export const LOGGER_API = [
  ["dryRunSetup()", "1.3.0", /\bdryRunSetup\s*\(/],
  ["t.feature()", "1.4.0", /\.feature\(\s*["'`]/],
  ["t.notRun()", "1.5.0", /\.notRun\(/],
  ["t.afterFeature", "1.5.0", /\.afterFeature\s*=/],
  ["UsedtpLogger.gm.register/request", "1.8.0", /\.gm\.(register|request)\(/],
  ["selfTest.isSandbox()", "1.8.1", /\.isSandbox\(/],
  ["forModule() (the shipped adapter)", "1.9.0", /\.forModule\b/],
  ["guard() options", "1.9.0", /\.guard\([^;]*?\{\s*(fallback|notify|rethrow)\s*:/s],
  ["t.find2024()", "1.16.0", /\.find2024\(/],
  ["UsedtpLogger.rules2024", "1.16.0", /\.rules2024\b/]
];

function sources(dir) {
  const out = [];
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.m?js$/.test(e.name)) out.push(readFileSync(p, "utf8"));
    }
  };
  if (existsSync(join(dir, "scripts"))) walk(join(dir, "scripts"));
  return out;
}

function checkLoggerMinimum(dir, m) {
  const req = (m.relationships?.requires ?? []).find(r => r.id === "usedtp-logger");
  if (!req) return [];
  const min = req.compatibility?.minimum ?? "0.0.0";
  if (!SEMVER.test(min)) return [`module.json usedtp-logger minimum "${min}" must look like 1.2.3`];
  const code = sources(dir).join("\n");
  const used = LOGGER_API.filter(([, , re]) => re.test(code));
  const need = used.reduce((v, [, since]) => (cmp(since, v) > 0 ? since : v), "0.0.0");
  if (cmp(need, min) <= 0) return [];
  const newer = used.filter(([, since]) => cmp(since, min) > 0).map(([name, since]) => `${name} (${since})`);
  return [`module.json requires usedtp-logger ${min} but the code uses ${newer.join(", ")}; set its minimum to ${need}`];
}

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
  errs.push(...checkAdapter(dir, m), ...checkLoggerMinimum(dir, m));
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
