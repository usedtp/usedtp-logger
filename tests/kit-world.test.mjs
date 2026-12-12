// Test kit v2 (installWorld): documents, hooks, permissions, uuids, rolls, settle and the logger bridge.
// Each case states the Foundry v14 behaviour it copies; the live step "kit matches Foundry" checks the same on real Foundry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { installWorld, installFoundry, Actor, ChatMessage, Roll, utils } from "../test-support/kit.mjs";

const world = (o = {}) => installWorld({ users: [{ id: "gm", name: "GM", isGM: true }, { id: "p1", name: "P1" }, { id: "p2", name: "P2" }], ...o });
const record = (...names) => {
  const fired = [];
  for (const n of names) Hooks.on(n, (doc, a, b, c) => { fired.push([n, doc.id, n.startsWith("update") || n.startsWith("preUpdate") ? a : undefined]); });
  return fired;
};

test("v1 bug fixed: env.doc with id undefined gets a fresh id", () => {
  const env = installFoundry();
  const a = env.doc({ id: undefined, name: "a" }), b = env.doc({ id: undefined, name: "b" });
  assert.ok(a.id && b.id);
  assert.notEqual(a.id, b.id);
});

test("an embedded item created through the API fires preCreateItem and createItem with the user id", async () => {
  const env = world();
  const hero = env.actor({ name: "Hero" });
  const seen = [];
  Hooks.on("preCreateItem", (item, data, options, uid) => seen.push(["pre", item.parent === hero, data.name, uid]));
  Hooks.on("createItem", (item, options, uid) => seen.push(["post", item.actor === hero, item.name, uid]));
  const [dagger] = await hero.createEmbeddedDocuments("Item", [{ name: "Dagger", type: "weapon" }]);
  assert.deepEqual(seen, [["pre", true, "Dagger", "gm"], ["post", true, "Dagger", "gm"]]);
  assert.equal(hero.items.get(dagger.id), dagger);
  assert.equal(dagger.uuid, `Actor.${hero.id}.Item.${dagger.id}`);
});

test("a pre hook returning false cancels the operation", async () => {
  const env = world();
  const hero = env.actor({ name: "Hero" });
  Hooks.on("preCreateItem", () => false);
  assert.deepEqual(await hero.createEmbeddedDocuments("Item", [{ name: "Dagger" }]), []);
  assert.equal(hero.items.size, 0);
});

test("toObject keeps _id; creating from it makes a new id unless keepId", async () => {
  const env = world();
  const hero = env.actor({ name: "Hero", items: [{ id: "dag", name: "Dagger" }] });
  const data = hero.items.get("dag").toObject();
  assert.equal(data._id, "dag");
  const [copy] = await hero.createEmbeddedDocuments("Item", [data]);
  assert.notEqual(copy.id, "dag");
  const other = env.actor({ name: "Other" });
  const [kept] = await other.createEmbeddedDocuments("Item", [data], { keepId: true });
  assert.equal(kept.id, "dag");
});

test("actor.toObject includes its items as an array", () => {
  const env = world();
  const hero = env.actor({ name: "Hero", items: [{ id: "dag", name: "Dagger" }] });
  assert.deepEqual(hero.toObject().items.map(i => i._id), ["dag"]);
});

test("update expands dotted keys, merges deeply, and fires the hooks with only what changed", async () => {
  const env = world();
  const hero = env.actor({ name: "Hero", system: { hp: { value: 5, max: 10 } } });
  const fired = record("preUpdateActor", "updateActor");
  await hero.update({ "system.hp.value": 7, name: "Hero" });
  assert.deepEqual(hero.system.hp, { value: 7, max: 10 });
  assert.deepEqual(fired.map(f => f[2]), [{ system: { hp: { value: 7 } }, _id: hero.id }, { system: { hp: { value: 7 } }, _id: hero.id }]);
});

test("an update that changes nothing fires no update hook and returns undefined", async () => {
  const env = world();
  const hero = env.actor({ name: "Hero" });
  const fired = record("updateActor");
  assert.equal(await hero.update({ name: "Hero" }), undefined);
  assert.deepEqual(fired, []);
});

test('"-=key" removes a flag; unsetFlag does the same', async () => {
  const env = world();
  const hero = env.actor({ name: "Hero", flags: { mod: { a: 1, b: 2, c: 3 } } });
  await hero.update({ "flags.mod.-=a": null });
  await hero.unsetFlag("mod", "b");
  assert.deepEqual(hero.flags.mod, { c: 3 });
  assert.equal(hero.getFlag("mod", "a"), undefined);
  await hero.setFlag("mod", "deep.x", 1);
  assert.equal(hero.getFlag("mod", "deep.x"), 1);
});

