import { test, after } from "node:test";
import assert from "node:assert/strict";

// Mocked Foundry, enough for the self-test runner and the logger it reports to.
const uploads = []; const whispers = []; const notes = []; const deleted = [];
const store = new Map([["usedtp-logger.consoleLevel", "error"], ["usedtp-logger.persistInfo", true], ["usedtp-logger.persistDebug", false]]);
const hooks = new Map(); let hookId = 0;
const gm = { id: "gm1", isGM: true, isActiveGM: true, active: true, name: "GM" };
globalThis.game = {
  ready: true, version: "14.370", system: { id: "dnd5e", version: "6.0.6" },
  user: gm,
  users: { get: id => (id === "gm1" ? gm : null), filter: fn => [gm].filter(fn), activeGM: gm },
  modules: { get: id => ({ version: id === "mod-a" ? "2.0.0" : "1.0.0", title: id }) },
  settings: {
    settings: new Map(),
    get: (m, k) => store.get(`${m}.${k}`),
    set: async (m, k, v) => { store.set(`${m}.${k}`, structuredClone(v)); return v; },
    register: (m, k, o) => { if (!store.has(`${m}.${k}`)) store.set(`${m}.${k}`, o.default); }
  },
  socket: { emit() {} },
  i18n: { format: k => k, localize: k => k },
  scenes: { viewed: null },
  messages: { get: id => ({ delete: async () => deleted.push(`msg:${id}`) }) },
  folders: { find: () => null }
};
globalThis.ui = { notifications: {
  notify(m, type) { notes.push(m); return { message: m, type }; },
  error(m) { return this.notify(m, "error"); }, info(m) { return this.notify(m, "info"); }, warn(m) { return this.notify(m, "warning"); }
} };
let n = 0;
globalThis.foundry = {
  utils: { randomID: () => `id${n++}`, deepClone: v => structuredClone(v) },
  applications: { apps: { FilePicker: { implementation: {
    browse: async () => ({ files: [], dirs: [] }), createDirectory: async () => ({}),
    upload: async (src, dir, file) => { uploads.push({ dir, name: file.name, body: JSON.parse(await file.text()) }); return {}; }
  } } } }
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.Hooks = {
  on: (name, fn) => { const id = ++hookId; hooks.set(id, { name, fn }); return id; },
  off: (name, id) => hooks.delete(id),
  call: (name, ...a) => { for (const h of hooks.values()) if (h.name === name) h.fn(...a); }
};
globalThis.Folder = { create: async d => ({ id: "folder1", ...d, delete: async () => {} }) };
let actorCount = 0;
globalThis.Actor = { create: async d => ({ id: `actor${++actorCount}`, ...d, delete: async () => {} }) };
globalThis.ChatMessage = { implementation: { create: async d => { whispers.push(d); return d; } } };

const { flush } = await import("../scripts/core.mjs");
const selfTest = await import("../scripts/selftest.mjs");
selfTest.registerSettings();
const logged = () => uploads.flatMap(u => u.body);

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
    Hooks.call("createChatMessage", { id: "c1", author: { id: "gm1" } });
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

const kit = () => new selfTest.TestContext("kit");
const failsWith = async (promise, pattern) => {
  let error = null;
  try { await promise; } catch (err) { error = err; }
  assert.ok(error, "expected a failure");
  assert.match(error.message, pattern);
};

test("until returns the value; on timeout the message carries the state at that moment", async () => {
  const t = kit();
  let n = 0;
  assert.equal(await t.until(() => ++n >= 3 && "done", "three tries", { interval: 1 }), "done");
  let state = "before";
  setTimeout(() => { state = "after"; }, 5);
  await failsWith(t.until(() => false, () => `state ${state}`, { timeout: 60, interval: 5 }), /timed out waiting for state after/);
  await failsWith(t.until(() => false, "plain text", { timeout: 20, interval: 5 }), /timed out waiting for plain text/);
});

test("where reads the stored position in grid squares, not the animated one", () => {
  const t = kit();
  const doc = { name: "Test Fighter", x: 150, y: 0, _source: { x: 300, y: 200, elevation: 5 }, parent: { grid: { size: 100 } } };
  assert.equal(t.where(doc), "Test Fighter at 3,2 up 5");
});

test("wallAt makes a wall in grid squares on the sandbox scene, extra data merged", async () => {
  const t = kit();
  await failsWith(t.wallAt(1, 1, 1, 2), /t\.scene\(\) first/);
  const made = [];
  t.sceneDoc = { grid: { size: 100 }, createEmbeddedDocuments: async (type, data) => { made.push({ type, data }); return data.map(d => ({ id: "w1", ...d })); } };
  const wall = await t.wallAt(2, 1, 2, 3, { sight: 0, light: 0 });
  assert.deepEqual(wall.c, [200, 100, 200, 300]);
  assert.equal(made[0].type, "Wall");
  assert.equal(wall.sight, 0);
});

function mockActor(effects = []) {
  const map = new Map(effects.map(e => [e.id, e]));
  map[Symbol.iterator] = () => Map.prototype.values.call(map);
  let n = 0;
  const actor = {
    effects: map,
    createEmbeddedDocuments: async (type, data) => data.map(d => { const e = { id: `new${++n}`, ...d }; map.set(e.id, e); return e; }),
    deleteEmbeddedDocuments: async (type, ids) => { for (const id of ids) { if (!map.has(id)) throw new Error(`${id} does not exist`); map.delete(id); } }
  };
  return actor;
}

test("effectOn returns the effect; dropEffects removes only matching ones and tolerates a second delete", async () => {
  const t = kit();
  const actor = mockActor([{ id: "keep", name: "Keep" }]);
  const e = await t.effectOn(actor, { name: "Test Sap" });
  assert.equal(e.name, "Test Sap");
  assert.ok(actor.effects.has(e.id), "it did happen: the effect is on the actor");
  assert.equal(await t.dropEffects(actor, x => x.name === "Test Sap"), 1);
  assert.ok(!actor.effects.has(e.id), "matching effect gone");
  assert.ok(actor.effects.has("keep"), "other effect kept");
  assert.equal(await t.dropEffects(actor, x => x.name === "Test Sap"), 0, "nothing left to drop");
  // Another copy deletes it between the lookup and the delete (dry run with two copies listening).
  const racy = mockActor([{ id: "r1", name: "Gone" }]);
  const realDelete = racy.deleteEmbeddedDocuments;
  racy.deleteEmbeddedDocuments = async (type, ids) => { racy.effects.delete("r1"); return realDelete(type, ids); };
  await t.dropEffects(racy, () => true);
  assert.ok(!racy.effects.has("r1"), "gone, and no error thrown");
});

test("newCard finds a card made after the snapshot; the timeout lists the new cards", async () => {
  const t = kit();
  const realMessages = game.messages;
  const contents = [{ id: "old", type: "usage", flags: {} }];
  game.messages = { contents, get: id => contents.find(m => m.id === id) };
  try {
    const before = t.messageIds();
    assert.ok(before.has("old"));
    setTimeout(() => contents.push({ id: "n1", type: "base", flags: { "flight-plan": { kind: "oa" } } }), 5);
    const card = await t.newCard(before, m => m.flags["flight-plan"]?.kind === "oa", { what: "OA card", interval: 2 });
    assert.equal(card.id, "n1");
    await failsWith(t.newCard(before, m => m.flags["flight-plan"]?.kind === "hold", { what: "hold card", timeout: 30, interval: 5 }),
      /hold card; new cards: base \[flight-plan\]/);
  } finally { game.messages = realMessages; }
});

function mockItem(name, activities) {
  const list = activities.map(a => ({ ...a, used: null, use(usage, dialog, message) { this.used = { usage, dialog, message }; return { message: { id: `card-${a.id}` } }; } }));
  return { name, list, system: { activities: { get: id => list.find(a => a.id === id), [Symbol.iterator]: () => list.values() } } };
}

test("useActivity finds the item by name in any order and the activity by id, name or type", async () => {
  const t = kit();
  const shield = mockItem("Shield", []);
  const dagger = mockItem("Dagger", [{ id: "a1", name: "Stab", type: "attack" }, { id: "a2", name: "Throw", type: "attack" }]);
  const actor = { name: "Test Fighter", items: [shield, dagger] };
  const r = await t.useActivity(actor, "Dagger", "a2");
  assert.equal(r.message.id, "card-a2");
  assert.deepEqual(dagger.list[1].used.usage, { subsequentActions: false, consume: false });
  assert.deepEqual(dagger.list[1].used.dialog, { configure: false });
  assert.equal((await t.useActivity(actor, "Dagger", "Stab")).message.id, "card-a1", "by name");
  assert.equal((await t.useActivity(actor, "Dagger", "attack")).message.id, "card-a1", "by type, first one");
  await t.useActivity(actor, "Dagger", "a1", { usage: { consume: true } });
  assert.equal(dagger.list[0].used.usage.consume, true, "usage options passed on");
  await failsWith(t.useActivity(actor, "Dagger", "cast"), /no activity "cast" on "Dagger".*Stab \(attack, a1\)/);
  await failsWith(t.useActivity(actor, "Mace", "attack"), /no item "Mace" on Test Fighter.*Shield, Dagger/);
});

function mockButton({ hidden = false, disabled = false } = {}) {
  return { offsetParent: hidden ? null : {}, disabled, clicks: 0, click() { this.clicks++; } };
}

test("press clicks the first visible, enabled match; hidden and disabled ones are refused with a reason", async () => {
  const t = kit();
  const hidden = mockButton({ hidden: true });
  const disabled = mockButton({ disabled: true });
  const shown = mockButton();
  const found = { "#kit-plan": [hidden, disabled, shown], "#kit-dash": [hidden, disabled], "#kit-none": [] };
  globalThis.document = { querySelectorAll: s => found[s] ?? [] };
  try {
    assert.equal(await t.press("#kit-plan"), shown);
    assert.equal(shown.clicks, 1);
    assert.equal(hidden.clicks + disabled.clicks, 0, "hidden and disabled not clicked");
    await failsWith(t.press("#kit-dash", { timeout: 30 }), /#kit-dash.*1 hidden, 1 disabled/);
    await failsWith(t.press("#kit-none", { timeout: 30, label: "bar button Dash" }), /bar button Dash.*none on the page/);
    const root = { querySelectorAll: s => (s === "button" ? [shown] : []) };
    assert.equal(await t.press("button", { root }), shown, "searches inside root");
  } finally { delete globalThis.document; }
});

test("cardButton opens the chat tab and presses the card's button", async () => {
  const t = kit();
  const button = mockButton();
  let activated = false;
  ui.chat = { activate: () => { activated = true; } };
  // The selector names the card and the action.
  globalThis.document = { querySelectorAll: s => (s.includes('"m1"') && s.includes('"kit-hit"') ? [button] : []) };
  try {
    assert.equal(await t.cardButton({ id: "m1" }, "kit-hit"), button);
    assert.ok(activated, "chat tab opened");
    assert.equal(button.clicks, 1);
  } finally { delete globalThis.document; delete ui.chat; }
});

test("cardButton expands a collapsed sidebar to press the card's button, then collapses it again", async () => {
  const t = kit();
  const calls = [];
  ui.sidebar = { expanded: false, expand() { calls.push("expand"); this.expanded = true; }, collapse() { calls.push("collapse"); this.expanded = false; } };
  ui.chat = { activate: () => calls.push("chat") };
  const button = mockButton();
  // Drawn only while the sidebar is open.
  globalThis.document = { querySelectorAll: s => (ui.sidebar.expanded && s.includes('"m2"') ? [button] : []) };
  try {
    assert.equal(await t.cardButton({ id: "m2" }, "kit-hit"), button);
    assert.equal(button.clicks, 1, "pressed while open");
    assert.deepEqual(calls, ["expand", "chat", "collapse"]);
    assert.equal(ui.sidebar.expanded, false, "collapsed again");
    calls.length = 0;
    ui.sidebar.expanded = true;
    await t.cardButton({ id: "m2" }, "kit-hit");
    assert.deepEqual(calls, ["chat"], "an open sidebar is left alone");
  } finally { delete globalThis.document; delete ui.chat; delete ui.sidebar; }
});

test("settle waits for the stored position, then for the animation to catch up and stay put", async () => {
  const t = kit();
  const doc = { name: "Test Fighter", x: 100, y: 100, _source: { x: 100, y: 100, elevation: 0 }, parent: { grid: { size: 100 } } };
  setTimeout(() => { doc._source.x = 300; }, 10);
  setTimeout(() => { doc.x = 200; }, 20);
  setTimeout(() => { doc.x = 300; }, 40);
  await t.settle(doc, { at: { col: 3, row: 1 }, quiet: 30, interval: 5 });
  assert.equal(doc.x, 300, "animation finished before settle returned");
  // A move that never arrives fails with where the token is.
  await failsWith(t.settle(doc, { at: { col: 9, row: 1 }, timeout: 40, interval: 5 }), /Test Fighter at 3,1 up 0.*9,1/);
  // An animation that never ends fails too.
  doc._source.x = 500;
  await failsWith(t.settle(doc, { timeout: 60, quiet: 10, interval: 5 }), /settled.*shown at 3,1/);
});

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

const SHA = "0123456789abcdef0123456789abcdef01234567";
const BASE = repo => `https://cdn.jsdelivr.net/gh/usedtp/${repo}@${SHA}/`;

/** Serve branch files by the end of the URL; anything else is a 404. Returns the list of URLs asked for. */
function fakeBranch(files) {
  const asked = [];
  selfTest.dryRunDeps.fetch = async url => {
    asked.push(String(url));
    const key = Object.keys(files).find(k => String(url).endsWith(k));
    if (!key) return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    const v = files[key];
    return { ok: true, status: 200, json: async () => structuredClone(v), text: async () => String(v) };
  };
  return asked;
}

test("dryRun refuses a missing repo or a short commit before fetching anything", async () => {
  let fetched = 0;
  selfTest.dryRunDeps.fetch = async () => { fetched++; return { ok: false }; };
  await assert.rejects(selfTest.dryRun({ sha: SHA }), /repo/);
  await assert.rejects(selfTest.dryRun({ repo: "mod-x", sha: "0123456" }), /40-character/);
  assert.equal(fetched, 0);
});

test("dryRun loads the branch at the commit, merges its lang file, runs the suite tagged with the short commit, whispers it and puts back the installed suite and strings", async () => {
  game.i18n.translations = { MODX: { old: "Old", keep: "Keep" } };
  selfTest.register("mod-x", async t => { await t.step("installed step", async () => t.ok(true)); }, { title: "Mod X" });
  const asked = fakeBranch({
    "module.json": { id: "mod-x", title: "Mod X", languages: [{ lang: "en", path: "lang/en.json" }] },
    "lang/en.json": { MODX: { old: "New", added: "Added" }, NEWGROUP: { deep: { key: "Deep" } } }
  });
  let imported = null; let seenLang = null; let setupArgs = null;
  selfTest.dryRunDeps.importModule = async (url, opts) => {
    imported = { url, source: opts?.source };
    return { dryRunSetup: async args => { setupArgs = args; return { suite: async t => {
      await t.step("branch step", async () => { seenLang = structuredClone(game.i18n.translations.MODX); t.equal(game.i18n.translations.NEWGROUP?.deep?.key, "Deep", "new nested group live"); });
    } }; } };
  };
  const before = whispers.length;
  const r = await selfTest.dryRun({ repo: "mod-x", sha: SHA });
  assert.ok(asked.length && asked.every(u => u.startsWith(BASE("mod-x"))), `only the pinned commit is fetched: ${JSON.stringify(asked)}`);
  assert.deepEqual(imported, { url: `${BASE("mod-x")}scripts/selftest.mjs`, source: undefined }, "another module's selftest.mjs is imported straight from the commit");
  assert.equal(setupArgs?.tag, "0123456");
  assert.deepEqual(seenLang, { old: "New", keep: "Keep", added: "Added" }, "branch strings are live during the run");
  assert.equal(r.kind, "dry-run");
  assert.equal(r.tag, "0123456");
  assert.equal(r.passed, 1, JSON.stringify(r.steps));
  assert.equal(r.steps[0].name, "branch step");
  assert.deepEqual(game.i18n.translations, { MODX: { old: "Old", keep: "Keep" } }, "strings restored after the run, new groups removed");
  const w = whispers.slice(before);
  assert.equal(w.length, 1, "one whisper");
  assert.deepEqual(w[0].whisper, ["gm1"], "whispered to this GM");
  assert.match(w[0].content, /Mod X dry run \(0123456\): 1 passed \/ 0 failed \/ 0 not run/);
  const again = await selfTest.runSuite("mod-x");
  assert.equal(again.steps[0]?.name, "installed step", "the installed suite is registered again after the dry run");
});

test("dryRun of a branch without dryRunSetup saves and whispers a failed result, restores strings and suite, and the next dry run can start", async () => {
  game.i18n.translations = { MODY: { a: "A" } };
  selfTest.register("mod-y", async t => { await t.step("installed y", async () => t.ok(true)); });
  fakeBranch({ "module.json": { id: "mod-y", title: "Mod Y" }, "lang/en.json": { MODY: { a: "B" }, NEWY: { b: "C" } } });
  selfTest.dryRunDeps.importModule = async () => ({ suite: async () => {} });
  const up = uploads.length; const before = whispers.length;
  const r = await selfTest.dryRun({ repo: "mod-y", sha: SHA });
  assert.equal(r.failed, 1);
  assert.match(r.steps[0].error, /dryRunSetup/);
  assert.ok(uploads.slice(up).some(u => /^mod-y-0123456-\d{8}-\d{6}\.json$/.test(u.name) && u.body.failed === 1 && u.body.kind === "dry-run"),
    `failed result saved under the tag: ${JSON.stringify(uploads.slice(up).map(u => u.name))}`);
  assert.match(whispers.slice(before)[0]?.content ?? "", /dryRunSetup/);
  assert.deepEqual(game.i18n.translations, { MODY: { a: "A" } }, "strings restored after a failed dry run");
  assert.equal((await selfTest.runSuite("mod-y")).steps[0]?.name, "installed y", "installed suite untouched by a failed dry run");
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({ suite: async t => { await t.step("ok", async () => t.ok(true)); } }) });
  const next = await selfTest.dryRun({ repo: "mod-y", sha: SHA });
  assert.equal(next?.passed, 1, "a second dry run starts after a failed one");
});

