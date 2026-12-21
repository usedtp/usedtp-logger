// main.mjs wiring: what the init and ready hooks set up. The nightly break check listed these lines as untested.
import { test } from "node:test";
import assert from "node:assert/strict";
import { installWorld } from "../test-support/kit.mjs";

const env = installWorld({ users: [{ id: "gmA", isGM: true }, { id: "p1" }] });
const main = await import("../scripts/main.mjs");

test("init registers the settings shown in Configure Settings, the digest on by default, and the log entry request", () => {
  Hooks.callAll("init");
  for (const k of ["consoleLevel", "persistInfo", "persistDebug", "digestAuto"]) {
    assert.equal(game.settings.settings.get(`usedtp-logger.${k}`)?.config, true, `${k} is shown`);
  }
  assert.equal(game.settings.settings.get("usedtp-logger.digestAuto").default, true);
  assert.ok(Object.keys(CONFIG.queries ?? {}).some(k => k.startsWith("usedtp-logger.")), "players can send log entries to the GM");
});

/** Stand-ins that record what onReady asks of them. */
function stands({ register, recover } = {}) {
  const calls = [];
  const tests = {
    kitSuite: () => {},
    register: register ?? ((...a) => calls.push(["register", ...a])),
    recover: recover ?? (async () => calls.push(["recover"])),
    scheduleAutoRun: () => calls.push(["autoRun"])
  };
  const digests = {
    touchSession: () => calls.push(["touch"]),
    bindCard: (message, html) => calls.push(["bind", message, html]),
    startSession: o => calls.push(["start", o])
  };
  const listeners = {};
  return { calls, tests, digests, listeners, listen: (type, fn) => { listeners[type] = fn; } };
}

test("ready registers the self-test suite, recovers, schedules the auto run and starts the session with the digest setting", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = stands();
  main.onReady(s);
  assert.deepEqual(s.calls.find(c => c[0] === "register")?.slice(1, 2), ["usedtp-logger"]);
  assert.equal(s.calls.find(c => c[0] === "register")[2], s.tests.kitSuite);
  assert.ok(s.calls.some(c => c[0] === "recover") && s.calls.some(c => c[0] === "autoRun"));
  assert.ok(!s.calls.some(c => c[0] === "start"), "the session waits 5 s");
  t.mock.timers.tick(5000);
  await env.settle();
  assert.deepEqual(s.calls.find(c => c[0] === "start")?.[1], { auto: true }, "digest on by default");
});

test("ready saves the session when the page closes and binds digest cards as they draw", () => {
  const s = stands();
  main.onReady(s);
  s.listeners.beforeunload();
  assert.ok(s.calls.some(c => c[0] === "touch"));
  const message = env.message({ content: "x" });
  const html = { querySelectorAll: () => [] };
  Hooks.callAll("renderChatMessageHTML", message, html);
  assert.ok(s.calls.some(c => c[0] === "bind" && c[1] === message && c[2] === html));
});

test("ready logs an error when the suite cannot be registered or recovery fails, and goes on", async t => {
  const errors = [];
  t.mock.method(console, "error", (...a) => errors.push(String(a[0])));
  const s = stands({ register: () => { throw new Error("no suite"); }, recover: async () => { throw new Error("no recover"); } });
  main.onReady(s);
  await env.settle();
  assert.ok(errors.some(e => /self-test suite not registered/.test(e)), errors.join(" | "));
  assert.ok(errors.some(e => /self-test recover failed/.test(e)), errors.join(" | "));
  assert.ok(s.calls.some(c => c[0] === "autoRun"), "the auto run is still scheduled");
});
