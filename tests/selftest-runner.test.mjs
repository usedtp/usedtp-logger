import { test } from "node:test";
import assert from "node:assert/strict";
import { uploads, store, whispers, flush, selfTest, logged, kit, names, timers, deleted } from "./helpers/selftest-env.mjs";

test("a passing and a failing step are recorded; the failure reaches usedtp Logger", async () => {
  selfTest.register("mod-a", async t => {
    await t.step("passes", async () => t.ok(true));
    await t.step("fails", async () => t.equal(1, 2, "one is two"));
  });
  const r = await selfTest.runSuite("mod-a");
  assert.equal(r.passed, 1);
  assert.equal(r.failed, 1);
  assert.match(r.steps[1].error, /one is two/);
  assert.ok(logged().some(e => e.module === "mod-a" && e.level === "error" && /self-test failed: fails/.test(e.msg)));
});

test("chat cards made by the suite are removed; restore steps run", async () => {
  let restored = false;
  selfTest.register("mod-b", async t => {
    t.restore.push(() => { restored = true; });
    const actor = await t.actor({ name: "Test Caster", type: "npc" });
    Hooks.call("createChatMessage", { id: "c1", author: { id: "gm1" }, speaker: { actor: actor.id } });
    await t.step("ok", async () => t.ok(true));
  });
  await selfTest.runSuite("mod-b");
  assert.ok(restored);
  assert.ok(deleted.includes("msg:c1"));
});

test("runPending runs each version once, whispers a summary, and skips are retried", async () => {
  let runs = 0;
  let skip = true;
  selfTest.register("mod-c", async t => { runs++; if (skip) return t.skip("not ready"); await t.step("ok", async () => t.ok(true)); });
  const first = await selfTest.runPending();
  assert.ok(first.some(r => r.moduleId === "mod-c" && r.skipped));
  assert.ok(whispers.length >= 1 && /usedtp self-test/.test(whispers.at(-1).content));
  skip = false;
  await selfTest.runPending();
  assert.equal(runs, 2, "skipped suite runs again");
  await selfTest.runPending();
  assert.equal(runs, 2, "same version is not run twice");
  assert.equal(store.get("usedtp-logger.selfTestState")["mod-c"].version, "1.0.0");
});

test("manual dice entry is off during the suite and restored after", async () => {
  game.settings.settings.set("physical-dice-rolls.manualRollMode", {});
  store.set("physical-dice-rolls.manualRollMode", 1);
  const realGet = game.modules.get;
  game.modules.get = id => id === "physical-dice-rolls" ? { active: true } : realGet(id);
  let during;
  selfTest.register("mod-e", async t => { during = store.get("physical-dice-rolls.manualRollMode"); await t.step("ok", async () => t.ok(true)); });
  await selfTest.runSuite("mod-e");
  game.modules.get = realGet;
  assert.equal(during, 0, "Never during the run");
  assert.equal(store.get("physical-dice-rolls.manualRollMode"), 1, "restored after");
});

test("another browser holding the lock stops this one", async () => {
  await game.settings.set("usedtp-logger", "selfTestLock", { client: "other", at: Date.now() });
  let ran = false;
  selfTest.register("mod-d", async () => { ran = true; });
  const r = await selfTest.runPending({ force: true });
  assert.equal(r.length, 0);
  assert.equal(ran, false);
});

test("the lock is released after a run, so a reload can run again; a skipped run is logged", async () => {
  await game.settings.set("usedtp-logger", "selfTestLock", {});
  selfTest.register("mod-f", async t => { await t.step("ok", async () => t.ok(true)); });
  await selfTest.runPending({ force: true });
  assert.deepEqual(store.get("usedtp-logger.selfTestLock"), {}, "released");

  // A new page load has a new client id. It must be able to claim straight away.
  const reloaded = await import("../scripts/selftest.mjs?reload");
  let ran = 0;
  reloaded.register("mod-f", async () => { ran++; });
  await reloaded.runPending({ force: true });
  assert.equal(ran, 1, "runs after a reload");

  const held = { client: "other", at: Date.now() };
  await game.settings.set("usedtp-logger", "selfTestLock", held);
  assert.equal((await selfTest.runPending({ force: true })).length, 0);
  assert.deepEqual(store.get("usedtp-logger.selfTestLock"), held, "another browser's lock is left alone");
  await flush();
  assert.ok(logged().some(e => e.level === "warn" && /self-test run skipped/.test(e.msg)), "warning logged");
});

test("a card about a sandbox actor that arrives after the suite ended is removed", async () => {
  let actorId;
  selfTest.register("mod-g", async t => {
    actorId = (await t.actor({ name: "Test Caster", type: "npc" })).id;
    await t.step("ok", async () => t.ok(true));
  });
  await selfTest.runSuite("mod-g");
  Hooks.call("createChatMessage", { id: "late1", author: { id: "gm1" }, speaker: { actor: actorId } });
  Hooks.call("createChatMessage", { id: "keep1", author: { id: "gm1" }, speaker: { actor: "someone-else" } });
  await new Promise(r => setImmediate(r));
  assert.ok(deleted.includes("msg:late1"), "late sandbox card removed");
  assert.ok(!deleted.includes("msg:keep1"), "other cards kept");
});