test("a second dryRun while one runs is refused with a notice", async () => {
  fakeBranch({ "module.json": { id: "mod-z", title: "Mod Z" } });
  let release; const gate = new Promise(r => { release = r; });
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({ suite: async t => { await t.step("waits", async () => { await gate; }); } }) });
  let started; const inStep = new Promise(r => { started = r; });
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({ suite: async t => { await t.step("waits", async () => { started(); await gate; }); } }) });
  const first = selfTest.dryRun({ repo: "mod-z", sha: SHA });
  await inStep;
  const notesBefore = notes.length;
  const second = await selfTest.dryRun({ repo: "mod-z", sha: SHA });
  assert.equal(second, null);
  assert.ok(notes.slice(notesBefore).some(n => /dryRunBusy/.test(String(n))), `notice shown: ${JSON.stringify(notes.slice(notesBefore))}`);
  await game.settings.set("usedtp-logger", "selfTestLock", {});
  const stateBefore = structuredClone(store.get("usedtp-logger.selfTestState") ?? {});
  const pending = await selfTest.runPending({ force: true });
  assert.deepEqual(pending, [], "runPending does nothing while a dry run has the branch suite registered");
  assert.deepEqual(store.get("usedtp-logger.selfTestState") ?? {}, stateBefore, "no branch result stored as the installed version");
  release();
  assert.equal((await first).passed, 1);
});

