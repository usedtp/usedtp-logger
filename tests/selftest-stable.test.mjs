// Kit 1.17.0: the causes of live test faults are handled by the kit, not by each step (deep dive of Dec 18, 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { whispers, selfTest, kit, failsWith, timers } from "./helpers/selftest-env.mjs";
import { flakySteps } from "../scripts/selftest/runner.mjs";
import { holdAwake, visibleTimeLimit, waitForStart } from "../scripts/selftest/gate.mjs";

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
    // Hidden on both tries (1.17.4 runs a step cut short by a hidden page once more).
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

// 1.17.1: a run always ends with a whisper (live run of 2026-12-18 ended with none after Flight Plan's 3-run).
test("a suite whose run throws gets a failed line, the other suites still run, and the whisper still comes", async () => {
  const { runState } = await import("../scripts/selftest/env.mjs");
  const before = whispers.length;
  selfTest.register("mod-crash", async t => { await t.step("ok", async () => t.ok(true)); });
  selfTest.register("mod-after", async t => { await t.step("ok", async () => t.ok(true)); });
  // A throw outside the suite's own try (as from a lost socket while saving parts).
  const realSet = game.settings.set;
  let thrown = false;
  game.settings.set = async (ns, key, v) => {
    if (key === "selfTestState" && v?.["mod-crash"] && !thrown) { thrown = true; throw new Error("socket closed"); }
    return realSet.call(game.settings, ns, key, v);
  };
  try {
    await selfTest.runPending({ force: true });
  } finally { game.settings.set = realSet; }
  assert.equal(whispers.length, before + 1, "one whisper");
  const text = whispers.at(-1).content;
  assert.match(text, /The run stopped: socket closed/, text);
  assert.equal(runState.running, false, "the run is over and can start again");
});

test("a suite stuck outside its steps is stopped at its time limit and reported", async () => {
  selfTest.register("mod-stuck", async t => { await t.step("ok", async () => t.ok(true)); await new Promise(() => {}); });
  const { suites } = await import("../scripts/selftest/env.mjs");
  let r;
  try { r = await selfTest.runSuite("mod-stuck", { suiteTimeout: 50 }); } finally { suites.delete("mod-stuck"); }
  const fail = r.steps.find(s => s.pass === false);
  assert.match(fail?.error ?? "", /did not finish within 0 minutes of the page being in view and was stopped/);
  assert.equal(r.passed, 1, "the steps before it still count");
});

test("the whisper lists at most 15 failures per module and says how many more; long errors are cut", async () => {
  selfTest.register("mod-many", async t => {
    for (let i = 0; i < 40; i++) await t.step(`step ${i}`, async () => t.ok(false, `bad ${"x".repeat(1000)}`));
  });
  await selfTest.runPending({ force: true });
  const text = whispers.at(-1).content;
  assert.equal((text.match(/<li>step \d+:/g) ?? []).length, 15);
  assert.match(text, /and 25 more \(see Data\/usedtp-logs\/selftest\/mod-many-latest\.json\)/);
  assert.ok(!text.includes("x".repeat(400)), "errors cut to 300 characters");
});

test("when Foundry refuses the whisper, a short one with the counts is posted instead", async () => {
  selfTest.register("mod-refused", async t => { await t.step("ok", async () => t.ok(true)); });
  const real = ChatMessage.implementation.create;
  let first = true;
  ChatMessage.implementation.create = async d => { if (first) { first = false; throw new Error("payload too large"); } return real(d); };
  try { await selfTest.runPending({ force: true }); } finally { ChatMessage.implementation.create = real; }
  const text = whispers.at(-1).content;
  assert.match(text, /mod-refused[^<]*: 1 passed \/ 0 failed/);
  assert.doesNotMatch(text, /The run stopped/, "a refused card is not a stopped run");
  assert.match(text, /Full results: Data\/usedtp-logs\/selftest/);
});

test("the suite's time limit counts only time with the page in view", async () => {
  const d = page("hidden");
  try {
    let stopped = null;
    const run = visibleTimeLimit(new Promise(() => {}), 40, "too long", { tick: 5 }).catch(e => { stopped = e.message; });
    await new Promise(r => setTimeout(r, 120));
    assert.equal(stopped, null, "120 ms hidden used none of the 40 ms");
    d.set("visible");
    await run;
    assert.equal(stopped, "too long", "stopped once 40 ms in view had passed");
  } finally { delete globalThis.document; }
});

test("a step waits for a hidden page to come back, runs, and says the run goes on", async () => {
  const d = page("hidden");
  const notes = [];
  const realUi = globalThis.ui;
  globalThis.ui = { ...realUi, notifications: { ...realUi?.notifications, info: m => notes.push(m) } };
  try {
    const t = kit();
    setTimeout(() => d.set("visible"), 30);
    await t.step("after a pause", async () => t.ok(true));
    assert.equal(t.steps[0].pass, true);
    assert.match(notes.join(" "), /back in view, the run goes on/);
  } finally { globalThis.ui = realUi; delete globalThis.document; }
});