test("a card about a sandbox actor stays while the suite runs and is removed afterwards", async () => {
  let during;
  selfTest.register("mod-h", async t => {
    const actor = await t.actor({ name: "Test Caster", type: "npc" });
    Hooks.call("createChatMessage", { id: "usage1", author: { id: "gm1" }, speaker: { actor: actor.id } });
    Hooks.call("createChatMessage", { id: "other1", author: { id: "gm2" }, speaker: { actor: actor.id } });
    await new Promise(r => setImmediate(r));
    during = deleted.filter(d => d === "msg:usage1" || d === "msg:other1").length;
  });
  await selfTest.runSuite("mod-h");
  assert.equal(during, 0, "nothing removed during the run");
  assert.ok(deleted.includes("msg:usage1"), "removed afterwards");
  assert.ok(deleted.includes("msg:other1"), "another user's card about the actor removed afterwards");
});

/* ---- Shared test kit (B54): helpers modules used to copy between their test files. ---- */

test("each run writes a result file and a latest file to usedtp-logs/selftest", async () => {
  selfTest.register("mod-r", async t => {
    await t.step("passes", async () => t.ok(true));
    await t.step("fails", async () => t.equal(1, 2, "one is two"));
  });
  const before = uploads.length;
  const r = await selfTest.runSuite("mod-r");
  const files = uploads.slice(before).filter(u => u.dir === "usedtp-logs/selftest");
  const stamped = files.find(u => /^mod-r-1\.0\.0-\d{8}-\d{6}\.json$/.test(u.name));
  const latest = files.find(u => u.name === "mod-r-latest.json");
  assert.ok(stamped, `stamped result file written: ${JSON.stringify(files.map(f => f.name))}`);
  assert.ok(latest, `latest file written: ${JSON.stringify(files.map(f => f.name))}`);
  for (const f of [stamped, latest]) {
    assert.equal(f.body.moduleId, "mod-r");
    assert.equal(f.body.kind, "installed");
    assert.equal(f.body.version, "1.0.0");
    assert.equal(f.body.stepCount, 2);
    assert.equal(f.body.passed, 1);
    assert.equal(f.body.failed, 1);
    assert.deepEqual(f.body.steps.map(s => [s.name, s.pass]), [["passes", true], ["fails", false]]);
    assert.match(f.body.steps[1].error, /one is two/);
  }
  assert.equal(r.stepCount, 2);
});

test("a dry run tagged with a commit names the file by the tag and marks it dry-run", async () => {
  selfTest.register("mod-d", async t => { await t.step("passes", async () => t.ok(true)); });
  const before = uploads.length;
  const r = await selfTest.runSuite("mod-d", { tag: "abc1234" });
  const files = uploads.slice(before).filter(u => u.dir === "usedtp-logs/selftest");
  const stamped = files.find(u => /^mod-d-abc1234-\d{8}-\d{6}\.json$/.test(u.name));
  assert.ok(stamped, `tagged file written: ${JSON.stringify(files.map(f => f.name))}`);
  assert.equal(stamped.body.kind, "dry-run");
  assert.equal(stamped.body.tag, "abc1234");
  assert.ok(files.some(u => u.name === "mod-d-latest.json"), "latest written for a dry run too");
  assert.equal(r.kind, "dry-run");
});

test("red warnings during a run are recorded with the copy that raised them; none outside a run", async () => {
  selfTest.register("mod-w", async t => {
    await t.step("warns", async () => { ui.notifications.error("Token abc does not exist"); ui.notifications.info("plain info"); });
  });
  const r = await selfTest.runSuite("mod-w");
  assert.equal(r.redWarnings.length, 1, `one red warning: ${JSON.stringify(r.redWarnings)}`);
  assert.match(r.redWarnings[0].message, /does not exist/);
  assert.ok(r.redWarnings[0].source, `source traced: ${JSON.stringify(r.redWarnings[0])}`);
  ui.notifications.error("after the run");
  assert.equal(r.redWarnings.length, 1, "notify is restored after the run");
});

test("traceSource names the copy from the stack", () => {
  assert.equal(selfTest.traceSource("at x (blob:https://h/1234:10:2)\nat y (https://h/modules/mod-a/scripts/a.mjs:1:1)"), "branch");
  assert.equal(selfTest.traceSource("at x (https://cdn.jsdelivr.net/gh/usedtp/mod-a@abc/scripts/a.mjs:3:1)"), "branch");
  assert.equal(selfTest.traceSource("at x (https://h/modules/mod-a/scripts/a.mjs:1:1)"), "installed: mod-a");
  assert.equal(selfTest.traceSource("at x (https://h/systems/dnd5e/dnd5e.mjs:1:1)"), "other");
});