test("dryRun of usedtp-logger runs the branch's own runner, with the branch imports pointed at the installed core", async () => {
  const src = `import { MODULE_ID } from "./core.mjs";\nimport { x } from './other.mjs';\nexport const y = 1;`;
  fakeBranch({ "module.json": { id: "usedtp-logger", title: "usedtp Logger" }, "scripts/selftest.mjs": src });
  let source = null; const calls = [];
  selfTest.dryRunDeps.importModule = async (url, opts) => {
    source = opts?.source;
    return { dryRunSetup: () => ({ suite: async () => {}, runner: {
      register: (id) => calls.push(["register", id]),
      runSuite: async (id, o) => { calls.push(["runSuite", id, o?.tag]); return { moduleId: id, title: "usedtp Logger", kind: "dry-run", tag: o.tag, passed: 8, failed: 0, stepCount: 8, steps: [], redWarnings: [] }; }
    } }) };
  };
  const r = await selfTest.dryRun({ repo: "usedtp-logger", sha: SHA });
  assert.ok(source, "the logger's selftest.mjs is imported from its rewritten source");
  assert.match(source, /from "[^"]*\/scripts\/core\.mjs"/);
  assert.doesNotMatch(source, /cdn\.jsdelivr\.net[^"]*core\.mjs/, "core is the installed copy, not the branch");
  assert.ok(source.includes(`'${BASE("usedtp-logger")}scripts/other.mjs'`), `other relative imports come from the commit: ${source}`);
  assert.deepEqual(calls, [["register", "usedtp-logger"], ["runSuite", "usedtp-logger", "0123456"]]);
  assert.equal(r.passed, 8);
});

test("a red 'does not exist' warning lists who deleted that document, in which step and from which copy", async () => {
  selfTest.register("mod-t", async t => {
    await t.step("deletes twice", async () => {
      Hooks.call("preDeleteActiveEffect", { id: "abcdefghijklmnop", name: "Prone" });
      Hooks.call("preDeleteActiveEffect", { id: "abcdefghijklmnop", name: "Prone" });
      Hooks.call("preDeleteActiveEffect", { id: "zzzzzzzzzzzzzzzz", name: "Other" });
      ui.notifications.warn('ActiveEffect "abcdefghijklmnop" does not exist!');
    });
  });
  const r = await selfTest.runSuite("mod-t");
  const red = r.redWarnings[0];
  assert.equal(red?.step, "deletes twice", JSON.stringify(r.redWarnings));
  assert.equal(red.deletes?.length, 2, `both deletes of that id, not the other one: ${JSON.stringify(red)}`);
  assert.equal(red.deletes[0].name, "Prone");
  assert.equal(red.deletes[0].type, "ActiveEffect");
  assert.equal(red.deletes[0].step, "deletes twice");
  // In Node no copy is under /modules/ or a blob, so traceSource says "other"; live it says branch / installed: <id>.
  assert.equal(red.deletes[0].source, "other");
  assert.ok(red.deletes.every(d => d.name === "Prone"), JSON.stringify(red.deletes));
});

test("the logger's own dryRunSetup runs the kit suite on the branch runner", () => {
  const s = selfTest.dryRunSetup();
  assert.equal(s.suite, selfTest.kitSuite);
  assert.equal(s.runner.runSuite, selfTest.runSuite);
  assert.equal(s.runner.register, selfTest.register);
});

/* ---------- Features and only (B80 Part A) ---------- */

function featureSuite(moduleId) {
  selfTest.register(moduleId, async t => {
    await t.step("s0", async () => t.ok(true));
    await t.feature("a", async () => {
      await t.step("a1", async () => t.ok(true));
      await t.step("a2", async () => t.ok(true));
    });
    await t.feature("b", async () => {
      await t.step("b1", async () => t.ok(true));
    });
  });
}
const names = r => r.steps.map(s => s.name);

test("only one feature: setup and that feature run, the others are skipped whole", async () => {
  featureSuite("mod-only");
  const up = uploads.length;
  const r = await selfTest.runSuite("mod-only", { only: ["b"] });
  assert.deepEqual(names(r), ["s0", "b1"]);
  assert.deepEqual(r.features, ["b"]);
  assert.deepEqual(r.only, ["b"]);
  assert.equal(r.failed, 0);
  assert.deepEqual(uploads.slice(up).find(u => u.name === "mod-only-latest.json")?.body.only, ["b"], "result file carries only");
});

test("no only: everything runs", async () => {
  featureSuite("mod-all");
  const r = await selfTest.runSuite("mod-all");
  assert.deepEqual(names(r), ["s0", "a1", "a2", "b1"]);
  assert.deepEqual(r.features, ["a", "b"]);
  assert.equal(r.only, null);
});

test("only naming an unknown feature fails the run", async () => {
  featureSuite("mod-unk");
  const r = await selfTest.runSuite("mod-unk", { only: ["zzz"] });
  assert.equal(r.failed, 1, JSON.stringify(r.steps));
  assert.equal(r.steps.find(s => s.name === "unknown feature zzz")?.pass, false);
  assert.deepEqual(r.features, []);
  const mixed = await selfTest.runSuite("mod-unk", { only: ["a", "zzz"] });
  assert.deepEqual(names(mixed), ["s0", "a1", "a2", "unknown feature zzz"], "a known feature beside an unknown one runs, and the run still fails");
  assert.equal(mixed.failed, 1, JSON.stringify(mixed.steps));
});

test("an empty only is refused: it would run no feature and pass", async () => {
  featureSuite("mod-empty");
  await assert.rejects(selfTest.runSuite("mod-empty", { only: [] }), /only/);
  await assert.rejects(selfTest.runSuite("mod-empty", { only: "b" }), /only/);
  await assert.rejects(selfTest.dryRun({ repo: "mod-empty", sha: SHA, only: [] }), /only/);
});

test("dryRun passes only on to the runner; the result file and the whisper name it", async () => {
  fakeBranch({ "module.json": { id: "mod-do", title: "Mod DO" } });
  let seen = "not called";
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({
    suite: async t => { await t.step("s0", async () => t.ok(true)); await t.feature("a", async () => { await t.step("a1", async () => t.ok(true)); }); await t.feature("b", async () => { await t.step("b1", async () => t.ok(true)); }); },
    runner: { register: selfTest.register, runSuite: (id, o) => { seen = o.only; return selfTest.runSuite(id, o); } }
  }) });
  const up = uploads.length; const before = whispers.length;
  const r = await selfTest.dryRun({ repo: "mod-do", sha: SHA, only: ["b"] });
  assert.deepEqual(seen, ["b"], "runSuite called with only");
  assert.deepEqual(names(r), ["s0", "b1"]);
  assert.deepEqual(uploads.slice(up).find(u => /^mod-do-0123456-/.test(u.name))?.body.only, ["b"]);
  assert.match(whispers.slice(before)[0].content, /only b/);
});

