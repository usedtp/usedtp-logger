import { esc } from "../util.mjs";
import { AUTO_DELAY_MS, CLIENT, FLAG_SCOPE, LOCK_MS, MODULE_ID, SUITE_TIMEOUT_MS, getLogger, isSandboxCard, notRunOf, passedCount, setting, runState, suites, sweepSandboxCards, wait } from "./env.mjs";
import { forget, forgetLock, remember, rememberLock } from "./recover.mjs";
import { TestContext, overrideDiceEntry } from "./kit.mjs";
import { RESULT_DIR, loadParts, saveResult, sweepRuns, watchRedWarnings } from "./results.mjs";
import { holdAwake, visibleTimeLimit, waitForStart, watchHidden } from "./gate.mjs";


export function registerSettings() {
  game.settings.register(MODULE_ID, "selfTestAuto", {
    name: "USEDTPLOG.selfTest.auto.name", hint: "USEDTPLOG.selfTest.auto.hint",
    scope: "world", config: true, type: Boolean, default: true
  });
  game.settings.register(MODULE_ID, "selfTestState", { scope: "world", config: false, type: Object, default: {} });
  game.settings.register(MODULE_ID, "selfTestLock", { scope: "world", config: false, type: Object, default: {} });
}

/** Register a module's live test suite. */
export function register(moduleId, suite, { title } = {}) {
  if (typeof suite !== "function") throw new Error(`${moduleId}: self-test suite must be a function`);
  suites.set(moduleId, { suite, title: title ?? game.modules?.get(moduleId)?.title ?? moduleId });
}

export const registeredSuites = () => [...suites.keys()];

export async function installedVersion(moduleId) {
  const loaded = game.modules?.get(moduleId)?.version ?? "?";
  try {
    const res = await fetch(`/modules/${moduleId}/module.json`, { cache: "no-store" });
    if (!res.ok) return loaded;
    return (await res.json())?.version ?? loaded;
  } catch (err) {
    return loaded;
  }
}

/* ---------- Result files (B57): read by Claude over SSH, so no screenshot is needed ---------- */
export function checkOnly(only) {
  if (only === undefined || only === null) return null;
  if (!Array.isArray(only) || !only.length || only.some(id => typeof id !== "string" || !id)) throw new Error("only must be a non-empty list of feature ids, such as [\"bar\"]");
  return [...only];
}

/**
 * `steps` is null (every step) or a list of step names, each alone or { name, upTo: true, feature? }. upTo for the whole
 * call makes every entry an upTo entry.
 */
export function checkSteps(steps, only, upTo) {
  if (steps === undefined || steps === null) return null;
  if (!only) throw new Error("steps needs only: the features that hold the steps");
  const list = Array.isArray(steps) ? steps.map(s => (typeof s === "string" ? { name: s } : s)) : [];
  if (!list.length || list.some(e => typeof e?.name !== "string" || !e.name)) throw new Error("steps must be a non-empty list of step names");
  return list.map(e => ({ name: e.name, upTo: !!(upTo || e.upTo), feature: e.feature ?? null }));
}

/** The asked list as kept in a part: two runs resume each other only when it is the same. */

/**
 * Run one suite now. Returns its summary, also saved to Data/usedtp-logs/selftest/.
 * A dry run passes { tag: "<short commit>" }: the file is named by the tag and marked "dry-run".
 * { only: ["<feature>"] } runs the setup steps and those features (t.feature); an id the suite never reaches fails the run.
 * { only, steps: ["<step name>"] } runs the setup steps and only those steps of those features; { upTo: true } (or
 * { name, upTo: true } for one entry) runs the feature from its start up to the named step. A name no step has fails.
 * { resume: true } skips a feature that already passed for this commit (dry run) or version, and first removes what a
 * lost run left in the world. { layout: true } asks the suite to run the steps a dry run normally leaves out.
 */
/** Suites change world documents and settings, so only a GM runs them (UL-13). */
export function requireGM() {
  if (!game.user?.isGM) throw new Error("only a GM can run self-tests");
}