test("a step cut short by a hidden page in one run is not called flaky", () => {
  const run = (...steps) => ({ steps });
  const out = flakySteps([
    run({ name: "move", feature: null, pass: true }),
    run({ name: "move", feature: null, pass: null, notRun: "the Foundry page was hidden", hidden: true }),
    run({ name: "move", feature: null, pass: true })
  ]);
  assert.deepEqual(out, []);
});

test("run({ modules }) runs only those suites, and first removes what a stopped run left in the sandbox", async () => {
  let a = 0, b = 0;
  selfTest.register("mod-only-a", async t => { a++; await t.step("ok", async () => t.ok(true)); });
  selfTest.register("mod-only-b", async t => { b++; await t.step("ok", async () => t.ok(true)); });
  const gone = [];
  const folder = { name: "usedtp self-test" };
  const left = { id: "oldScene", folder, flags: { "usedtp-logger": { run: "lost" } }, ownership: {}, delete: async () => gone.push("oldScene") };
  const realScenes = game.scenes;
  game.scenes = { contents: [left] };
  try {
    await selfTest.runPending({ force: true, modules: ["mod-only-a"] });
  } finally { game.scenes = realScenes; }
  assert.deepEqual([a, b], [1, 0]);
  assert.deepEqual(gone, ["oldScene"]);
});

test("a suite whose own run throws gets a failed line naming the error; the suites after it still run", async () => {
  let after = 0;
  selfTest.register("mod-zz-after", async t => { after++; await t.step("ok", async () => t.ok(true)); });
  const real = foundry.utils.randomID;
  let armed = true;
  // The first new self-test context throws, as an error inside the runner before the suite's own try would.
  foundry.utils.randomID = (...a) => {
    if (armed && new Error().stack.includes("TestContext")) { armed = false; throw new Error("boom in the runner"); }
    return real(...a);
  };
  try { await selfTest.runPending({ force: true }); } finally { foundry.utils.randomID = real; }
  const text = whispers.at(-1).content;
  assert.match(text, /self-test run: the run stopped: boom in the runner/, text);
  assert.equal(after, 1, "the next suite still ran");
  assert.doesNotMatch(text, /The run stopped:/, "the run itself went on to the end");
});

// 1.17.2: one stuck window is one fault, not a failure in every later step (live 3-run, 2026-12-18: 101 steps).
test("t.beforeEach runs before every step; when it fails, that step fails once and the next ones are blocked until it works", async () => {
  const t = kit();
  let stuck = false;
  const ran = [];
  t.beforeEach(async () => { if (stuck) throw new Error("planner still open"); });
  await t.step("one", async () => { ran.push("one"); stuck = true; });
  await t.step("two", async () => ran.push("two"));
  await t.step("three", async () => ran.push("three"));
  stuck = false;
  await t.step("four", async () => ran.push("four"));
  stuck = true;
  await t.step("five", async () => ran.push("five"));
  assert.deepEqual(ran, ["one", "four"], "steps behind a failed reset do not run");
  assert.deepEqual(t.steps.map(s => s.pass), [true, false, null, true, false], "after it worked again, a new failure is a new fault");
  assert.match(t.steps[1].error, /the reset before the step failed: planner still open/);
  assert.equal(t.steps[2].blocked, true);
  assert.match(t.steps[2].notRun, /blocked: .*planner still open \(first at "two"\)/);
});

test("blocked steps are one BLOCKED line in the whisper and are not called flaky; only the first fault is", async () => {
  let n = 0;
  selfTest.register("mod-cascade", async t => {
    n++;
    let open = false;
    t.beforeEach(() => { if (open) throw new Error("planner still open"); });
    await t.step("opens the planner", async () => { if (n === 2) open = true; });
    for (let i = 0; i < 20; i++) await t.step(`later ${i}`, async () => t.ok(true));
  });
  const r = (await selfTest.runPending({ force: true, repeat: 3, modules: ["mod-cascade"] }))[0];
  assert.deepEqual(r.runs.map(x => x.failed), [0, 1, 0], "run 2 has one fault, not 20");
  assert.deepEqual(r.flaky.map(f => f.name), ["later 0"], "only the step that met the stuck reset");
  const text = whispers.at(-1).content;
  assert.equal((text.match(/FLAKY/g) ?? []).length, 1, text);
});

test("a run with a stuck reset whispers the one fault and one BLOCKED line with the count", async () => {
  selfTest.register("mod-stuck-ui", async t => {
    let open = false;
    t.beforeEach(() => { if (open) throw new Error("planner still open"); });
    await t.step("opens the planner", async () => { open = true; });
    for (let i = 0; i < 30; i++) await t.step(`later ${i}`, async () => t.ok(true));
  });
  const r = (await selfTest.runPending({ force: true, modules: ["mod-stuck-ui"] }))[0];
  assert.equal(r.failed, 1);
  assert.equal(r.notRun, 29);
  const text = whispers.at(-1).content;
  assert.match(text, /<li>later 0: the reset before the step failed: planner still open<\/li>/);
  assert.match(text, /BLOCKED<\/b> 29 step\(s\) not run: blocked: the reset before the step failed: planner still open \(first at &quot;later 0&quot;\)|BLOCKED<\/b> 29 step\(s\) not run: blocked: the reset before the step failed: planner still open \(first at "later 0"\)/);
  assert.equal((text.match(/NOT RUN/g) ?? []).length, 0, "no line per blocked step");
});

