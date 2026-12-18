// Kit 1.17.0: the causes of live test faults are handled by the kit, not by each step (deep dive of Dec 18, 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { whispers, selfTest, kit, failsWith, timers } from "./helpers/selftest-env.mjs";
import { flakySteps } from "../scripts/selftest/runner.mjs";
import { holdAwake, waitForStart } from "../scripts/selftest/gate.mjs";

/** A token on a 100 px grid whose update lands at once, as an update with { animate: false } does. */
function token(name, x, y, scene) {
  const doc = {
    id: name, name, x, y, _source: { x, y, elevation: 0 }, parent: scene, object: {}, updates: [],
    async update(data, options) {
      this.updates.push({ data, options });
      Object.assign(this._source, data);
      this.x = this._source.x; this.y = this._source.y;
      return this;
    }
  };
  scene.tokens.set(name, doc);
  return doc;
}
const scene = () => ({ grid: { size: 100 }, tokens: new Map() });

/** A page whose visibility a test switches. */
function page(state = "visible") {
  const listeners = new Set();
  const d = {
    visibilityState: state,
    addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn),
    set(v) { this.visibilityState = v; for (const fn of listeners) fn(); }
  };
  globalThis.document = d;
  return d;
}

test("t.check puts listed tokens on their squares, sends the rest home, runs actions in order, then waits for each expect", async () => {
  const t = kit();
  const s = scene();
  const fighter = token("Test Fighter", 100, 100, s);
  const goblin = token("Test Goblin", 300, 100, s);
  t.homes.set(goblin.id, { doc: goblin, x: 300, y: 100, elevation: 0 });
  await goblin.update({ x: 700 }); // left elsewhere by an earlier step
  const order = [];
  let hp = 10;
  await t.check("Push moves the goblin", {
    place: [[fighter, 2, 1]],
    do: [
      async () => { order.push("attack"); return "card-1"; },
      async results => { order.push(`damage after ${results[0]}`); setTimeout(() => { hp = 4; }, 20); }
    ],
    expect: [[() => hp === 4, "goblin at 4 HP"]]
  });
  assert.equal(t.steps[0].pass, true, t.steps[0].error);
  assert.deepEqual(order, ["attack", "damage after card-1"]);
  assert.deepEqual([fighter._source.x, fighter._source.y], [200, 100], "fighter placed at 2,1");
  assert.equal(fighter.updates[0].options.animate, false, "placed with no animation");
  assert.equal(goblin._source.x, 300, "goblin sent back to the square it was made on");
});

test("t.check fails when an expect never comes true, naming it", async () => {
  const t = kit();
  await t.check("never true", { expect: [[() => false, "the goblin is Prone", { timeout: 30, interval: 5 }]] });
  assert.equal(t.steps[0].pass, false);
  assert.match(t.steps[0].error, /timed out waiting for the goblin is Prone/);
});

test("t.check refuses a part that is not a list", async () => {
  await failsWith(kit().check("bad", { do: async () => {} }), /do must be a list/);
});

test("t.never passes when the thing stays false and fails the moment it becomes true", async () => {
  const t = kit();
  assert.equal(await t.never(() => false, "a second card", { ms: 30, interval: 5 }), true);
  let card = false;
  setTimeout(() => { card = true; }, 10);
  const start = Date.now();
  await failsWith(t.never(() => card, "a second card", { ms: 2000, interval: 5 }), /happened but must not: a second card/);
  assert.ok(Date.now() - start < 1000, "it fails at once, not at the end of the window");
});

test("t.idle waits until canvas animations have finished", async () => {
  const t = kit();
  const animations = { move: {} };
  globalThis.CanvasAnimation = { animations };
  try {
    setTimeout(() => { delete animations.move; }, 30);
    const start = Date.now();
    await t.idle();
    assert.ok(Date.now() - start >= 25, "it waited for the animation");
    animations.stuck = {};
    await failsWith(t.idle({ timeout: 30 }), /canvas to stop animating \(1 running\)/);
  } finally { delete globalThis.CanvasAnimation; }
});

test("t.turn makes it the token's turn and waits for the combat to show it", async () => {
  const t = kit();
  const s = scene();
  const a = token("Test Fighter", 0, 0, s);
  const b = token("Test Goblin", 100, 0, s);
  const combat = { turn: 0, turns: [{ tokenId: a.id, name: a.name }, { tokenId: b.id, name: b.name }],
    get combatant() { return this.turns[this.turn]; }, async update(d) { this.turn = d.turn; } };
  const c = await t.turn(combat, b);
  assert.equal(c.tokenId, b.id);
  await failsWith(t.turn(combat, { id: "x", name: "Test Owl" }), /Test Owl is not in the combat/);
});

