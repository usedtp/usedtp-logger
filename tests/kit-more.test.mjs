// Kit v2 parts added in 1.15.0 from the module repos' KIT-GAP lines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { installWorld } from "../test-support/kit.mjs";

const world = o => installWorld({ users: [{ id: "gm", isGM: true }, { id: "p1" }], ...o });

test("constants and wall defaults", () => {
  const env = world();
  assert.equal(CONST.WALL_DOOR_TYPES.DOOR, 1);
  assert.equal(CONST.TOKEN_DISPOSITIONS.HOSTILE, -1);
  const wall = env.placeable(env.scene(), "Wall", { c: [0, 0, 100, 0], door: 1 });
  assert.deepEqual([wall.move, wall.sight, wall.door, wall.ds], [20, 20, 1, 0]);
});

test("users: iterable, isSelf, isActiveGM and targets", async () => {
  const env = world({ me: "p1" });
  assert.deepEqual([...game.users].map(u => u.id), ["gm", "p1"]);
  assert.equal(game.users.get("p1").isSelf, true);
  assert.equal(game.users.get("gm").isActiveGM, true);
  const scene = env.scene();
  const tok = env.token(scene, env.actor({ name: "Orc" }));
  const seen = [];
  Hooks.on("targetToken", (u, t, on) => seen.push([u.id, t.id, on]));
  canvas.tokens.get(tok.id).setTarget(true);
  assert.deepEqual([...game.user.targets].map(t => t.id), [tok.id]);
  game.user.updateTokenTargets([]);
  assert.deepEqual(seen, [["p1", tok.id, true], ["p1", tok.id, false]]);
});

test("settings: definitions, menus, storage and onChange on a change only", async () => {
  world();
  const got = [];
  game.settings.register("m", "k", { default: 1, onChange: v => got.push(v) });
  game.settings.registerMenu("m", "menu", { name: "Menu" });
  assert.equal(game.settings.settings.get("m.k").default, 1);
  assert.equal(game.settings.menus.get("m.menu").name, "Menu");
  await game.settings.set("m", "k", 2);
  await game.settings.set("m", "k", 2);
  assert.deepEqual(got, [2]);
  assert.equal(game.settings.storage.get("world").getSetting("m.k").value, 2);
});

test("a helper that wraps settings.set keeps its own onChange", async () => {
  world();
  const got = [];
  game.settings.register("m", "k", { default: 1, onChange: v => got.push(v) });
  const set = game.settings.set;
  game.settings.set = async (m, k, v) => { await set(m, k, v); game.settings.settings.get(`${m}.${k}`).onChange(v); };
  await game.settings.set("m", "k", 3);
  assert.deepEqual(got, [3]);
});

test("dialogs answer from env.dialogAnswers, then env.dialogAnswer", async () => {
  const env = world();
  const { DialogV2, ApplicationV2 } = foundry.applications.api;
  env.dialogAnswers.push("yes", opts => opts.n * 2, new Error("closed"));
  env.dialogAnswer = "default";
  assert.equal(await DialogV2.wait({}), "yes");
  assert.equal(await DialogV2.prompt({ n: 4 }), 8);
  await assert.rejects(DialogV2.confirm({}), /closed/);
  assert.equal(await DialogV2.query(game.users.get("p1"), "prompt", {}), "default");
  assert.deepEqual(env.dialogs.map(d => d.kind), ["wait", "prompt", "confirm", "prompt"]);
  const app = await new ApplicationV2({ id: "x" }).render();
  assert.equal(app.rendered, true);
});

test("getRoute, Color, replaceFormulaData, safeEval and Roll with Math terms", async () => {
  world();
  assert.equal(foundry.utils.getRoute("/modules/x/"), "/modules/x");
  assert.equal(foundry.utils.Color.from("#ff8800").css, "#ff8800");
  assert.equal(Roll.replaceFormulaData("@a.b + @c", { a: { b: 2 } }), "2 + @c");
  assert.equal(Roll.replaceFormulaData("@c", {}, { missing: 0 }), "0");
  assert.equal(Roll.safeEval("max(2, 5) + floor(3.7)"), 8);
  assert.throws(() => Roll.safeEval("alert(1)"), /non-numeric/);
  assert.equal((await new Roll("max(1d4, 3) + ceil(0.5)").evaluate()).total, 4);
});