test("t.reset inside a step: a failed reset is one fault, later failed resets are blocked, a working one ends the block", async () => {
  const t = kit();
  let open = false;
  const close = async () => { if (open) throw new Error("planner closed (no New leg on the bar)"); };
  const cleanStep = (name, fn) => t.step(name, async () => { await t.reset(close); await fn(); });
  await cleanStep("leaves it open", async () => { open = true; });
  await cleanStep("next", async () => {});
  await cleanStep("after", async () => {});
  open = false;
  await cleanStep("works again", async () => {});
  await t.step("a real failure", async () => t.ok(false, "bug"));
  open = true;
  await cleanStep("stuck again", async () => {});
  assert.deepEqual(t.steps.map(s => s.pass), [true, false, null, true, false, false], "a new stuck reset is a new fault");
  assert.match(t.steps[1].error, /the reset before the step failed: planner closed/);
  assert.equal(t.steps[2].blocked, true);
  assert.match(t.steps[4].error, /bug/, "a step's own failure is still a failure");
});

// 1.17.3: Mick pastes one whisper, the last. It repeats each module's saved failure and not-run lines, failing modules first.
test("the last whisper repeats other modules' saved failure and not-run lines, and lists failing modules first", async () => {
  selfTest.register("mod-saved-bad", async t => {
    await t.step("broken step", async () => t.ok(false, "the saved failure text"));
    await t.step("guarded step", async () => t.notRun("the saved not-run reason"));
  });
  selfTest.register("mod-saved-good", async t => { await t.step("ok", async () => t.ok(true)); });
  await selfTest.runPending({ force: true, modules: ["mod-saved-bad"] });
  await selfTest.runPending({ force: true, modules: ["mod-saved-good"] });
  const text = whispers.at(-1).content;
  assert.match(text, /mod-saved-bad 1\.0\.0: already tested at this version \(<b>0 passed \/ 1 failed \/ 1 not run<\/b>\), not run again<ul><li>broken step: the saved failure text/, text);
  assert.match(text, /NOT RUN<\/b> guarded step: the saved not-run reason/, text);
  assert.ok(text.indexOf("mod-saved-bad") < text.indexOf("mod-saved-good"), `the failing module comes first: ${text}`);
});

test("a FLAKY line says why the run that skipped the step did not run it", () => {
  const run = (...steps) => ({ steps });
  const out = flakySteps([
    run({ name: "guarded", pass: null, notRun: "world time not advanced, it would end: the clock would pass sunset" }),
    run({ name: "guarded", pass: true }), run({ name: "guarded", pass: true })
  ]);
  assert.match(out[0].note, /passed 2 of 3 runs \(not run, pass, pass\); not run: world time not advanced, it would end: the clock would pass sunset/);
});

// 1.17.4: live run of 2026-12-19, 5 Flight Plan steps "not run: the page was hidden ... step timed out". The run paused
// only between steps; a step running when the page went out of view timed out on its wall-clock limit.
test("a step cut short by the page going out of view runs once more when the page is back, and its result counts", async () => {
  const d = page();
  const notes = [];
  const realUi = globalThis.ui;
  globalThis.ui = { ...realUi, notifications: { ...realUi?.notifications, info: m => notes.push(m) } };
  try {
    const t = kit();
    const { watchHidden } = await import("../scripts/selftest/gate.mjs");
    t.hidden = watchHidden();
    let tries = 0, resets = 0;
    t.beforeEach(() => { resets++; });
    await t.step("cut short once", async () => {
      tries++;
      if (tries === 1) { d.set("hidden"); setTimeout(() => d.set("visible"), 20); throw new Error("step timed out"); }
      t.ok(true);
    });
    t.hidden.stop();
    assert.equal(tries, 2, "run again");
    assert.equal(resets, 2, "the reset runs before the second try too");
    assert.deepEqual(t.steps.map(s => [s.name, s.pass]), [["cut short once", true]], "one result, the second try's");
    assert.match(notes.join(" "), /went out of view during "cut short once"; it runs again/);
  } finally { globalThis.ui = realUi; delete globalThis.document; }
});

test("a step's time limit counts only time with the page in view", async () => {
  const d = page();
  try {
    const t = kit();
    t.stepTimeout = 50;
    await t.step("long while hidden", async () => {
      d.set("hidden");
      await new Promise(r => setTimeout(r, 150));
      d.set("visible");
      t.ok(true);
    });
    await t.step("long while in view", async () => { await new Promise(r => setTimeout(r, 150)); });
    assert.deepEqual(t.steps.map(s => [s.name, s.pass]), [["long while hidden", true], ["long while in view", false]], JSON.stringify(t.steps));
    assert.match(t.steps[1].error, /step timed out/);
  } finally { delete globalThis.document; }
});