test("the installed run is full: runPending never uses only", async () => {
  featureSuite("mod-pend");
  await game.settings.set("usedtp-logger", "selfTestLock", {});
  const results = await selfTest.runPending({ force: true, only: ["b"] });
  const r = results.find(x => x.moduleId === "mod-pend");
  assert.deepEqual(names(r), ["s0", "a1", "a2", "b1"]);
  assert.deepEqual(r.features, ["a", "b"]);
  assert.equal(r.only, null);
});

test("a skipped suite run with only stays skipped: no unknown feature failure", async () => {
  selfTest.register("mod-skip", async t => { t.skip("not ready"); });
  const r = await selfTest.runSuite("mod-skip", { only: ["a"] });
  assert.equal(r.skipped, "not ready");
  assert.equal(r.failed, 0, JSON.stringify(r.steps));
});

/* ---------- Parts, resume, not run, left behind (B85 Part 1) ---------- */

/** Serve a parts file (or none) the way Foundry serves Data files. Returns a restore function. */
function serveParts(file) {
  const real = globalThis.fetch;
  globalThis.fetch = async url => (file && String(url).includes(`${file.moduleId}-parts.json`))
    ? { ok: true, json: async () => structuredClone(file) } : { ok: false, status: 404 };
  return () => { globalThis.fetch = real; };
}
const lastParts = (id, from = 0) => uploads.slice(from).filter(u => u.name === `${id}-parts.json`).at(-1)?.body;
const donePart = (over = {}) => ({ passed: 1, failed: 0, notRun: 0, ms: 5, at: "2026-12-03T00:00:00.000Z", ...over });
const partsFile = (moduleId, parts, over = {}) => ({ moduleId, runId: "old", version: "1.0.0", sha: null, kind: "installed", tag: null, parts, ...over });
function abSuite(id) {
  selfTest.register(id, async t => {
    await t.step("s0", async () => t.ok(true));
    await t.feature("a", async () => { await t.step("a1", async () => t.ok(true)); });
    await t.feature("b", async () => { await t.step("b1", async () => t.ok(true)); });
  });
}

