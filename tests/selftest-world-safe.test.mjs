// Item 7 (UL-3, UL-8, UL-10): a self-test run leaves the real world alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { store, selfTest, deleted } from "./helpers/selftest-env.mjs";

// The helper turns localStorage off; these tests need a real one.
const ls = new Map();
localStorage.getItem = k => ls.get(k) ?? null;
localStorage.setItem = (k, v) => ls.set(k, String(v));
localStorage.removeItem = k => ls.delete(k);
const KEY = "usedtp-logger.selfTestRestore";
const saved = () => JSON.parse(ls.get(KEY) ?? "null");

/* ---- UL-3: the GM's own chat is never tracked or stamped ---- */

test("a GM card with no sandbox speaker is neither stamped nor removed; a sandbox actor's card is", async () => {
  const stamped = [];
  let runId;
  selfTest.register("ws-chat", async t => {
    runId = t.runId;
    const actor = await t.actor({ name: "Test Caster", type: "npc" });
    Hooks.call("preCreateChatMessage", { author: { id: "gm1" }, speaker: {}, updateSource: d => stamped.push({ real: d }) });
    Hooks.call("preCreateChatMessage", { author: { id: "gm1" }, speaker: { actor: actor.id }, updateSource: d => stamped.push(d) });
    Hooks.call("createChatMessage", { id: "gmReal", author: { id: "gm1" }, speaker: {} });
    Hooks.call("createChatMessage", { id: "sandboxCard", author: { id: "gm1" }, speaker: { actor: actor.id } });
  });
  await selfTest.runSuite("ws-chat");
  assert.deepEqual(stamped, [{ "flags.usedtp-logger.run": runId }]);
  assert.ok(!deleted.includes("msg:gmReal"), "the GM's real card stays");
  assert.ok(deleted.includes("msg:sandboxCard"), "the sandbox card goes");
});

/* ---- UL-8: the sweep deletes only sandbox documents players cannot flag ---- */

const FOLDER = { name: "usedtp self-test" };
function world() {
  const gone = [];
  const doc = (id, extra = {}) => ({ id, name: id, flags: { "usedtp-logger": { run: "old" } }, ownership: { default: 0 }, delete: async () => gone.push(id), ...extra });
  const sandboxScene = doc("sceneSandbox", { folder: FOLDER });
  const sandboxActor = doc("actorSandbox", { folder: FOLDER });
  const actors = [
    sandboxActor,
    doc("actorNoFolder"),
    doc("actorPlayerOwned", { folder: FOLDER, ownership: { default: 0, p1: 3 } }),
    doc("actorAllOwn", { folder: FOLDER, ownership: { default: 3 } })
  ];
  const all = {
    messages: [
      doc("msgSandbox", { author: { id: "gm1", isGM: true }, speaker: { actor: "actorSandbox" } }),
      doc("msgPlayer", { author: { id: "p1", isGM: false }, speaker: { actor: "actorSandbox" } }),
      doc("msgReal", { author: { id: "gm1", isGM: true }, speaker: {} })
    ],
    combats: [doc("combatSandbox", { scene: sandboxScene }), doc("combatReal", { scene: { id: "real", name: "Tavern" } })],
    scenes: [sandboxScene, doc("sceneReal")],
    actors
  };
  return { gone, all };
}

test("sweep deletes flagged sandbox documents only: not a player's, not one outside the self-test folder", async () => {
  const { gone, all } = world();
  const before = { actors: game.actors, scenes: game.scenes, combats: game.combats, messages: game.messages };
  Object.assign(game, { ...all, actors: { contents: all.actors, get: id => all.actors.find(a => a.id === id) } });
  try {
    await selfTest.sweepRuns("now");
    assert.deepEqual(gone, ["msgSandbox", "combatSandbox", "sceneSandbox", "actorSandbox"]);
  } finally { Object.assign(game, before); }
});

/* ---- UL-10: setting overrides survive a closed tab ---- */