export async function runSuite(moduleId, { tag, only, steps, upTo = false, resume = false, sha = null, layout = false, startTimeout, suiteTimeout = SUITE_TIMEOUT_MS } = {}) {
  requireGM();
  const entry = suites.get(moduleId);
  if (!entry) throw new Error(`no self-test registered for ${moduleId}`);
  const log = getLogger(moduleId);
  const loadedVersion = game.modules?.get(moduleId)?.version ?? "?";
  const version = await installedVersion(moduleId);
  // No run starts while Foundry is loading or its page is hidden (1.17.0): such a run fails for reasons that are not
  // the module's. It is reported as skipped, so it runs again on the next load.
  const notReady = await waitForStart(startTimeout === undefined ? {} : { timeout: startTimeout });
  if (notReady) {
    const summary = { moduleId, title: entry.title, version, loadedVersion, kind: tag ? "dry-run" : "installed", tag: tag ?? null, at: new Date().toISOString(),
      stepCount: 0, passed: 0, failed: 0, notRun: 0, notRunSteps: [], skipped: `not started: ${notReady}`, steps: [], redWarnings: [] };
    await log.warn("self-test not started", { moduleId, version, reason: notReady });
    return summary;
  }
  const wanted = checkOnly(only);
  const asked = checkSteps(steps, wanted, upTo);
  const t = new TestContext(moduleId, { layout: !!layout });
  t.only = wanted;
  t.stepList = asked;
  t.waiting = (asked ?? []).filter(e => e.upTo);
  const stepsNotFound = [];
  t.resume = !!resume;
  const kind = tag ? "dry-run" : "installed";
  t.parts = await loadParts({ moduleId, runId: t.runId, version, sha: tag ? sha ?? tag : null, kind, tag: tag ?? null });
  t.saved = { ...t.parts.parts };
  // Test cards go to the GM only. v14 may call the setting messageMode; older builds rollMode.
  const modeKey = ["messageMode", "rollMode"].find(k => game.settings.settings?.has?.(`core.${k}`));
  const rollMode = modeKey ? game.settings.get("core", modeKey) : null;
  // Only cards spoken by a sandbox actor are the run's: the GM may be posting real ones meanwhile (UL-3). A suite
  // that posts a card with no sandbox speaker passes it to t.track().
  const hook = Hooks.on("createChatMessage", m => {
    if (isSandboxCard(m)) t.messages.add(m.id);
  });
  const stampCard = Hooks.on("preCreateChatMessage", m => {
    if (isSandboxCard(m)) m.updateSource?.({ [`flags.${FLAG_SCOPE}.run`]: t.runId });
  });
  sweepSandboxCards();
  runState.activeSuites++;
  const watch = watchRedWarnings(() => t.current ?? null);
  t.hidden = watchHidden();
  const awake = holdAwake();
  const restoreDice = await overrideDiceEntry();
  // Noted before the change, so a tab closed mid-run gets the GM's own mode back on the next load (UL-10).
  const modeNoted = modeKey ? remember("core", modeKey, rollMode) : false;
  try {
    // v14 messageMode uses "gm"; the older rollMode used "gmroll".
    if (modeKey) await game.settings.set("core", modeKey, modeKey === "messageMode" ? "gm" : "gmroll");
    if (t.resume) await sweepRuns(t.runId);
    // A suite stuck outside its steps would hold the whole run and its whisper forever (1.17.1).
    // Only time with the page in view counts, so a GM who looks away does not fail the run (1.17.1).
    await visibleTimeLimit(Promise.resolve().then(() => entry.suite(t)), suiteTimeout,
      `the suite did not finish within ${Math.round(suiteTimeout / 60000)} minutes of the page being in view and was stopped`);
    for (const id of t.skipped ? [] : wanted ?? []) {
      if (!t.reached.has(id)) t.steps.push({ name: `unknown feature ${id}`, feature: null, pass: false, error: `the suite has no feature "${id}"; it has: ${[...t.reached].join(", ") || "none"}` });
    }
    for (const name of new Set(t.skipped ? [] : (asked ?? []).map(e => e.name))) {
      if (t.found.has(name)) continue;
      stepsNotFound.push(name);
      t.steps.push({ name: `step not found: ${name}`, feature: null, pass: false, error: `no step of ${wanted.join(", ")} is named "${name}"` });
    }
  } catch (err) {
    t.steps.push({ name: "suite setup", feature: null, pass: false, error: err?.message ?? String(err), stack: err?.stack });
  } finally {
    await t.cleanup();
    Hooks.off("createChatMessage", hook);
    Hooks.off("preCreateChatMessage", stampCard);
    // Cards that arrived while cleanup was already past its message step.
    await t.removeMessages();
    runState.activeSuites--;
    await restoreDice();
    if (modeKey) { try { await game.settings.set("core", modeKey, rollMode); if (modeNoted) forget("core", modeKey); } catch (err) { /* recover() puts it back on the next load */ } }
    watch.stop();
    t.hidden.stop();
    await awake.release();
  }
  const failed = t.steps.filter(s => s.pass === false);
  const notRunSteps = [...notRunOf(t.steps), ...t.resumedNotRun];
  const summary = {
    moduleId, title: entry.title, version, loadedVersion, kind, tag: tag ?? null, at: new Date().toISOString(),
    only: wanted, features: t.features, resumed: t.resumed, stepsNotFound, stepCount: t.steps.length, passed: passedCount(t.steps), failed: failed.length,
    notRun: notRunSteps.length, notRunSteps, skipped: t.skipped,
    steps: t.steps.map(({ stack, ...s }) => s), redWarnings: watch.reds,
    awake: awake.supported ? "screen kept on" : "screen not kept on: this browser has no wake lock", hiddenTimes: t.hidden.count
  };
  try { await saveResult(summary); } catch (err) { await log.error("self-test result not saved", err, { moduleId, version, tag }); }
  for (const s of failed) await log.error(`self-test failed: ${s.name}`, new Error(s.error), { version, step: s.name });
  await log.info(`self-test ${t.skipped ? "skipped" : failed.length ? "failed" : "passed"}`, summary);
  return summary;
}

