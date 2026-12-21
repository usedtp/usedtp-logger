// Contract tests (testing fix 2): the test kit's logger stub must match the real logger,
// so a module test that passes on the kit cannot rely on a method or an outcome the real logger lacks.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { installFoundry, REPORT_OUTCOMES } from "../test-support/foundry-mock.mjs";
import { installWorld } from "../test-support/world.mjs";

const core = await import("../scripts/core.mjs");
beforeEach(() => core._reset());

const realMethods = Object.getOwnPropertyNames(core.Logger.prototype).filter(n => n !== "constructor").sort();
const stubMethods = log => Object.keys(log).filter(k => typeof log[k] === "function").sort();
const SETTINGS = { "usedtp-logger.consoleLevel": "error", "usedtp-logger.persistInfo": true, "usedtp-logger.persistDebug": false };

test("the real Logger's public methods are the ones the contract lists", () => {
  // If this fails, the real Logger gained or lost a method: update the stub in test-support/foundry-mock.mjs, then this list.
  assert.deepEqual(realMethods, ["debug", "error", "guard", "info", "openReport", "report", "trace", "unclear", "warn"]);
});

for (const [kit, install] of [["installFoundry", installFoundry], ["installWorld", installWorld]]) {
  test(`${kit}: the logger stub has exactly the real Logger's methods and its moduleId and title`, () => {
    install({ users: [{ id: "gmA", isGM: true }] });
    const log = globalThis.game.modules.get("usedtp-logger").api.forModule("mod-a", { title: "Mod A" });
    assert.deepEqual(stubMethods(log), realMethods);
    assert.equal(log.moduleId, "mod-a");
    assert.equal(log.title, "Mod A");
  });

  test(`${kit}: every method a stub call returns a promise, like the real one (trace and openReport aside)`, async () => {
    install({ users: [{ id: "gmA", isGM: true }] });
    const log = globalThis.game.modules.get("usedtp-logger").api.forModule("mod-a");
    for (const m of ["debug", "info", "warn"]) assert.ok(log[m]("x") instanceof Promise, m);
    assert.ok(log.error("x", new Error("e")) instanceof Promise);
    assert.ok(log.unclear("k", "x") instanceof Promise);
    assert.equal(await log.unclear("k", "again"), null, "a repeated unclear key resolves to null, as in the real logger");
    assert.ok(log.report("error", { comment: "c" }) instanceof Promise);
    assert.ok(Array.isArray(log.trace()));
  });
}

test("the real report() outcomes are exactly the values setReportOutcome accepts", async () => {
  const seen = new Set();
  const run = async ({ me, gms, players = [], query }) => {
    core._reset();
    localStorage.clear();
    const env = installFoundry({
      users: [...gms.map(id => ({ id, isGM: true })), ...players.map(id => ({ id, isGM: false }))],
      me, settings: SETTINGS, logger: false,
      moduleFallback: id => (id === "mod-a" ? { id, title: id, active: true } : undefined)
    });
    core.registerEntryRequest();
    if (query) env.query = query;
    seen.add(await core.register("mod-a").report("error", { comment: "c" }));
  };
  await run({ me: "gmA", gms: ["gmA"] });                       // a GM writes it: logged
  await run({ me: "p1", gms: [], players: ["p1"] });            // no GM online: queued
  await run({ me: "p1", gms: ["gmA"], players: ["p1"] });       // a player with a GM: sent
  const orig = console.error;
  console.error = () => {};
  try { await run({ me: "p1", gms: ["gmA"], players: ["p1"], query: async () => ({ ok: false, reason: "invalid" }) }); } // refused: rejected
  finally { console.error = orig; }
  assert.deepEqual([...seen].sort(), [...REPORT_OUTCOMES].sort());
  const env = installFoundry({ users: [{ id: "gmA", isGM: true }] });
  for (const o of REPORT_OUTCOMES) env.setReportOutcome(o);
  assert.throws(() => env.setReportOutcome("limited"), /must be one of/);
});

test("the kit's logger API has the calls modules use, and each one exists on the real API", async () => {
  installFoundry({ users: [{ id: "gmA", isGM: true }], settings: SETTINGS, logger: false });
  globalThis.foundry.applications = { ...globalThis.foundry.applications, api: { ApplicationV2: class {} } };
  await import("../scripts/main.mjs");
  const real = globalThis.UsedtpLogger;
  installWorld({ users: [{ id: "gmA", isGM: true }] });
  const kit = globalThis.UsedtpLogger;
  const paths = (o, pre = "") => Object.entries(o).flatMap(([k, v]) =>
    v && typeof v === "object" ? paths(v, `${pre}${k}.`) : typeof v === "function" ? [`${pre}${k}`] : []);
  const kitPaths = paths(kit).sort();
  const doorNames = ["canSee", "find2024", "gmIds", "inViewLimit", "isActiveGM", "saveJSON", "savedPosition", "toGMs"].map(d => `doors.${d}`);
  assert.deepEqual(kitPaths, [...doorNames, "forModule", "get", "gm.register", "gm.request", "register", "selfTest.isSandbox", "selfTest.register"]);
  for (const p of kitPaths) {
    const fn = p.split(".").reduce((o, k) => o?.[k], real);
    assert.equal(typeof fn, "function", `the real API has no ${p}`);
  }
  assert.equal(kit.gm.register, real.gm.register, "the kit runs the real GM request helper");
  assert.equal(kit.doors, real.doors, "the kit runs the real doors");
});

test("create, update with -= and delete on the kit match what the live self-test expects from Foundry", async () => {
  const { crudProbe, crudDiff } = await import("../scripts/selftest/crud-probe.mjs");
  const env = installWorld({ users: [{ id: "gmA", isGM: true }] });
  const actor = env.actor({ name: "Probe Actor", type: "npc" });
  const got = await crudProbe(actor);
  await env.settle();
  assert.deepEqual(crudDiff(got), []);
  assert.deepEqual(crudDiff({ ...got, gone: false }), ["gone: expected true, got false"], "crudDiff names a difference");
});