test("dice and message mode overrides are saved before the change and cleared after a normal run", async () => {
  game.settings.settings.set("physical-dice-rolls.manualRollMode", {});
  game.settings.settings.set("core.messageMode", {});
  store.set("physical-dice-rolls.manualRollMode", 2);
  store.set("core.messageMode", "public");
  const realGet = game.modules.get;
  game.modules.get = id => id === "physical-dice-rolls" ? { active: true } : realGet(id);
  let during;
  selfTest.register("ws-dice", async () => { during = saved(); });
  try {
    await selfTest.runSuite("ws-dice");
  } finally {
    game.modules.get = realGet;
    game.settings.settings.delete("physical-dice-rolls.manualRollMode");
    game.settings.settings.delete("core.messageMode");
  }
  const keys = during.settings.map(s => `${s.namespace}.${s.key}=${JSON.stringify(s.value)}`).sort();
  assert.deepEqual(keys, ["core.messageMode=\"public\"", "physical-dice-rolls.manualRollMode=2"]);
  assert.equal(saved(), null, "nothing left after a normal run");
  assert.equal(store.get("core.messageMode"), "public");
});

test("recover puts back what an unfinished run changed and frees only that run's lock", async () => {
  ls.set(KEY, JSON.stringify({ settings: [{ namespace: "core", key: "messageMode", value: "public" }], lock: "deadtab1" }));
  store.set("core.messageMode", "gm");
  await game.settings.set("usedtp-logger", "selfTestLock", { client: "deadtab1", at: Date.now() });
  const r = await selfTest.recover();
  assert.deepEqual(r, { restored: ["core.messageMode"], failed: [], lockReleased: true });
  assert.equal(store.get("core.messageMode"), "public");
  assert.deepEqual(store.get("usedtp-logger.selfTestLock"), {});
  assert.equal(saved(), null);

  ls.set(KEY, JSON.stringify({ settings: [], lock: "deadtab2" }));
  await game.settings.set("usedtp-logger", "selfTestLock", { client: "otherTab", at: Date.now() });
  assert.equal((await selfTest.recover()).lockReleased, false, "another browser's lock stays");
  assert.equal(store.get("usedtp-logger.selfTestLock").client, "otherTab");
  assert.equal(await selfTest.recover(), null, "nothing saved: nothing to do");
});

test("a value already saved by an unfinished run is not replaced by the overridden one", async () => {
  ls.set(KEY, JSON.stringify({ settings: [{ namespace: "core", key: "messageMode", value: "public" }] }));
  game.settings.settings.set("core.messageMode", {});
  store.set("core.messageMode", "gm");
  let during;
  selfTest.register("ws-keep", async () => { during = saved(); });
  try { await selfTest.runSuite("ws-keep"); } finally { game.settings.settings.delete("core.messageMode"); }
  assert.deepEqual(during.settings, [{ namespace: "core", key: "messageMode", value: "public" }]);
  assert.deepEqual(saved().settings, [{ namespace: "core", key: "messageMode", value: "public" }], "kept for the next load");
  ls.delete(KEY);
});

test("the run lock is noted while held and cleared on release", async () => {
  await game.settings.set("usedtp-logger", "selfTestLock", {});
  let during;
  selfTest.register("ws-lock", async () => { during = saved(); });
  await selfTest.runPending({ force: true });
  assert.ok(during?.lock, "lock noted during the run");
  assert.equal(saved(), null, "cleared after release");
});

test("isSandbox: folder, sandbox actor, and anything on or about one", async () => {
  const folder = { name: "usedtp self-test" };
  const scene = { id: "s1", folder };
  assert.equal(selfTest.isSandbox(scene), true);
  assert.equal(selfTest.isSandbox({ id: "tok", parent: scene }), true, "token on a sandbox scene");
  assert.equal(selfTest.isSandbox({ id: "c", scene }), true, "combat on a sandbox scene");
  assert.equal(selfTest.isSandbox({ id: "real", folder: { name: "Heroes" } }), false);
  assert.equal(selfTest.isSandbox({ id: "tok2", parent: { id: "tavern" } }), false);
  assert.equal(selfTest.isSandbox(null), false);
});