/**
 * Run a suite `repeat` times back to back (1.17.0). A step whose result differs between the runs is flaky: it is
 * listed in `flaky` and counted as failed, so it is fixed before release. Returns the last run's summary with
 * `repeat`, `runs` (counts of each run) and `flaky`.
 */
export async function runRepeated(moduleId, { repeat = 1, ...options } = {}) {
  const times = Math.max(1, Math.min(5, Math.floor(Number(repeat) || 1)));
  const runs = [];
  for (let i = 0; i < times; i++) {
    const r = await runSuite(moduleId, options);
    runs.push(r);
    if (r.skipped) break;
  }
  const last = runs[runs.length - 1];
  if (times === 1 || last.skipped) return last;
  const flaky = flakySteps(runs);
  const extra = flaky.filter(f => last.steps.find(s => stepId(s) === f.id)?.pass !== false).length;
  const summary = { ...last, repeat: times, runs: runs.map(r => ({ passed: r.passed, failed: r.failed, notRun: r.notRun ?? 0 })), flaky, failed: last.failed + extra };
  try { await saveResult(summary); } catch (err) { await getLogger(moduleId).error("self-test result not saved", err, { moduleId }); }
  for (const f of flaky) await getLogger(moduleId).error(`self-test flaky: ${f.name}`, new Error(f.note), { version: last.version, step: f.name, results: f.results });
  return summary;
}

const stepId = s => `${s.feature ?? ""}\u0000${s.name}`;
const outcome = s => (!s ? "missing" : s.hidden ? "hidden" : s.blocked ? "blocked" : s.pass === true ? "pass" : s.pass === false ? "fail" : "not run");

/** Steps whose outcome is not the same in every run, with each run's outcome and the first error. */
export function flakySteps(runs) {
  const ids = [];
  for (const r of runs) for (const s of r.steps) if (!ids.includes(stepId(s))) ids.push(stepId(s));
  const out = [];
  for (const id of ids) {
    const found = runs.map(r => r.steps.find(s => stepId(s) === id));
    const results = found.map(outcome);
    // A run cut short by a hidden page says nothing about the step, so it is left out of the comparison.
    // A run blocked by an earlier reset failure says nothing about the step either: the reset failure is the fault.
    if (new Set(results.filter(x => x !== "hidden" && x !== "blocked")).size <= 1) continue;
    const first = found.find(Boolean);
    const error = found.find(s => s?.pass === false)?.error ?? null;
    // Why a run did not run it, so a guard that skipped one run can be told from a race (1.17.3).
    const skipped = found.find(s => s && s.pass == null && !s.hidden && !s.blocked)?.notRun ?? null;
    const passes = results.filter(x => x === "pass").length;
    out.push({ id, name: first.name, feature: first.feature ?? null, results,
      note: `passed ${passes} of ${runs.length} runs (${results.join(", ")})${error ? `; failure: ${error}` : ""}${skipped ? `; not run: ${skipped}` : ""}` });
  }
  return out;
}