test("speaker actor, whisper recipients and dnd5e card associations", () => {
  const env = world();
  const hero = env.actor({ name: "Hero", owners: ["p1"] });
  const sword = env.item(hero, { name: "Sword", type: "weapon" });
  const attack = env.activity(sword, { type: "attack" });
  assert.equal(fromUuidSync(attack.uuid), attack);
  assert.equal(ChatMessage.getSpeakerActor({ actor: hero.id }), hero);
  assert.deepEqual(ChatMessage.getWhisperRecipients("GM").map(u => u.id), ["gm"]);
  const card = env.card({ activity: attack, type: "attack" });
  assert.equal(card.getAssociatedActivity(), attack);
  assert.equal(card.getAssociatedItem(), sword);
  assert.equal(card.getAssociatedActor(), hero);
  assert.equal(card.flags.dnd5e.roll.type, "attack");
  assert.ok(CONFIG.DND5E.weaponMasteries.vex);
});

test("effects give statuses; ownership removal clears hasPlayerOwner in both delete forms", async () => {
  const env = world();
  const hero = env.actor({ owners: ["p1"] });
  env.effect(hero, { name: "Down", statuses: ["prone"] });
  env.effect(hero, { name: "Off", statuses: ["blinded"], disabled: true });
  assert.deepEqual([...hero.statuses], ["prone"]);
  hero.statuses = new Set(["stunned"]);
  assert.deepEqual([...hero.statuses], ["stunned"]);
  assert.equal(hero.hasPlayerOwner, true);
  await hero.update({ "ownership.-=p1": null });
  assert.equal(hero.hasPlayerOwner, false);
  const other = env.actor({ owners: ["p1"] });
  await other.update({ "ownership.p1": _del });
  assert.equal(other.hasPlayerOwner, false);
});

test("canvas: walls layer selection, grid measuring and token movement", () => {
  const env = world();
  const scene = env.scene();
  const w = env.placeable(scene, "Wall", { c: [0, 0, 100, 0] });
  canvas.walls.get(w.id).control();
  assert.deepEqual(canvas.walls.controlled.map(p => p.id), [w.id]);
  canvas.walls.releaseAll();
  assert.equal(canvas.walls.controlled.length, 0);
  assert.equal(scene.isView, true);
  assert.equal(canvas.grid.measurePath([{ x: 50, y: 50 }, { x: 350, y: 150 }]).distance, 15);
  assert.equal(canvas.grid.measurePath([{ i: 0, j: 0, k: 0 }, { i: 1, j: 1, k: 4 }]).distance, 20);
  const tok = env.token(scene, env.actor({}), { x: 0, y: 0 });
  assert.equal(tok.isLinked, true);
  assert.deepEqual(tok.getCenterPoint(), { x: 50, y: 50, elevation: 0 });
  assert.equal(tok.measureMovementPath([{ x: 0, y: 0 }, { x: 200, y: 0 }]).cost, 10);
});

test("combat: scene is the Scene document, stored as its id; startCombat fires combatStart", async () => {
  const env = world();
  const scene = env.scene();
  const combat = await Combat.create({ scene: scene.id, round: 0 });
  assert.equal(combat.scene, scene);
  assert.equal(combat.toObject().scene, scene.id);
  const seen = [];
  Hooks.on("combatStart", (c, data) => seen.push(data));
  await combat.startCombat();
  assert.deepEqual(seen, [{ round: 1, turn: 0 }]);
  assert.equal(combat.round, 1);
});

test("compendium packs, light colors, game.time and the logger stub's data field", async () => {
  const env = world();
  const pack = env.pack("world.gear", { documentName: "Item", docs: [{ _id: "t1", name: "Torch", type: "loot" }] });
  assert.equal(game.packs.get("world.gear"), pack);
  assert.equal(fromUuidSync("Compendium.world.gear.Item.t1").name, "Torch");
  assert.equal((await pack.getIndex()).get("t1").uuid, "Compendium.world.gear.Item.t1");
  const light = env.placeable(env.scene(), "AmbientLight", { config: { color: "#ffaa00" } });
  assert.equal(light.config.color.css, "#ffaa00");
  assert.equal(light.toObject().config.color, "#ffaa00");
  assert.equal(game.time.worldTime, 0);
  const log = env.loggerFor("m");
  await log.warn("odd", { a: 1 });
  assert.deepEqual(env.logged.at(-1).data, { a: 1 });
  assert.deepEqual(env.logged.at(-1).err, { a: 1 });
});