test("parts saved: the parts file is uploaded after each feature", async () => {
  abSuite("mod-parts");
  const up = uploads.length;
  await selfTest.runSuite("mod-parts");
  const files = uploads.slice(up).filter(u => u.name === "mod-parts-parts.json");
  assert.equal(files.length, 2, "after a and after b");
  assert.ok(files[0].body.parts.a && !files[0].body.parts.b, `first upload has a only: ${JSON.stringify(files[0].body)}`);
  const last = files.at(-1).body;
  assert.equal(last.parts.a.passed, 1); assert.equal(last.parts.b.passed, 1);
  assert.equal(last.parts.a.failed, 0); assert.equal(last.parts.b.failed, 0);
  assert.equal(last.kind, "installed"); assert.equal(last.version, "1.0.0");
});

test("resume skips a saved feature that passed", async () => {
  abSuite("mod-res");
  const restore = serveParts(partsFile("mod-res", { a: donePart() }));
  const up = uploads.length;
  try {
    const r = await selfTest.runSuite("mod-res", { resume: true });
    assert.deepEqual(names(r), ["s0", "b1"]);
    assert.deepEqual(r.resumed, ["a"]);
    assert.deepEqual(r.features, ["b"]);
    assert.ok(lastParts("mod-res", up).parts.a && lastParts("mod-res", up).parts.b, "the skipped part stays in the file");
  } finally { restore(); }
});

test("resume reruns a failed feature", async () => {
  abSuite("mod-refail");
  const restore = serveParts(partsFile("mod-refail", { a: donePart({ passed: 0, failed: 1 }) }));
  try {
    const r = await selfTest.runSuite("mod-refail", { resume: true });
    assert.ok(names(r).includes("a1"), JSON.stringify(names(r)));
    assert.deepEqual(r.resumed, []);
  } finally { restore(); }
});

test("without resume a saved part changes nothing", async () => {
  abSuite("mod-nores");
  const restore = serveParts(partsFile("mod-nores", { a: donePart() }));
  try {
    const r = await selfTest.runSuite("mod-nores");
    assert.deepEqual(names(r), ["s0", "a1", "b1"]);
    assert.deepEqual(r.resumed, []);
  } finally { restore(); }
});

test("another sha is not resumed; the same sha is", async () => {
  fakeBranch({ "module.json": { id: "mod-sha", title: "Mod SHA" } });
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({ suite: async t => {
    await t.feature("a", async () => { await t.step("a1", async () => t.ok(true)); });
  } }) });
  const file = sha => partsFile("mod-sha", { a: donePart() }, { kind: "dry-run", sha, tag: sha.slice(0, 7) });
  let restore = serveParts(file("f".repeat(40)));
  try {
    const r = await selfTest.dryRun({ repo: "mod-sha", sha: SHA, resume: true });
    assert.deepEqual(names(r), ["a1"]); assert.deepEqual(r.resumed, []);
  } finally { restore(); }
  restore = serveParts(file(SHA));
  try {
    const r = await selfTest.dryRun({ repo: "mod-sha", sha: SHA, resume: true });
    assert.deepEqual(names(r), []); assert.deepEqual(r.resumed, ["a"]);
  } finally { restore(); }
});

test("sweep before resume deletes only documents flagged by another run", async () => {
  const gone = [];
  const doc = (id, run) => ({ id, name: id, flags: run ? { "usedtp-logger": { run } } : {}, delete: async () => gone.push(id) });
  const before = { actors: game.actors, scenes: game.scenes, combats: game.combats, messages: game.messages };
  Object.assign(game, { actors: [doc("F"), doc("G", "old"), doc("H", "now")], scenes: [], combats: [], messages: [] });
  try {
    await selfTest.sweepRuns("now");
    assert.deepEqual(gone, ["G"]);
  } finally { Object.assign(game, before); }
});

test("a resumed run sweeps old run documents before the suite starts", async () => {
  const gone = [];
  const before = game.actors;
  game.actors = [{ id: "L", name: "L", flags: { "usedtp-logger": { run: "old" } }, delete: async () => gone.push("L") }];
  let atStart;
  selfTest.register("mod-sweep", async t => { atStart = [...gone]; await t.step("ok", async () => t.ok(true)); });
  try {
    await selfTest.runSuite("mod-sweep");
    assert.deepEqual(gone, [], "no sweep without resume");
    await selfTest.runSuite("mod-sweep", { resume: true });
    assert.deepEqual(atStart, ["L"]);
  } finally { game.actors = before; }
});

test("actors made by the runner carry the run flag and keep their own flags", async () => {
  let made, runId;
  selfTest.register("mod-flag", async t => { runId = t.runId; made = await t.actor({ name: "X", type: "npc", flags: { other: { a: 1 } } }); });
  await selfTest.runSuite("mod-flag");
  assert.ok(runId);
  assert.equal(made.flags["usedtp-logger"].run, runId);
  assert.equal(made.flags.other.a, 1);
});

