import { esc } from "../util.mjs";
import { keepRegistrations } from "../gm-request.mjs";
import { MODULE_ID, getLogger, runState, suites } from "./env.mjs";
import { kitSuite } from "./kit-suite.mjs";
import { saveResult } from "./results.mjs";
import { checkOnly, checkSteps, counts, notRunList, register, requireGM, runSuite } from "./runner.mjs";

export const dryRunDeps = {
  fetch: (url, options) => globalThis.fetch(url, options),
  async importModule(url, { source } = {}) {
    if (source === undefined) return import(url);
    const blob = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    try { return await import(blob); } finally { URL.revokeObjectURL(blob); }
  }
};

export async function fetchBranch(url, { optional = false, as = "json" } = {}) {
  const res = await dryRunDeps.fetch(url, { cache: "no-store" });
  if (!res?.ok) {
    if (optional) return null;
    throw new Error(`${url}: HTTP ${res?.status ?? "?"}`);
  }
  return as === "text" ? res.text() : res.json();
}

/** Flat "A.b.c" keys of a lang file, nested or dotted. */
export function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

/** Put a branch lang file over the loaded strings. Returns a function that puts every changed string back. */
export function mergeLang(lang) {
  const root = game.i18n?.translations;
  if (!root || !lang) return () => {};
  const undo = [];
  for (const [path, value] of Object.entries(flatten(lang))) {
    const parts = path.split(".");
    const last = parts.pop();
    let node = root;
    for (const p of parts) {
      if (node[p] === undefined) {
        // A group the loaded strings do not have: removed again on undo.
        const parent = node;
        parent[p] = {};
        undo.push(() => { delete parent[p]; });
      }
      node = node[p];
      if (!node || typeof node !== "object") break;
    }
    if (!node || typeof node !== "object") continue;
    const had = Object.prototype.hasOwnProperty.call(node, last);
    const before = node[last];
    node[last] = value;
    undo.push(() => { if (had) node[last] = before; else delete node[last]; });
  }
  return () => { for (const fn of undo.reverse()) fn(); };
}

/** Where the installed core.mjs is, so the logger's own branch runner shares one log and one logger registry. */
export function installedCoreUrl() {
  // Installed copy: core.mjs is one folder up. A copy loaded from a blob or from jsDelivr (a branch) must still
  // point at the installed core, so the branch runner shares one log and one logger registry.
  const origin = globalThis.location?.origin;
  if (/^file:/.test(import.meta.url) || (origin && import.meta.url.startsWith(`${origin}/`))) return new URL("../core.mjs", import.meta.url).href;
  return `${globalThis.location?.origin ?? ""}/modules/${MODULE_ID}/scripts/core.mjs`;
}