test('update hooks see a deleted key as Foundry v14 does: key: ForcedDeletion, not "-=key"', async () => {
  const env = world();
  const hero = env.actor({ name: "Hero", flags: { mod: { a: 1, b: 2 } } });
  const fired = record("preUpdateActor", "updateActor");
  await hero.update({ "flags.mod.-=a": null, "flags.mod.c": 3 });
  for (const [, , changes] of fired) {
    assert.equal(JSON.stringify(changes.flags.mod), '{"c":3,"a":{"__$OPERATOR$__":"ForcedDeletion"}}');
    assert.ok(utils.isDeletion(changes.flags.mod.a));
    assert.ok(!("-=a" in changes.flags.mod));
  }
  assert.ok(utils.isDeletion(env.updates.at(-1).changes.flags.mod.a), "env.updates records it the same way");
  assert.deepEqual(hero.flags.mod, { b: 2, c: 3 });
});

test("key: _del deletes the key, like \"-=key\"; mergeObject takes applyOperators", async () => {
  const env = world();
  const hero = env.actor({ name: "Hero", flags: { mod: { a: 1, b: 2 } } });
  assert.ok(_del instanceof foundry.data.operators.ForcedDeletion);
  await hero.update({ "flags.mod.a": _del });
  assert.deepEqual(hero.flags.mod, { b: 2 });
  assert.equal(await hero.update({ "flags.mod.a": _del }), undefined, "deleting a missing key changes nothing");
  assert.deepEqual(foundry.utils.mergeObject({ k1: 1, k2: 2 }, { k1: _del }, { applyOperators: true }), { k2: 2 });
});

test("an update that changes nothing fires preUpdate only, with what was asked, and returns undefined", async () => {
  const env = world();
  const hero = env.actor({ name: "Hero", flags: { mod: { c: 3 } } });
  const fired = record("preUpdateActor", "updateActor");
  assert.equal(await hero.update({ "flags.mod.c": 3 }), undefined);
  assert.deepEqual(fired.map(f => f[0]), ["preUpdateActor"]);
  assert.deepEqual(fired[0][2], { flags: { mod: { c: 3 } }, _id: hero.id });
  assert.equal(env.updates.length, 0);
});

test("a preUpdate handler that adds a change to a no-change update gets it saved", async () => {
  const env = world();
  const hero = env.actor({ name: "Hero", flags: { mod: { c: 3 } } });
  Hooks.on("preUpdateActor", (doc, changes) => { changes.flags.mod.d = 4; });
  const fired = record("updateActor");
  assert.equal(await hero.update({ "flags.mod.c": 3 }), hero);
  assert.deepEqual(hero.flags.mod, { c: 3, d: 4 });
  assert.deepEqual(fired[0][2], { flags: { mod: { d: 4 } }, _id: hero.id });
});

test("deleting fires preDelete and delete hooks and removes the document", async () => {
  const env = world();
  const hero = env.actor({ name: "Hero", items: [{ id: "dag", name: "Dagger" }] });
  const fired = record("preDeleteItem", "deleteItem");
  await hero.items.get("dag").delete();
  assert.deepEqual(fired.map(f => f[0]), ["preDeleteItem", "deleteItem"]);
  assert.equal(hero.items.size, 0);
  assert.deepEqual(env.deleted, ["dag"]);
});

test("a player cannot update or delete what they do not own; the owner and the GM can", async () => {
  const env = world({ me: "p1" });
  const mine = env.actor({ name: "Mine", owners: ["p1"], items: [{ id: "i1", name: "Rope" }] });
  const theirs = env.actor({ name: "Theirs", owners: ["p2"], items: [{ id: "i2", name: "Torch" }] });
  await mine.items.get("i1").update({ name: "Long rope" });
  await assert.rejects(theirs.update({ name: "Mine now" }), /lacks permission to update Actor/);
  await assert.rejects(theirs.items.get("i2").delete(), /lacks permission to delete Item/);
  await assert.rejects(Actor.create({ name: "New" }), /lacks permission to create/);
  env.setUser("gm");
  await theirs.items.get("i2").delete();
});

test("a token's ownership is its actor's", () => {
  const env = world({ me: "p1" });
  const scene = env.scene();
  const tok = env.token(scene, env.actor({ name: "Hero", owners: ["p1"] }));
  const foe = env.token(scene, env.actor({ name: "Foe" }));
  assert.equal(tok.isOwner, true);
  assert.equal(foe.isOwner, false);
  assert.equal(tok.uuid, `Scene.${scene.id}.Token.${tok.id}`);
});

test("fromUuid and fromUuidSync find world and embedded documents", async () => {
  const env = world();
  const hero = env.actor({ name: "Hero", items: [{ id: "dag", name: "Dagger" }] });
  const scene = env.scene();
  const tok = env.token(scene, hero);
  assert.equal(fromUuidSync(hero.uuid), hero);
  assert.equal(fromUuidSync(`Actor.${hero.id}.Item.dag`), hero.items.get("dag"));
  assert.equal(await fromUuid(tok.uuid), tok);
  assert.equal(fromUuidSync("Actor.nope"), null);
  assert.equal(fromUuidSync("Compendium.x.y.Item.z"), null);
});