test("a step that fails while the page was hidden is recorded as not run, not as a failure", async () => {
  const d = page();
  try {
    const t = kit();
    const { watchHidden } = await import("../scripts/selftest/gate.mjs");
    t.hidden = watchHidden();
    await t.step("hidden midway", async () => { d.set("hidden"); d.set("visible"); throw new Error("no frame drawn"); });
    await t.step("visible failure", async () => { throw new Error("real bug"); });
    t.visibleTimeout = 20;
    d.set("hidden");
    await t.step("never started", async () => { throw new Error("should not run"); });
    t.hidden.stop();
    assert.equal(t.steps[0].pass, null);
    assert.match(t.steps[0].notRun, /page was hidden.*no frame drawn/);
    assert.equal(t.steps[1].pass, false, "a failure on a visible page is still a failure");
    assert.equal(t.steps[2].pass, null);
    assert.match(t.steps[2].notRun, /page was hidden/);
  } finally { delete globalThis.document; }
});

test("a run does not start while Foundry is loading or the page is hidden; it is skipped and retried", async () => {
  selfTest.register("mod-gate", async t => { await t.step("ok", async () => t.ok(true)); });
  game.ready = false;
  try {
    const r = await selfTest.runSuite("mod-gate", { startTimeout: 20 });
    assert.equal(r.stepCount, 0);
    assert.match(r.skipped, /not started: Foundry was still loading/);
  } finally { game.ready = true; }
  page("hidden");
  try { assert.match(await waitForStart({ timeout: 20, interval: 5 }), /page was hidden/); } finally { delete globalThis.document; }
  assert.equal(await waitForStart({ timeout: 20 }), null, "ready and visible: starts");
});

test("the screen is kept awake during a run, asked again when the page comes back, and released after", async () => {
  const d = page();
  const asked = [];
  const nav = globalThis.navigator;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { wakeLock: { request: async type => {
    const lock = { type, released: false, listeners: [], addEventListener(_, fn) { this.listeners.push(fn); }, async release() { this.released = true; } };
    asked.push(lock);
    return lock;
  } } } });
  try {
    const awake = holdAwake();
    await awake.ready;
    assert.equal(awake.held, true);
    asked[0].listeners.forEach(fn => fn()); // the browser drops it when the page hides
    d.set("hidden"); d.set("visible");
    await new Promise(r => setImmediate(r));
    assert.equal(asked.length, 2, "asked again when the page came back");
    await awake.release();
    assert.equal(asked[1].released, true);
  } finally {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: nav });
    delete globalThis.document;
  }
});

test("flakySteps lists a step whose outcome changes between runs, with each run's outcome", () => {
  const run = (...steps) => ({ steps });
  const out = flakySteps([
    run({ name: "steady", feature: null, pass: true }, { name: "wobbly", feature: "bar", pass: true }),
    run({ name: "steady", feature: null, pass: true }, { name: "wobbly", feature: "bar", pass: false, error: "timed out" }),
    run({ name: "steady", feature: null, pass: true }, { name: "wobbly", feature: "bar", pass: true })
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].name, "wobbly");
  assert.deepEqual(out[0].results, ["pass", "fail", "pass"]);
  assert.match(out[0].note, /passed 2 of 3 runs.*failure: timed out/);
});

test("run({ repeat: 3 }) runs each suite 3 times, counts a flaky step as failed and names it in the whisper", async () => {
  let n = 0;
  selfTest.register("mod-flaky", async t => {
    n++;
    await t.step("steady", async () => t.ok(true));
    await t.step("wobbly", async () => t.ok(n !== 2, "lost the race"));
  });
  const results = await selfTest.runPending({ force: true, repeat: 3 });
  const r = results.find(x => x.moduleId === "mod-flaky");
  assert.equal(n, 3);
  assert.equal(r.repeat, 3);
  assert.deepEqual(r.runs.map(x => x.failed), [0, 1, 0]);
  assert.equal(r.failed, 1, "the last run passed, but the flaky step counts as failed");
  assert.equal(r.flaky[0].name, "wobbly");
  assert.match(whispers.at(-1).content, /FLAKY<\/b> wobbly: passed 2 of 3 runs/);
  assert.match(whispers.at(-1).content, /run 3 times/);
  assert.equal(timers(), 0, "no timer left behind");
});