/** Load the branch's scripts/selftest.mjs. Other modules import straight from the commit; the logger shares the installed core. */
export async function importBranch(base, moduleId) {
  const url = `${base}scripts/selftest.mjs`;
  if (moduleId !== MODULE_ID) return dryRunDeps.importModule(url);
  const core = installedCoreUrl();
  const source = (await fetchBranch(url, { as: "text" })).replace(/(\bfrom\s*|\bimport\s*\(\s*)(["'])\.\/([^"']+)\2/g,
    (m, pre, q, file) => `${pre}${q}${file === "core.mjs" ? core : `${base}scripts/${file}`}${q}`);
  return dryRunDeps.importModule(url, { source });
}

export async function whisperDryRun(r) {
  const resumed = r.resumed?.length ? `, resumed ${esc(r.resumed.join(", "))}` : "";
  const head = `${esc(r.title)} dry run (${esc(r.tag)}${r.only ? `, only ${esc(r.only.join(", "))}` : ""}${resumed}): ${counts(r)}${r.skipped ? `, skipped (${esc(r.skipped)})` : ""}`;
  const fails = (r.steps ?? []).filter(s => s.pass === false).map(s => `<li><b>FAIL</b> ${esc(s.name)}: ${esc(s.error)}</li>`).join("");
  const reds = (r.redWarnings ?? []).map(w => {
    const rows = (w.deletes ?? []).map(d => `<li>${esc(d.type)} ${esc(d.name)} | step: ${esc(d.step)} | ${esc(d.source)}</li>`).join("");
    return `<li>${esc(w.message)} | ${esc(w.source)} | step: ${esc(w.step)}${rows ? `<ul>${rows}</ul>` : ""}</li>`;
  }).join("");
  await ChatMessage.implementation.create({
    content: `<b>${head}</b><ul>${fails}${notRunList(r)}</ul><b>Red warnings: ${(r.redWarnings ?? []).length}</b><ul>${reds}</ul>`,
    whisper: [game.user.id],
    speaker: { alias: "usedtp dry run" }
  });
}

/**
 * Dry-run a module's self-test from a pushed commit, before it is installed:
 *   UsedtpLogger.selfTest.dryRun({ repo: "flight-plan", sha: "<full commit>" })
 *   UsedtpLogger.selfTest.dryRun({ repo: "flight-plan", sha: "<full commit>", only: ["walls"] })  // one feature
 *   UsedtpLogger.selfTest.dryRun({ repo: "flight-plan", sha: "<full commit>", resume: true })     // skip what passed
 *   UsedtpLogger.selfTest.dryRun({ repo: "flight-plan", sha: "<full commit>", only: ["walls"], steps: ["<step name>"] })
 * Loads github.com/<owner>/<repo> at that commit (jsDelivr), merges its English lang file, calls dryRunSetup()
 * exported by its scripts/selftest.mjs, runs the suite tagged with the short commit (result file
 * <id>-<sha7>-<time>.json), traces red warnings to the copy that raised them, whispers the result to this GM,
 * then puts back the installed suite and strings. dryRunSetup() returns { suite, title?, runner?, cleanup? }.
 * Hooks a branch registers in dryRunSetup stay until the page reloads; its GM requests are swapped back to the installed copy's.
 */
export async function dryRun({ repo, sha, owner = "usedtp", only, steps, upTo = false, resume = false, layout = false } = {}) {
  requireGM();
  // Only usedtp code runs here: the branch's scripts run with this GM's rights (UL-13).
  if (owner !== "usedtp") throw new Error(`dryRun only loads github.com/usedtp repositories, not ${owner}`);
  if (!repo || !/^[\w.-]+$/.test(String(repo))) throw new Error("dryRun needs { repo }: the GitHub repository name");
  if (!/^[0-9a-f]{40}$/.test(String(sha ?? ""))) throw new Error("dryRun needs { sha }: the full 40-character commit");
  const wanted = checkOnly(only);
  checkSteps(steps, wanted, upTo);
  if (runState.dryRunning || runState.running) {
    ui.notifications?.warn(game.i18n.localize("USEDTPLOG.selfTest.dryRunBusy"));
    return null;
  }
  runState.dryRunning = true;
  const tag = sha.slice(0, 7);
  const base = `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${sha}/`;
  let moduleId = repo;
  let title = repo;
  let setup = null;
  let restoreSuite = null;
  let undoLang = () => {};
  let restoreRequests = () => {};
  let result;
  try {
    const manifest = await fetchBranch(`${base}module.json`);
    moduleId = manifest?.id ?? repo;
    title = manifest?.title ?? moduleId;
    if (!game.modules?.get(moduleId)) throw new Error(`${moduleId} is not installed in this world`);
    if (moduleId !== repo && manifest?.url !== `https://github.com/usedtp/${repo}`)
      throw new Error(`${repo}@${tag}: module.json id ${moduleId} is not this repo's, and its url is not https://github.com/usedtp/${repo}`);
    const langPath = manifest?.languages?.find(l => l.lang === "en")?.path ?? "lang/en.json";
    undoLang = mergeLang(await fetchBranch(base + langPath, { optional: true }));
    // The branch copy's GM requests replace the installed copy's while it runs; the installed ones come back after.
    restoreRequests = keepRegistrations(moduleId);
    const mod = await importBranch(base, moduleId);
    if (typeof mod?.dryRunSetup !== "function") throw new Error(`${repo}@${tag}: scripts/selftest.mjs exports no dryRunSetup()`);
    setup = (await mod.dryRunSetup({ base, sha, tag })) ?? {};
    if (typeof setup.suite !== "function") throw new Error(`${repo}@${tag}: dryRunSetup() returned no suite`);
    const runner = setup.runner ?? { register, runSuite };
    if (!setup.runner) {
      const before = suites.get(moduleId);
      restoreSuite = () => { if (before) suites.set(moduleId, before); else suites.delete(moduleId); };
    }
    runner.register(moduleId, setup.suite, { title: setup.title ?? title });
    ui.notifications?.info(game.i18n.format("USEDTPLOG.selfTest.dryRunStarted", { title, tag }));
    result = await runner.runSuite(moduleId, { tag, sha, only: wanted, steps, upTo: !!upTo, resume: !!resume, layout: !!layout });
  } catch (err) {
    await getLogger(MODULE_ID).error(`dry run did not start: ${repo}@${tag}`, err, { repo, sha });
    result = {
      moduleId, title, version: null, kind: "dry-run", tag, at: new Date().toISOString(), only: wanted, features: [], resumed: [], stepsNotFound: [], stepCount: 1, passed: 0, failed: 1, notRun: 0, notRunSteps: [], skipped: null,
      steps: [{ name: "dry run setup", pass: false, error: err?.message ?? String(err) }], redWarnings: []
    };
    try { await saveResult(result); } catch (e) { await getLogger(MODULE_ID).error("dry run result not saved", e, { repo, tag }); }
  } finally {
    restoreSuite?.();
    try { await setup?.cleanup?.(); } catch (err) { await getLogger(MODULE_ID).warn("dry run cleanup failed", { repo, error: err?.message }); }
    undoLang();
    restoreRequests();
    runState.dryRunning = false;
  }
  await whisperDryRun(result);
  return result;
}

/** How the shared dry run runs this repo: the branch's own runner runs the kit suite, so the runner is tested too. */
export function dryRunSetup() {
  return { suite: kitSuite, title: "usedtp Logger", runner: { register, runSuite } };
}

/**
 * usedtp Logger's own live suite: the shared test kit against real Foundry and dnd5e documents.
 * Each check has a matching "it did happen" check on the same field.
 */
