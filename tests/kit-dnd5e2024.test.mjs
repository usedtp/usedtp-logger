// The test kit's real dnd5e 2024 data (test-support/dnd5e-2024): dnd5e2024(), env.actor2024(), env.item2024().
import { test } from "node:test";
import assert from "node:assert/strict";
import { dnd5e2024, names2024, DND5E_2024, PACKS_2024, installWorld } from "../test-support/kit.mjs";

test("1.24.0 the data names its dnd5e version and commit, and every pack is there", () => {
  assert.match(DND5E_2024.version, /^\d+\.\d+\.\d+$/);
  assert.match(DND5E_2024.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(PACKS_2024, ["monsters", "equipment", "spells", "classes", "feats", "origins"]);
  for (const p of PACKS_2024) assert.equal(names2024(p).length, DND5E_2024.packs[p].documents, p);
  assert.ok(!names2024("monsters").some(n => ["Akra", "Krusk"].includes(n)), "ready-made heroes are left out");
});

test("1.24.0 dnd5e2024 gives the stored document: the 2024 Wolf's scores, Pack Tactics and its Bite activity", () => {
  const wolf = dnd5e2024("monsters", "Wolf");
  assert.deepEqual([wolf.type, wolf.system.details.type.value, wolf.system.abilities.int.value, wolf.system.abilities.wis.value], ["npc", "beast", 3, 12]);
  assert.deepEqual(wolf.items.map(i => i.name).sort(), ["Bite", "Pack Tactics"]);
  const bite = Object.values(wolf.items.find(i => i.name === "Bite").system.activities);
  assert.equal(bite[0].type, "attack");
  assert.equal(wolf._stats.compendiumSource, `Compendium.dnd5e.actors24.Actor.${wolf._id}`);
  wolf.system.abilities.int.value = 20;
  assert.equal(dnd5e2024("monsters", "Wolf").system.abilities.int.value, 3, "each call is a fresh copy");
});

test("1.24.0 dnd5e2024 refuses a missing name and an ambiguous one until type or _id picks it", () => {
  assert.throws(() => dnd5e2024("monsters", "Wolff"), /no "Wolff" in monsters; close: /);
  assert.throws(() => dnd5e2024("equipment", "Oil"), /is in equipment \d+ times; pass \{ type \} or \{ _id \}/);
  assert.throws(() => dnd5e2024("tables", "x"), /no pack "tables"/);
  assert.equal(dnd5e2024("spells", "Fireball").system.level, 3);
});

test("1.24.0 env.actor2024 makes the actor as Foundry loads it: new id, live activities, a recharge feature", () => {
  const env = installWorld();
  const a = env.actor2024("Hell Hound", { name: "Test Hound" });
  const b = env.actor2024("Hell Hound");
  assert.notEqual(a.id, b.id, "a new _id for each, as on import");
  assert.equal(a.name, "Test Hound");
  const breath = a.items.find(i => i.name === "Fire Breath");
  assert.deepEqual(breath.system.uses.recovery.map(r => r.period), ["recharge"]);
  const acts = [...breath.system.activities];
  assert.deepEqual([acts.length, acts[0].type, acts[0].target.template.type], [1, "save", "cone"]);
  assert.equal(breath.system.activities.get(acts[0]._id), acts[0]);
  assert.equal(acts[0].item, breath);
  const sword = env.item2024(a, "equipment", "Longsword");
  assert.equal([...sword.system.activities][0].type, "attack");
});
