import { test } from "node:test";
import assert from "node:assert/strict";
import { installFoundry, escapeHTML, OWNERSHIP } from "../test-support/foundry-mock.mjs";

test("escapeHTML escapes the five HTML characters, and foundry.utils uses it", () => {
  installFoundry();
  assert.equal(escapeHTML(`<b a="1">'x' & y</b>`), "&lt;b a=&quot;1&quot;&gt;&#x27;x&#x27; &amp; y&lt;/b&gt;");
  assert.equal(foundry.utils.escapeHTML("<i>"), "&lt;i&gt;");
  assert.equal(escapeHTML(null), "");
});

test("users: a GM and a player by default; setUser switches game.user; activeGM is the active GM", () => {
  const env = installFoundry();
  assert.equal(game.user.id, "gm1");
  assert.equal(game.user.isGM, true);
  env.setUser("p1");
  assert.equal(game.user.id, "p1");
  assert.equal(game.user.isGM, false);
  assert.equal(game.users.activeGM.id, "gm1");
  assert.equal(game.users.get("p1").name, "Player");
  assert.equal(game.users.filter(u => u.isGM).length, 1);
});

test("documents: ownership decides isOwner and testUserPermission for the current user", () => {
  const env = installFoundry();
  const mine = env.doc({ name: "Hero" }, { ownership: { default: OWNERSHIP.NONE, p1: OWNERSHIP.OWNER } });
  const theirs = env.doc({ name: "Goblin" }, { ownership: { default: OWNERSHIP.LIMITED } });
  env.setUser("p1");
  assert.equal(mine.isOwner, true);
  assert.equal(theirs.isOwner, false);
  assert.equal(theirs.testUserPermission(game.user, "LIMITED"), true);
  assert.equal(theirs.testUserPermission(game.user, "OBSERVER"), false);
  env.setUser("gm1");
  assert.equal(theirs.isOwner, true, "a GM owns everything");
});

test("documents: update merges dotted keys and records the call; delete marks it deleted", async () => {
  const env = installFoundry();
  const d = env.doc({ name: "A", flags: {} });
  await d.update({ "flags.mod.x": 1, name: "B" });
  assert.equal(d.flags.mod.x, 1);
  assert.equal(d.name, "B");
  assert.equal(env.updates.length, 1);
  await d.delete();
  assert.equal(d.deleted, true);
});

test("socket: emit is recorded; deliver hands listeners the payload only, as Foundry v14 does", () => {
  const env = installFoundry();
  const got = [];
  game.socket.on("module.x", (...args) => got.push(args));
  game.socket.emit("module.x", { a: 1 });
  assert.deepEqual(env.emitted, [{ channel: "module.x", data: { a: 1 } }]);
  env.deliver("module.x", { b: 2 }, "p1");
  assert.deepEqual(got, [[{ b: 2 }]]);
});

test("query: User#query runs the CONFIG.queries handler with (data, { user, timeout }), user the sender", async () => {
  installFoundry({ me: "p1" });
  CONFIG.queries["mod.ask"] = (data, ctx) => ({ data, from: ctx.user.id, timeout: ctx.timeout, on: game.user.id });
  const r = await game.users.activeGM.query("mod.ask", { a: 1 }, { timeout: 700 });
  assert.deepEqual(r, { data: { a: 1 }, from: "p1", timeout: 700, on: "gm1" }, "the handler runs on the GM");
  assert.equal(game.user.id, "p1", "the caller is restored");
});

test("settings: register keeps the default, set and get round trip", async () => {
  installFoundry({ settings: { "mod.preset": 5 } });
  game.settings.register("mod", "level", { default: "warn" });
  assert.equal(game.settings.get("mod", "level"), "warn");
  assert.equal(game.settings.get("mod", "preset"), 5);
  await game.settings.set("mod", "level", "error");
  assert.equal(game.settings.get("mod", "level"), "error");
});

test("the usedtp Logger stub records calls; guard catches and returns undefined", async () => {
  const env = installFoundry();
  const log = game.modules.get("usedtp-logger").api.register("mod-a");
  log.error("boom", new Error("x"), { k: 1 });
  const r = await log.guard("hook", () => { throw new Error("y"); });
  assert.equal(r, undefined);
  assert.deepEqual(env.logged.map(c => [c.module, c.level, c.msg]), [["mod-a", "error", "boom"], ["mod-a", "error", "hook"]]);
});

test("notifications, file uploads, hooks and localStorage are captured", async () => {
  const env = installFoundry();
  ui.notifications.warn("careful");
  await foundry.applications.apps.FilePicker.implementation.upload("data", "dir", { name: "a.json", text: async () => "[1]" });
  let fired = 0;
  const id = Hooks.on("thing", () => fired++);
  Hooks.call("thing"); Hooks.off("thing", id); Hooks.callAll("thing");
  localStorage.setItem("k", "v");
  assert.deepEqual(env.notes, [{ type: "warning", message: "careful" }]);
  assert.deepEqual(env.uploads, [{ dir: "dir", name: "a.json", body: [1] }]);
  assert.equal(fired, 1);
  assert.equal(localStorage.getItem("k"), "v");
});

test("installing again starts from a clean world", () => {
  const a = installFoundry();
  ui.notifications.info("x");
  const b = installFoundry();
  assert.equal(b.notes.length, 0);
  assert.notEqual(a, b);
});