test("cards made during a run get the run flag before they are saved", async () => {
  const stamped = [];
  let runId;
  selfTest.register("mod-cardflag", async t => {
    runId = t.runId;
    Hooks.call("preCreateChatMessage", { author: { id: "gm1" }, speaker: {}, updateSource: d => stamped.push(d) });
    Hooks.call("preCreateChatMessage", { author: { id: "someone" }, speaker: {}, updateSource: d => stamped.push({ wrong: d }) });
  });
  await selfTest.runSuite("mod-cardflag");
  assert.deepEqual(stamped, [{ "flags.usedtp-logger.run": runId }]);
});

test("not run: t.notRun ends the step as not run, never as passed", async () => {
  selfTest.register("mod-nr", async t => {
    await t.step("s0", async () => t.ok(true));
    await t.step("layout", async () => { t.notRun("dry run: bar layout"); throw new Error("never reached"); });
  });
  const before = whispers.length;
  const r = await selfTest.runSuite("mod-nr");
  assert.equal(r.notRun, 1);
  assert.equal(r.passed, 1, JSON.stringify(r.steps));
  assert.equal(r.failed, 0, JSON.stringify(r.steps));
  assert.notEqual(r.steps[1].pass, true);
  assert.deepEqual(r.notRunSteps, [{ name: "layout", reason: "dry run: bar layout" }]);
  await selfTest.runPending({ force: true });
  assert.match(whispers.slice(before).at(-1).content, /1 passed \/ 0 failed \/ 1 not run/);
});

test("not run is kept in the part, and a resumed part still reports it", async () => {
  selfTest.register("mod-nrp", async t => {
    await t.feature("a", async () => { await t.step("layout", async () => t.notRun("installed run only")); });
  });
  const up = uploads.length;
  await selfTest.runSuite("mod-nrp");
  const saved = lastParts("mod-nrp", up);
  assert.equal(saved.parts.a.notRun, 1); assert.equal(saved.parts.a.passed, 0);
  const restore = serveParts({ ...saved, moduleId: "mod-nrp" });
  try {
    const r = await selfTest.runSuite("mod-nrp", { resume: true });
    assert.deepEqual(r.resumed, ["a"]);
    assert.equal(r.notRun, 1);
    assert.equal(r.passed, 0);
    const again = await selfTest.runSuite("mod-nrp", { resume: true, layout: true });
    assert.deepEqual(again.resumed, [], "asking for layout steps reruns a part that skipped some");
  } finally { restore(); }
});

test("left behind: a non-empty afterFeature diff fails a step named after the feature", async () => {
  const asked = [];
  selfTest.register("mod-left", async t => {
    t.afterFeature = async id => { asked.push(id); return id === "a" ? ["effect Prone on fighter"] : []; };
    await t.feature("a", async () => { await t.step("a1", async () => t.ok(true)); });
    await t.feature("b", async () => { await t.step("b1", async () => t.ok(true)); });
  });
  const up = uploads.length;
  const r = await selfTest.runSuite("mod-left");
  assert.deepEqual(asked, ["a", "b"]);
  assert.deepEqual(names(r), ["a1", "left behind: a", "b1"]);
  assert.match(r.steps[1].error, /Prone/);
  assert.equal(r.failed, 1);
  assert.equal(lastParts("mod-left", up).parts.a.failed, 1, "so a resume runs it again");
});

test("a feature that throws outside a step is saved as failed", async () => {
  selfTest.register("mod-throw", async t => { await t.feature("a", async () => { throw new Error("boom"); }); });
  const up = uploads.length;
  const r = await selfTest.runSuite("mod-throw");
  assert.equal(r.failed, 1);
  assert.equal(lastParts("mod-throw", up).parts.a.failed, 1);
});

test("dryRun passes layout on; a suite sees it", async () => {
  fakeBranch({ "module.json": { id: "mod-lay", title: "Mod LAY" } });
  const seen = [];
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({ suite: async t => { seen.push(t.layout); } }) });
  await selfTest.dryRun({ repo: "mod-lay", sha: SHA });
  await selfTest.dryRun({ repo: "mod-lay", sha: SHA, layout: true });
  assert.deepEqual(seen, [false, true]);
});

test("installed run never resumes", async () => {
  abSuite("mod-inst");
  await game.settings.set("usedtp-logger", "selfTestLock", {});
  const restore = serveParts(partsFile("mod-inst", { a: donePart(), b: donePart() }));
  try {
    const r = (await selfTest.runPending({ force: true })).find(x => x.moduleId === "mod-inst");
    assert.deepEqual(r.features, ["a", "b"]);
    assert.deepEqual(r.resumed, []);
  } finally { restore(); }
});

/* ---------- 1.5.0 review: resume must never turn a failure or a step that never ran into green ---------- */

test("an id used twice in one run: a failure in the first block is kept, and the second block still runs", async () => {
  selfTest.register("mod-twice", async t => {
    await t.feature("a", async () => { await t.step("bad", async () => t.ok(false, "first block fails")); });
    await t.feature("a", async () => { await t.step("good", async () => t.ok(true)); });
  });
  const up = uploads.length;
  const r = await selfTest.runSuite("mod-twice");
  assert.deepEqual(names(r), ["bad", "good"]);
  const part = lastParts("mod-twice", up).parts.a;
  assert.equal(part.failed, 1, JSON.stringify(part));
  assert.equal(part.passed, 1, JSON.stringify(part));
  const resumed = await selfTest.runSuite("mod-twice", { resume: true });
  assert.deepEqual(names(resumed), ["bad", "good"], "no saved part: both blocks run on resume too");
  assert.equal(resumed.failed, 1);
});

test("a feature that skips the suite is never saved as passed", async () => {
  let skip = true;
  selfTest.register("mod-skipf", async t => {
    await t.feature("a", async () => { if (skip) return t.skip("no pack"); await t.step("a1", async () => t.ok(true)); });
  });
  const up = uploads.length;
  const first = await selfTest.runSuite("mod-skipf");
  assert.equal(first.skipped, "no pack");
  const saved = lastParts("mod-skipf", up);
  assert.equal(saved?.parts?.a, undefined, JSON.stringify(saved));
  skip = false;
  const restore = serveParts(saved ? { ...saved, moduleId: "mod-skipf" } : null);
  try {
    const r = await selfTest.runSuite("mod-skipf", { resume: true });
    assert.deepEqual(names(r), ["a1"]);
    assert.deepEqual(r.resumed, []);
  } finally { restore(); }
});