/** Run every suite whose module version has not been tested yet (or all, with force). `repeat` runs each suite that many times. */
export async function runPending({ force = false, repeat = 1, modules = null } = {}) {
  // During a dry run the branch suite is registered under the module id: never store its result as the installed one.
  if (!game.user?.isGM) return [];
  if (runState.running || runState.dryRunning) {
    ui.notifications?.warn(game.i18n.localize("USEDTPLOG.selfTest.busy"));
    return [];
  }
  const state = foundry.utils.deepClone(setting("selfTestState", {}) ?? {});
  const ids = [...suites.keys()];
  const versions = await Promise.all(ids.map(id => installedVersion(id)));
  // `modules` (module ids) narrows the run, so a single suite's 3-run need not run every other suite again.
  const pending = ids.filter((id, i) => (force || state[id]?.version !== versions[i]) && (!modules || modules.includes(id)));
  if (!pending.length) return [];
  // Checked once for the batch, so a hidden page does not make every suite wait in turn (1.17.0).
  const notReady = await waitForStart();
  if (notReady) {
    ui.notifications?.warn(game.i18n.format("USEDTPLOG.selfTest.notStarted", { reason: notReady }));
    getLogger(MODULE_ID).warn("self-test run not started", { pending, reason: notReady });
    return [];
  }
  // Set before the claim, so a second call in this browser cannot release the lock under a run in progress.
  runState.running = true;
  const results = [];
  try {
    if (!(await claimRun())) {
      getLogger(MODULE_ID).warn("self-test run skipped: another browser holds the self-test lock", { pending, lock: setting("selfTestLock", {}) });
      ui.notifications?.warn(game.i18n.localize("USEDTPLOG.selfTest.locked"));
      return results;
    }
    ui.notifications?.info(game.i18n.format("USEDTPLOG.selfTest.running", { count: pending.length }));
    // What a stopped run left in the sandbox (its scene, actors, combat) goes first (1.17.1).
    try { await sweepRuns(null); } catch (err) { await getLogger(MODULE_ID).warn("self-test leftovers not swept", { error: err?.message }); }
    for (const id of pending) {
      // An error in one suite's run is that suite's result, never the end of the run: the whisper always comes (1.17.1).
      let r;
      try { r = await runRepeated(id, { repeat }); } catch (err) {
        await getLogger(id).error("self-test run stopped", err, { moduleId: id });
        r = { moduleId: id, title: suites.get(id)?.title ?? id, version: versions[ids.indexOf(id)], failed: 1, passed: 0, notRun: 0, skipped: null,
          crashed: true, steps: [{ name: "self-test run", pass: false, error: `the run stopped: ${err?.message ?? err}` }] };
      }
      results.push(r);
      if (r.crashed) continue;
      // A skipped suite is not marked as tested, so it runs again on the next load.
      if (!r.skipped) {
        // The failure and not-run lines are kept too, so a later whisper repeats them and one paste is enough (1.17.3).
        state[id] = { version: r.version, at: r.at, passed: r.passed, failed: r.failed, notRun: r.notRun, details: details(r) };
        await game.settings.set(MODULE_ID, "selfTestState", state);
      }
    }
    await whisperSummary(results, { tested: ids.filter(id => !pending.includes(id)).map(id => ({ moduleId: id, ...state[id] })), missing: unregistered() });
  } catch (err) {
    // Anything else that went wrong still reaches the GM, with what ran so far.
    await getLogger(MODULE_ID).error("self-test run stopped", err, { done: results.map(r => r.moduleId) });
    await whisperShort(results, err);
  } finally {
    await releaseRun();
    runState.running = false;
  }
  return results;
}