test("a failed result upload is logged and does not break the run", async () => {
  const fp = foundry.applications.apps.FilePicker.implementation;
  const orig = fp.upload;
  fp.upload = async (src, dir, file) => { if (dir === "usedtp-logs/selftest") throw new Error("disk full"); return orig(src, dir, file); };
  try {
    selfTest.register("mod-f", async t => { await t.step("passes", async () => t.ok(true)); });
    const r = await selfTest.runSuite("mod-f");
    assert.equal(r.passed, 1);
    await flush();
    assert.ok(logged().some(e => e.level === "error" && /self-test result not saved/.test(e.msg)), "upload failure reaches the logger");
  } finally { fp.upload = orig; }
});

test("after files are replaced on disk, a browser reload runs the suite for the version in the installed module.json", async () => {
  // Foundry keeps the manifest it read at world launch (game.modules says 1.0.0); the file on disk says 1.0.1.
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, opts) => {
    asked.push({ url: String(url), cache: opts?.cache });
    if (String(url) === "/modules/mod-v/module.json") return { ok: true, json: async () => ({ id: "mod-v", version: "1.0.1" }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  try {
    await game.settings.set("usedtp-logger", "selfTestLock", {});
    let runs = 0;
    selfTest.register("mod-v", async t => { runs++; await t.step("ok", async () => t.ok(true)); });
    const state = structuredClone(store.get("usedtp-logger.selfTestState") ?? {});
    state["mod-v"] = { version: "1.0.0" };
    store.set("usedtp-logger.selfTestState", state);
    const out = await selfTest.runPending();
    const r = out.find(x => x.moduleId === "mod-v");
    assert.equal(runs, 1, `suite ran for the new file version; fetches: ${JSON.stringify(asked)}`);
    assert.equal(r.version, "1.0.1", "result carries the installed file's version");
    assert.equal(r.loadedVersion, "1.0.0", "result also says which manifest the world loaded");
    assert.equal(store.get("usedtp-logger.selfTestState")["mod-v"].version, "1.0.1");
    assert.ok(asked.some(a => a.url === "/modules/mod-v/module.json" && a.cache === "no-store"), "read without the browser cache");
    await selfTest.runPending();
    assert.equal(runs, 1, "same file version is not run twice");
  } finally { globalThis.fetch = realFetch; }
});

test("when the module.json file cannot be read, the loaded version is used", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("offline"); };
  try {
    assert.equal(await selfTest.installedVersion("mod-a"), "2.0.0");
  } finally { globalThis.fetch = realFetch; }
});

/* ---------- Shared dry run (B55) ---------- */

test("withTimeout returns the value and clears its timer", async () => {
  const before = timers();
  const v = await selfTest.withTimeout(Promise.resolve(7), 60000, "never");
  assert.equal(v, 7);
  assert.equal(timers(), before, `timers before ${before}, after ${timers()}`);
});

test("withTimeout rejects with its message when the promise is too slow", async () => {
  const before = timers();
  await assert.rejects(selfTest.withTimeout(new Promise(r => setTimeout(r, 200)), 5, "too slow"), /too slow/);
  await new Promise(r => setTimeout(r, 250));
  assert.equal(timers(), before, `timers before ${before}, after ${timers()}`);
});

test("a step leaves no timer behind", async () => {
  let before = -1; let after = -1;
  selfTest.register("mod-timer", async t => {
    before = timers();
    await t.step("quick", async () => t.ok(true));
    after = timers();
  });
  const r = await selfTest.runSuite("mod-timer");
  assert.equal(r.passed, 1);
  assert.equal(after, before, `timers before ${before}, after ${after}`);
});

test("the whisper has a line for every module: ran now, already tested at this version, and none registered", async () => {
  const realModules = game.modules;
  const loggerDep = { requires: new Set([{ id: "usedtp-logger", type: "module" }]) };
  const mods = new Map([
    ["mod-ran", { id: "mod-ran", active: true, version: "1.0.0", title: "Mod Ran", relationships: loggerDep }],
    ["mod-quiet", { id: "mod-quiet", active: true, version: "2.0.0", title: "Mod Quiet", relationships: loggerDep }],
    ["mod-broken", { id: "mod-broken", active: true, version: "3.0.0", title: "Mod Broken", relationships: loggerDep }],
    ["mod-other", { id: "mod-other", active: true, version: "1.0.0", title: "Not ours", relationships: { requires: new Set() } }]
  ]);
  game.modules = { get: id => mods.get(id) ?? realModules.get(id), values: () => mods.values() };
  try {
    selfTest.register("mod-quiet", async t => { await t.step("ok", async () => t.ok(true)); });
    await selfTest.runPending();
    selfTest.register("mod-ran", async t => { await t.step("ok", async () => t.ok(true)); });
    await selfTest.runPending();
    const text = whispers.at(-1).content;
    assert.match(text, /Mod Ran [^:]*: 1 passed/, text);
    assert.match(text, /Mod Quiet [^:]*: already tested at this version \(1 passed \/ 0 failed \/ 0 not run\), not run again/, text);
    assert.match(text, /Mod Broken 3\.0\.0: no self-test registered this load/, text);
    assert.doesNotMatch(text, /Not ours/, "a module that does not need usedtp Logger is left out");
  } finally { game.modules = realModules; }
});