test("installed parts of another version, or of a dry run, are not resumed", async () => {
  for (const [id, over] of [["mod-oldver", { version: "0.9.0" }], ["mod-otherkind", { kind: "dry-run", sha: SHA }]]) {
    abSuite(id);
    const restore = serveParts(partsFile(id, { a: donePart() }, over));
    try {
      const r = await selfTest.runSuite(id, { resume: true });
      assert.deepEqual(names(r), ["s0", "a1", "b1"], id);
      assert.deepEqual(r.resumed, [], id);
    } finally { restore(); }
  }
});

test("sweep removes old-run cards, combats and scenes too", async () => {
  const gone = [];
  const doc = id => ({ id, flags: { "usedtp-logger": { run: "old" } }, delete: async () => gone.push(id) });
  const before = { actors: game.actors, scenes: game.scenes, combats: game.combats, messages: game.messages };
  Object.assign(game, { actors: [], scenes: { contents: [doc("S")] }, combats: [doc("C")], messages: { contents: [doc("M")] } });
  try {
    await selfTest.sweepRuns("now");
    assert.deepEqual(gone, ["M", "C", "S"]);
  } finally { Object.assign(game, before); }
});

test("scenes and combats made by the runner carry the run flag", async () => {
  const made = {};
  const before = { Scene: globalThis.Scene, Combat: globalThis.Combat, canvas: globalThis.canvas };
  globalThis.Scene = { create: async d => { made.scene = d; return { id: "sc", ...d, view: async () => { globalThis.canvas = { ready: true, scene: { id: "sc" } }; }, delete: async () => {} }; } };
  globalThis.Combat = { create: async d => { made.combat = d; return { id: "co", ...d, createEmbeddedDocuments: async () => [], startCombat: async () => {}, delete: async () => {} }; } };
  let runId;
  selfTest.register("mod-sc", async t => { runId = t.runId; await t.scene(); await t.combat([]); });
  try {
    const r = await selfTest.runSuite("mod-sc");
    assert.equal(r.failed, 0, JSON.stringify(r.steps));
    assert.equal(made.scene.flags["usedtp-logger"].run, runId);
    assert.equal(made.combat.flags["usedtp-logger"].run, runId);
  } finally { Object.assign(globalThis, before); }
});

test("both whispers list what did not run; the stored state counts it; a throwing afterFeature fails the feature", async () => {
  selfTest.register("mod-wh", async t => {
    t.afterFeature = async () => { throw new Error("cannot compare"); };
    await t.feature("a", async () => { await t.step("layout", async () => t.notRun("dry run: bar layout")); });
  });
  await game.settings.set("usedtp-logger", "selfTestLock", {});
  const before = whispers.length;
  const r = (await selfTest.runPending({ force: true })).find(x => x.moduleId === "mod-wh");
  assert.equal(r.failed, 1, JSON.stringify(r.steps));
  assert.match(r.steps.find(s => s.name === "left behind: a").error, /cannot compare/);
  assert.match(whispers.slice(before).at(-1).content, /NOT RUN<\/b> layout: dry run: bar layout/);
  assert.equal(store.get("usedtp-logger.selfTestState")["mod-wh"].notRun, 1);
  fakeBranch({ "module.json": { id: "mod-whd", title: "Mod WHD" } });
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({ suite: async t => { await t.step("layout", async () => t.notRun("dry run: bar layout")); } }) });
  const mark = whispers.length;
  await selfTest.dryRun({ repo: "mod-whd", sha: SHA });
  assert.match(whispers.slice(mark)[0].content, /NOT RUN<\/b> layout: dry run: bar layout/);
});

/* ---------- Rerun after a fix (B96, 17-test-process Part 8): steps, upTo, feature on each step, @steps parts ---------- */

function stepsSuite(id, features = { a: ["a1", "a2", "a3"] }) {
  selfTest.register(id, async t => {
    await t.step("s0", async () => t.ok(true));
    for (const [f, list] of Object.entries(features)) {
      await t.feature(f, async () => { for (const n of list) await t.step(n, async () => t.ok(true)); });
    }
  });
}

test("step has feature: each record names the feature it ran in, null for setup", async () => {
  selfTest.register("mod-feat", async t => {
    await t.step("s0", async () => t.ok(true));
    await t.feature("a", async () => { await t.step("a1", async () => t.ok(true)); await t.step("bad", async () => t.ok(false)); await t.step("nr", async () => t.notRun("no")); });
    await t.step("after", async () => t.ok(true));
  });
  const r = await selfTest.runSuite("mod-feat");
  assert.deepEqual(r.steps.map(s => s.feature), [null, "a", "a", "a", null]);
});

test("step has feature: a left behind record names its feature", async () => {
  selfTest.register("mod-featleft", async t => {
    t.afterFeature = async () => ["effect Prone"];
    await t.feature("a", async () => { await t.step("a1", async () => t.ok(true)); });
  });
  const r = await selfTest.runSuite("mod-featleft");
  assert.deepEqual(r.steps.map(s => [s.name, s.feature]), [["a1", "a"], ["left behind: a", "a"]]);
});

test("steps runs only named: setup and the named step; the others leave no record", async () => {
  stepsSuite("mod-steps", { a: ["a1", "a2", "a3"], b: ["b1"] });
  const r = await selfTest.runSuite("mod-steps", { only: ["a"], steps: ["a2"] });
  assert.deepEqual(names(r), ["s0", "a2"]);
  assert.equal(r.passed, 2);
  assert.equal(r.stepCount, 2);
  assert.deepEqual(r.stepsNotFound, []);
});

test("shared name runs all", async () => {
  stepsSuite("mod-shared", { a: ["x", "y", "x"] });
  const r = await selfTest.runSuite("mod-shared", { only: ["a"], steps: ["x"] });
  assert.deepEqual(names(r), ["s0", "x", "x"]);
});

test("upTo stops after the named step", async () => {
  stepsSuite("mod-upto");
  const r = await selfTest.runSuite("mod-upto", { only: ["a"], steps: ["a2"], upTo: true });
  assert.deepEqual(names(r), ["s0", "a1", "a2"]);
});

test("upTo on one entry: up to it, then only the other named steps", async () => {
  stepsSuite("mod-mixed", { a: ["a1", "a2", "a3", "a4", "a5"] });
  const r = await selfTest.runSuite("mod-mixed", { only: ["a"], steps: [{ name: "a2", upTo: true }, "a4"] });
  assert.deepEqual(names(r), ["s0", "a1", "a2", "a4"]);
});

test("upTo with two targets in one feature runs up to the last of them", async () => {
  stepsSuite("mod-two", { a: ["a1", "a2", "a3", "a4"] });
  const r = await selfTest.runSuite("mod-two", { only: ["a"], steps: ["a1", "a3"], upTo: true });
  assert.deepEqual(names(r), ["s0", "a1", "a2", "a3"]);
});