/** Only one browser runs the suites, even with two GM tabs open. */
export async function claimRun() {
  const lock = setting("selfTestLock", {}) ?? {};
  if (lock.client && lock.client !== CLIENT && Date.now() - (lock.at ?? 0) < 10 * 60 * 1000) return false;
  // Noted first, so a tab closed mid-run frees the lock on the next load instead of holding it 10 minutes (UL-10).
  rememberLock();
  await game.settings.set(MODULE_ID, "selfTestLock", { client: CLIENT, at: Date.now() });
  await wait(LOCK_MS);
  const won = (setting("selfTestLock", {}) ?? {}).client === CLIENT;
  if (!won) forgetLock();
  return won;
}

/** Free the lock after a run, so a reload soon afterwards can run again. Another browser's lock is left alone. */
export async function releaseRun() {
  if ((setting("selfTestLock", {}) ?? {}).client !== CLIENT) { forgetLock(); return; }
  try {
    await game.settings.set(MODULE_ID, "selfTestLock", {});
    forgetLock();
  } catch (err) {
    await getLogger(MODULE_ID).error("self-test lock not released", err);
  }
}


/** Failures and flaky steps listed per module in the whisper; the rest are in the result file. */
export const WHISPER_MAX_ROWS = 15;
/** Longest error text shown in the whisper. */
export const WHISPER_MAX_ERROR = 300;
const cut = (text, n = WHISPER_MAX_ERROR) => { const s = String(text ?? ""); return s.length > n ? `${s.slice(0, n)}...` : s; };

/** A short whisper (counts only) when the full one cannot be posted, or the run stopped. Never throws. */
export async function whisperShort(results, err = null) {
  const lines = results.map(r => `<li>${esc(r.title ?? r.moduleId)} ${esc(r.version ?? "?")}: ${counts(r)}</li>`).join("");
  const why = err ? `<p><b>The run stopped: ${esc(cut(err?.message ?? err))}</b></p>` : "";
  try {
    await ChatMessage.implementation.create({
      content: `<b>usedtp self-test</b>${why}<ul>${lines}</ul><p>Full results: Data/${RESULT_DIR}</p>`,
      whisper: game.users.filter(u => u.isGM).map(u => u.id), speaker: { alias: "usedtp self-test" }
    });
  } catch (e) {
    await getLogger(MODULE_ID).error("self-test whisper not posted", e);
    ui.notifications?.error(game.i18n.localize("USEDTPLOG.selfTest.noWhisper"));
  }
}

export const counts = r => `${r.passed} passed / ${r.failed} failed / ${r.notRun ?? 0} not run`;

/**
 * What the whisper lists under a module, as plain text: flaky steps and failures (at most WHISPER_MAX_ROWS, with how
 * many more) and the steps that did not run. Saved with the module's state, so a later whisper can repeat it (1.17.3).
 */
export function details(r) {
  const flakyIds = new Set((r.flaky ?? []).map(f => f.id));
  const all = [
    ...(r.flaky ?? []).map(f => ({ flaky: true, name: f.name, text: cut(f.note) })),
    ...(r.steps ?? []).filter(s => s.pass === false && !flakyIds.has(stepId(s))).map(s => ({ name: s.name, text: cut(s.error) }))
  ];
  // Not-run steps are kept whole (up to 100), so notRunList groups the blocked ones and counts the rest as it does live.
  const notRunSteps = (r.notRunSteps ?? []).slice(0, 100).map(s => ({ name: s.name, reason: cut(s.reason), ...(s.blocked ? { blocked: true } : {}) }));
  return { failures: all.slice(0, WHISPER_MAX_ROWS), more: Math.max(0, all.length - WHISPER_MAX_ROWS), notRunSteps };
}

/** The rows under a module's line, from details(). */
function detailRows(d, moduleId) {
  if (!d) return "";
  const fails = (d.failures ?? []).map(f => `<li>${f.flaky ? "<b>FLAKY</b> " : ""}${esc(f.name)}: ${esc(f.text)}</li>`).join("");
  const more = d.more ? `<li>and ${d.more} more (see Data/${RESULT_DIR}/${esc(moduleId)}-latest.json)</li>` : "";
  return fails + more + notRunList(d);
}

