// Doors (1.20.0): one tested way to do each Foundry job that gave the same bug in several modules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { installWorld } from "../test-support/kit.mjs";
import { savedPosition, isActiveGM, canSee, saveJSON, gmIds, toGMs, find2024, inViewLimit, doors } from "../scripts/doors.mjs";
import { visibleTimeLimit } from "../scripts/selftest/gate.mjs";

const USERS = [{ id: "gmA", isGM: true }, { id: "gmB", isGM: true }, { id: "p1" }];

test("savedPosition gives where a sliding token is saved, not where it is drawn, from the document or the placeable", () => {
  const env = installWorld({ users: USERS });
  const scene = env.scene();
  const token = env.token(scene, env.actor({ name: "Scout", type: "npc" }), { x: 500, y: 300, elevation: 10 });
  env.sliding(token, { x: 100, y: 0, elevation: 0 });
  assert.equal(token.x, 100, "the kit shows it mid-move");
  assert.deepEqual(savedPosition(token), { x: 500, y: 300, elevation: 10 });
  assert.deepEqual(savedPosition({ document: token }), { x: 500, y: 300, elevation: 10 });
});

test("savedPosition follows an update made while the token slides", async () => {
  const env = installWorld({ users: USERS });
  const token = env.token(env.scene(), env.actor({ name: "Scout", type: "npc" }), { x: 500, y: 300 });
  env.sliding(token, { x: 100 });
  await token.update({ x: 700 });
  assert.equal(savedPosition(token).x, 700);
});

test("only the active GM is the active GM: not a second GM, not a player, not anyone with no GM on", () => {
  const env = installWorld({ users: USERS, me: "gmA" });
  assert.equal(isActiveGM(), true);
  env.setUser("gmB");
  assert.equal(isActiveGM(), false, "a second GM writes nothing");
  env.setUser("p1");
  assert.equal(isActiveGM(), false);
  const none = installWorld({ users: [{ id: "gmA", isGM: true, active: false }, { id: "p1" }], me: "gmA" });
  assert.equal(none.setUser("gmA") && isActiveGM(), false, "no active GM");
});

test("canSee takes Foundry's answer on the canvas and the hidden flag off it", () => {
  const env = installWorld({ users: USERS, me: "p1" });
  const scene = env.scene();
  const seen = env.token(scene, env.actor({ name: "Guard", type: "npc" }));
  const dark = env.token(scene, env.actor({ name: "Lurker", type: "npc" }));
  env.view(scene);
  canvas.tokens.get(dark.id).isVisible = false;
  assert.equal(canSee(seen), true);
  assert.equal(canSee(dark), false, "not visible on the canvas, though not hidden");
  assert.equal(canSee(canvas.tokens.get(dark.id)), false, "same from the placeable");
  const other = env.scene({ view: false });
  const hidden = env.token(other, env.actor({ name: "Spy", type: "npc" }), { hidden: true });
  assert.equal(canSee(hidden), false, "off the canvas a player does not see a hidden token");
  env.setUser("gmA");
  assert.equal(canSee(hidden), true, "a GM does");
  assert.equal(canSee(null), false);
});

test("saveJSON makes each missing folder, then uploads the data as JSON", async () => {
  const env = installWorld({ users: USERS });
  await saveJSON("usedtp-logs/mod-a/", "fixtures.json", { a: 1 });
  assert.deepEqual(env.dirs, ["usedtp-logs", "usedtp-logs/mod-a"]);
  assert.deepEqual(env.uploads, [{ dir: "usedtp-logs/mod-a", name: "fixtures.json", body: { a: 1 } }]);
});

test("saveJSON refuses a name Foundry will not upload, and a refused upload throws", async () => {
  installWorld({ users: USERS });
  await assert.rejects(saveJSON("logs", "run.jsonl", {}), /must end in \.json/);
  foundry.applications.apps.FilePicker.implementation.upload = async () => false;
  await assert.rejects(saveJSON("logs", "run.json", {}), /upload refused/);
});

test("toGMs whispers the GMs only, even when the data already had a whisper list", () => {
  installWorld({ users: USERS, me: "p1" });
  assert.deepEqual(gmIds(), ["gmA", "gmB"]);
  const data = toGMs({ content: "hi", whisper: ["p1"], blind: true });
  assert.deepEqual(data.whisper, ["gmA", "gmB"]);
  assert.equal(data.blind, false);
  assert.equal(data.content, "hi");
});

test("find2024 takes the 2024 compendium's document and never another one of the same name", async () => {
  const env = installWorld({ users: USERS });
  env.pack("world.gear", { documentName: "Item", docs: [{ name: "Torch", type: "loot" }] });
  const mine = env.pack("dnd5e.equipment24", { documentName: "Item", docs: [{ name: "Torch", type: "consumable" }] });
  env.pack("dnd5e.actors24", { documentName: "Actor", docs: [{ name: "Torch", type: "npc" }] });
  const got = await find2024("Item", "Torch");
  assert.equal(got, mine.contents.contents[0]);
  assert.equal(await find2024("Item", /^torch$/i), mine.contents.contents[0]);
  assert.equal(await find2024("Item", "Rope"), null);
  env.pack("world.more", { documentName: "Item", docs: [{ name: "Rope" }] });
  assert.equal(await find2024("Item", "Rope"), null, "a world compendium is not 2024 content");
});

test("inViewLimit is the self-test's in-view time limit, and the api holds every door", () => {
  assert.equal(inViewLimit, visibleTimeLimit);
  assert.deepEqual(Object.keys(doors).sort(), ["canSee", "find2024", "gmIds", "inViewLimit", "isActiveGM", "saveJSON", "savedPosition", "toGMs"]);
  assert.ok(Object.isFrozen(doors));
});
