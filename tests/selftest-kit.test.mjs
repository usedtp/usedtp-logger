import { test } from "node:test";
import assert from "node:assert/strict";
import { kit, failsWith, mockActor, mockItem, mockButton, names } from "./helpers/selftest-env.mjs";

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