test("upTo entry with a feature stops only inside that feature", async () => {
  stepsSuite("mod-scope", { a: ["a1", "a2"], b: ["b1", "b2", "b3"] });
  const r = await selfTest.runSuite("mod-scope", { only: ["a", "b"], steps: ["a1", { name: "b2", upTo: true, feature: "b" }] });
  assert.deepEqual(names(r), ["s0", "a1", "b1", "b2"]);
});

test("upTo still runs afterFeature for that feature", async () => {
  const asked = [];
  selfTest.register("mod-uptoafter", async t => {
    t.afterFeature = async id => { asked.push(id); return []; };
    await t.feature("a", async () => { await t.step("a1", async () => t.ok(true)); await t.step("a2", async () => t.ok(true)); });
  });
  const r = await selfTest.runSuite("mod-uptoafter", { only: ["a"], steps: ["a1"], upTo: true });
  assert.deepEqual(names(r), ["a1"]);
  assert.deepEqual(asked, ["a"]);
});

test("steps needs only", async () => {
  stepsSuite("mod-needs");
  await assert.rejects(selfTest.runSuite("mod-needs", { steps: ["a2"] }), /steps needs only/);
  await assert.rejects(selfTest.dryRun({ repo: "mod-needs", sha: SHA, steps: ["a2"] }), /steps needs only/);
});

test("an empty or malformed steps list is refused", async () => {
  stepsSuite("mod-badsteps");
  for (const steps of [[], "a2", [""], [{ upTo: true }]]) {
    await assert.rejects(selfTest.runSuite("mod-badsteps", { only: ["a"], steps }), /steps must be/, JSON.stringify(steps));
  }
});

test("step not found is listed and fails the run", async () => {
  stepsSuite("mod-nf", { a: ["a1"] });
  const r = await selfTest.runSuite("mod-nf", { only: ["a"], steps: ["zz"] });
  assert.deepEqual(r.stepsNotFound, ["zz"]);
  assert.equal(r.failed, 1, JSON.stringify(r.steps));
  assert.deepEqual(r.steps.filter(s => s.pass === false).map(s => s.name), ["step not found: zz"]);
});

test("a skipped suite run with steps reports nothing as not found", async () => {
  selfTest.register("mod-nfskip", async t => { t.skip("not ready"); });
  const r = await selfTest.runSuite("mod-nfskip", { only: ["a"], steps: ["a1"] });
  assert.equal(r.failed, 0, JSON.stringify(r.steps));
  assert.deepEqual(r.stepsNotFound, []);
});

test("steps part kept apart: a steps run never counts as its area passing", async () => {
  stepsSuite("mod-apart");
  const up = uploads.length;
  await selfTest.runSuite("mod-apart", { only: ["a"], steps: ["a2"] });
  const saved = lastParts("mod-apart", up);
  assert.equal(saved.parts.a, undefined, JSON.stringify(saved.parts));
  assert.deepEqual(saved.parts["a@steps"].steps, ["a2"]);
  assert.equal(saved.parts["a@steps"].failed, 0);
  const restore = serveParts(saved);
  try {
    const next = uploads.length;
    const r = await selfTest.runSuite("mod-apart", { only: ["a"], resume: true });
    assert.deepEqual(names(r), ["s0", "a1", "a2", "a3"]);
    assert.deepEqual(r.resumed, []);
    assert.deepEqual(Object.keys(lastParts("mod-apart", next).parts).sort(), ["a", "a@steps"]);
  } finally { restore(); }
});

test("steps run resumes a passed @steps part with the same list, and only that", async () => {
  stepsSuite("mod-sres");
  const up = uploads.length;
  await selfTest.runSuite("mod-sres", { only: ["a"], steps: ["a2"] });
  const restore = serveParts(lastParts("mod-sres", up));
  try {
    const r = await selfTest.runSuite("mod-sres", { only: ["a"], steps: ["a2"], resume: true });
    assert.deepEqual(names(r), ["s0"]);
    assert.deepEqual(r.resumed, ["a@steps"]);
    assert.deepEqual(r.stepsNotFound, [], "the resumed part's steps were found before");
    assert.equal(r.failed, 0);
    const other = await selfTest.runSuite("mod-sres", { only: ["a"], steps: ["a3"], resume: true });
    assert.deepEqual(names(other), ["s0", "a3"], "another list is not resumed");
    const upTo = await selfTest.runSuite("mod-sres", { only: ["a"], steps: ["a2"], upTo: true, resume: true });
    assert.deepEqual(names(upTo), ["s0", "a1", "a2"], "alone passing is not upTo passing");
  } finally { restore(); }
});

test("a failed @steps part and an area part are not resumed by a steps run", async () => {
  stepsSuite("mod-sfail");
  const restore = serveParts(partsFile("mod-sfail", { a: donePart(), "a@steps": donePart({ failed: 1, steps: ["a2"], found: ["a2"] }) }));
  try {
    const r = await selfTest.runSuite("mod-sfail", { only: ["a"], steps: ["a2"], resume: true });
    assert.deepEqual(names(r), ["s0", "a2"]);
    assert.deepEqual(r.resumed, []);
  } finally { restore(); }
});

test("dryRun passes steps and upTo on to the runner", async () => {
  fakeBranch({ "module.json": { id: "mod-dst", title: "Mod DST" } });
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({
    suite: async t => { await t.feature("a", async () => { for (const n of ["a1", "a2", "a3"]) await t.step(n, async () => t.ok(true)); }); }
  }) });
  assert.deepEqual(names(await selfTest.dryRun({ repo: "mod-dst", sha: SHA, only: ["a"], steps: ["a2"] })), ["a2"]);
  assert.deepEqual(names(await selfTest.dryRun({ repo: "mod-dst", sha: SHA, only: ["a"], steps: ["a2"], upTo: true })), ["a1", "a2"]);
});

test("a resumed steps run still reports the step that was never found", async () => {
  stepsSuite("mod-nfres", { a: ["a1"] });
  const up = uploads.length;
  await selfTest.runSuite("mod-nfres", { only: ["a"], steps: ["a1", "zz"] });
  const restore = serveParts(lastParts("mod-nfres", up));
  try {
    const r = await selfTest.runSuite("mod-nfres", { only: ["a"], steps: ["a1", "zz"], resume: true });
    assert.deepEqual(r.resumed, ["a@steps"]);
    assert.deepEqual(r.stepsNotFound, ["zz"]);
    assert.equal(r.failed, 1, JSON.stringify(r.steps));
  } finally { restore(); }
});

// UL-2: step and afterFeature timeouts must not leave timers behind.
const timers = () => process.getActiveResourcesInfo().filter(r => r === "Timeout").length;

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

// The logger batches info entries behind a 30 s flush timer. Flush at the end so Node can exit.
after(async () => { await flush(); });