/** Each step that did not run, with why. */
export const notRunList = r => {
  const list = r.notRunSteps ?? [];
  const blocked = list.filter(s => s.blocked);
  const rows = list.filter(s => !s.blocked).map(s => `<li><b>NOT RUN</b> ${esc(s.name)}: ${esc(s.reason)}</li>`);
  // Steps blocked by one reset failure are one line: the failure itself is listed with the failures (1.17.2).
  if (blocked.length) rows.push(`<li><b>BLOCKED</b> ${blocked.length} step(s) not run: ${esc(blocked[0].reason)}</li>`);
  return rows.slice(0, WHISPER_MAX_ROWS).join("") + (rows.length > WHISPER_MAX_ROWS ? `<li>and ${rows.length - WHISPER_MAX_ROWS} more not run</li>` : "");
};

/**
 * Active modules that need usedtp Logger but registered no self-test this load (its ready hook threw, or it has none).
 * Listed so a module never just drops out of the whisper.
 */
export function unregistered() {
  const needsLogger = m => [...(m.relationships?.requires ?? [])].some(r => r?.id === MODULE_ID);
  const all = typeof game.modules?.values === "function" ? [...game.modules.values()] : [];
  return all.filter(m => m.active && m.id !== MODULE_ID && needsLogger(m) && !suites.has(m.id))
    .map(m => ({ moduleId: m.id, title: m.title ?? m.id, version: m.version ?? "?" }));
}

/**
 * One line for every module: the suites that ran now, the ones already tested at this version (with that result),
 * and active modules that registered none.
 */
export async function whisperSummary(results, { tested = [], missing = [] } = {}) {
  const ran = results.map(r => {
    const status = r.skipped ? `skipped (${esc(r.skipped)})` : r.failed ? `<b>${counts(r)}</b>` : counts(r);
    const rows = detailRows(details(r), r.moduleId);
    const runs = r.repeat ? ` (run ${r.repeat} times: ${r.runs.map(x => `${x.passed}/${x.failed}`).join(", ")} passed/failed)` : "";
    return { bad: !!r.failed, html: `<li>${esc(r.title)} ${esc(r.version)}: ${status}${runs}${rows ? `<ul>${rows}</ul>` : ""}</li>` };
  });
  const title = id => suites.get(id)?.title ?? game.modules?.get(id)?.title ?? id;
  // A module not run now repeats its last result with its failure and not-run lines, so the last whisper is the only
  // one to read (1.17.3). A state saved before 1.17.3 has counts only.
  const already = tested.map(r => {
    const rows = detailRows(r.details, r.moduleId);
    return { bad: !!r.failed, html: `<li>${esc(title(r.moduleId))} ${esc(r.version ?? "?")}: already tested at this version (${
      r.failed ? `<b>${counts(r)}</b>` : counts(r)}), not run again${rows ? `<ul>${rows}</ul>` : ""}</li>` };
  });
  const none = missing.map(m => ({ bad: true, html: `<li><b>${esc(m.title)} ${esc(m.version)}: no self-test registered this load</b> (its ready hook failed or it has none; see its log)</li>` }));
  // Modules with a failure come first, so the other modules' lines never push a failure out of sight.
  const lines = [...ran, ...already, ...none];
  const ordered = [...lines.filter(l => l.bad), ...lines.filter(l => !l.bad)].map(l => l.html).join("");
  try {
    await ChatMessage.implementation.create({
      content: `<b>usedtp self-test</b><ul>${ordered}</ul>`,
      whisper: game.users.filter(u => u.isGM).map(u => u.id),
      speaker: { alias: "usedtp self-test" }
    });
  } catch (err) {
    // Foundry can refuse a very long card: post the counts instead, so the GM always hears how the run went (1.17.1).
    await getLogger(MODULE_ID).error("self-test whisper refused, short one posted", err);
    await whisperShort(results);
  }
  const anyFailed = results.some(r => r.failed);
  ui.notifications?.[anyFailed ? "error" : "info"](game.i18n.localize(anyFailed ? "USEDTPLOG.selfTest.someFailed" : "USEDTPLOG.selfTest.allPassed"));
}

/* ---------- Shared dry run (B55): one call runs any module's self-test from a pushed commit ---------- */

/** What dryRun fetches and imports. Node tests replace these. */
export function scheduleAutoRun() {
  if (!game.user?.isActiveGM || !setting("selfTestAuto", true)) return;
  setTimeout(() => runPending().catch(err => getLogger(MODULE_ID).error("self-test run failed", err)), AUTO_DELAY_MS);
}