test("anyone can post a chat message; its author is the user and it belongs to them", async () => {
  const env = world({ me: "p1" });
  const hero = env.actor({ name: "Hero", owners: ["p1"] });
  const msg = await ChatMessage.create({ content: "hi", speaker: ChatMessage.getSpeaker({ actor: hero }) });
  assert.equal(msg.author.id, "p1");
  assert.equal(msg.isAuthor, true);
  assert.equal(msg.speaker.alias, "Hero");
  assert.equal(msg.toObject().author, "p1");
  assert.equal(game.messages.get(msg.id), msg);
  env.setUser("p2");
  assert.equal(msg.isOwner, false);
  await assert.rejects(msg.delete(), /lacks permission/);
});

test("a whisper is visible to its recipients, its author and the GM only", () => {
  const env = world({ me: "p1" });
  const msg = env.message({ content: "psst", whisper: ["gm"] });
  assert.equal(msg.visible, true, "author");
  env.setUser("p2");
  assert.equal(msg.visible, false);
  env.setUser("gm");
  assert.equal(msg.visible, true);
});

test("rolls come out as queued, else each die at its average rounded up", async () => {
  const env = world();
  env.queueRolls(17);
  const a = await new Roll("1d20 + @mod", { mod: 3 }).evaluate();
  assert.equal(a.total, 17);
  assert.equal(a.dice[0].faces, 20);
  const b = await new Roll("2d6 + 1").evaluate();
  assert.equal(b.total, 9);
  await assert.rejects(b.evaluate(), /already been evaluated/);
  const msg = await b.toMessage({ flavor: "x" });
  assert.equal(msg.rolls[0], b);
  assert.deepEqual(env.rolls, [a, b]);
});

test("settle waits for async hook handlers and throws the first error a handler raised", async () => {
  const env = world();
  const hero = env.actor({ name: "Hero" });
  let done = false;
  Hooks.on("updateActor", async () => { await new Promise(r => setTimeout(r, 5)); done = true; });
  await hero.update({ name: "Hero 2" });
  assert.equal(done, false);
  await env.settle();
  assert.equal(done, true);
  Hooks.on("updateActor", () => { throw new Error("handler broke"); });
  await hero.update({ name: "Hero 3" });
  await assert.rejects(env.settle(), /hook updateActor threw: handler broke/);
});

test("fake timers: advance runs timers and settles what they start", async t => {
  const env = world();
  const clock = env.fakeTimers(t);
  const hero = env.actor({ name: "Hero" });
  setTimeout(() => hero.update({ name: "Later" }), 400);
  await clock.advance(399);
  assert.equal(hero.name, "Hero");
  await clock.advance(1);
  assert.equal(hero.name, "Later");
});

test("the template diag.mjs path reaches the stub logger, and report answers the outcome a test sets", async () => {
  const env = world();
  const log = globalThis.UsedtpLogger.forModule("mod-a", { title: "Mod A" });
  assert.equal(await log.report("error", { comment: "x" }), "logged");
  env.setReportOutcome("rejected");
  assert.equal(await log.report("error", {}), "rejected");
  assert.throws(() => env.setReportOutcome("saved"), /must be one of/);
  assert.equal(globalThis.UsedtpLogger.forModule("mod-a"), log, "one logger per module");
});

test("guard logs '<label> failed', notifies, and honours fallback and rethrow, as the real Logger", async () => {
  const env = world();
  const log = globalThis.UsedtpLogger.forModule("mod-a");
  assert.equal(await log.guard("save", () => { throw new Error("x"); }, { fallback: 0 }), 0);
  assert.equal(env.logged.at(-1).msg, "save failed");
  assert.equal(env.notes.length, 1);
  await log.guard("quiet", () => { throw new Error("y"); }, { notify: false });
  assert.equal(env.notes.length, 1);
  await assert.rejects(log.guard("loud", () => { throw new Error("z"); }, { rethrow: true }), /z/);
});

test("UsedtpLogger.gm is the real GM request helper: a player's request runs on the GM with the true sender", async () => {
  const env = world({ me: "p1" });
  let sender = null;
  env.setUser("gm");
  UsedtpLogger.gm.register("mod-a", "ping", { validate: d => d?.n === 1, handler: (d, s) => { sender = s.id; return "pong"; } });
  env.setUser("p1");
  assert.deepEqual(await UsedtpLogger.gm.request("mod-a", "ping", { n: 1, from: "gm" }), { ok: true, value: "pong" });
  assert.equal(sender, "p1");
  assert.deepEqual(await UsedtpLogger.gm.request("mod-a", "ping", { n: 2 }), { ok: false, reason: "invalid" });
});

test("a scene on the canvas lists its tokens as placeables with their documents", () => {
  const env = world();
  const scene = env.scene({ name: "Cave" });
  const tok = env.token(scene, env.actor({ name: "Hero" }), { x: 200, y: 100 });
  assert.equal(canvas.scene, scene);
  assert.equal(game.scenes.viewed, scene);
  assert.equal(canvas.tokens.placeables[0].document, tok);
  assert.deepEqual(tok.object.center, { x: 250, y: 150 });
  assert.equal(tok.actor.getActiveTokens(false, true)[0], tok);
});

test("installing again starts from an empty world", () => {
  world().actor({ name: "Old" });
  world();
  assert.equal(game.actors.size, 0);
  assert.equal(canvas.scene, null);
  assert.deepEqual(canvas.tokens.placeables, []);
});
