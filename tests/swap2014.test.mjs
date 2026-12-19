// 1.17.3: UsedtpLogger.swap2014() swaps 2014 items on player characters for their 2024 version, after the GM confirms.
// Fake stand-in data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { whispers } from "./helpers/selftest-env.mjs";
import { BACKUP_FOLDER, keepFields, planSwap, rulesOf, swap2014 } from "../scripts/swap2014.mjs";

// Built at run time, so this file never names a 2014 compendium itself.
const old = name => ["dnd5e", name].join(".");

const src = (rules, extra = {}) => ({ system: { source: { rules }, ...extra } });
function item(id, name, type, rules, system = {}) {
  const data = { _id: id, name, type, sort: 7, ...src(rules, system) };
  return { id, ...data, toObject: () => structuredClone(data) };
}
function actor(name, { type = "character", players = true, items = [] } = {}) {
  const map = new Map(items.map(i => [i.id, i]));
  return {
    id: name, uuid: `Actor.${name}`, name, type, hasPlayerOwner: players,
    get items() { return [...map.values()]; },
    created: [], deleted: [],
    async createEmbeddedDocuments(_, list) { this.created.push(...list); return list.map((d, n) => ({ id: `new${n}`, ...d })); },
    async deleteEmbeddedDocuments(_, ids) { this.deleted.push(...ids); for (const id of ids) map.delete(id); }
  };
}
function pack(collection, entries, { type = "Item" } = {}) {
  return {
    collection, documentName: type, read: 0,
    // Foundry in Mick's world threw this when the index was asked for extra fields (2026-12-19); the plain index works.
    async getIndex(options) {
      if (options?.fields) throw new TypeError("Cannot use 'in' operator to search for 'rules' in 1");
      this.read++; return entries;
    },
    async getDocument(id) {
      const e = entries.find(x => x._id === id);
      const data = { _id: id, name: e.name, type: e.type, system: { source: { rules: "2024" }, method: "spell", prepared: 0, equipped: false, quantity: 1, description: "2024 text" } };
      return { uuid: `Compendium.${collection}.Item.${id}`, toObject: () => structuredClone(data) };
    }
  };
}

function world() {
  const wizard = actor("Test Wizard", { items: [
    item("i1", "Mage Armor", "spell", "2014", { method: "spell", prepared: 1, sourceClass: "wizard" }),
    item("i2", "Staff of Testing", "weapon", "2014", { equipped: true, attuned: true, quantity: 1 }),
    item("i3", "Fire Bolt", "spell", "2024", { method: "spell", prepared: 2 })
  ] });
  const npc = actor("Test Bandit", { type: "npc", players: false, items: [item("n1", "Shield", "spell", "2014")] });
  const packs = [
    pack("dnd5e.spells24", [{ _id: "s1", name: "Mage Armor", type: "spell", system: { source: { rules: "2024" } } }, { _id: "s2", name: "Shield", type: "spell" }]),
    pack(old("spells"), [{ _id: "o1", name: "Mage Armor", type: "spell" }, { _id: "o2", name: "Staff of Testing", type: "weapon" }]),
    pack("dnd5e.equipment24", [{ _id: "e1", name: "Staff of Testing", type: "consumable" }])
  ];
  return { wizard, npc, packs };
}

test("planSwap finds the 2024 version only in 2024 compendiums, only for player characters, and leaves an item with no match alone", async () => {
  const { wizard, npc, packs } = world();
  const plan = await planSwap([wizard, npc], packs);
  assert.deepEqual(plan.swaps.map(s => [s.item.name, s.pack.collection, s.entry._id]), [["Mage Armor", "dnd5e.spells24", "s1"]]);
  assert.deepEqual(plan.none.map(n => n.item.name), ["Staff of Testing"], "a weapon is not swapped for a consumable of the same name");
  assert.match(plan.none[0].why, /no 2024 version/);
  assert.equal(packs[1].read, 0, "a 2014 compendium is never read");
});

test("keepFields keeps what the player set and nothing else", () => {
  const out = keepFields({ system: { method: "spell", prepared: 1, sourceClass: "wizard", equipped: true, quantity: 3, description: "2014 text" } },
    { system: { method: "innate", prepared: 0, quantity: 1, description: "2024 text", source: { rules: "2024" } } });
  assert.deepEqual(out.system, { method: "spell", prepared: 1, sourceClass: "wizard", equipped: true, quantity: 3, description: "2024 text", source: { rules: "2024" } });
});

function install({ wizard, npc, packs }) {
  const made = [], folders = [];
  const saved = { actors: game.actors, packs: game.packs, folders: game.folders, items: game.items, Item: globalThis.Item, Folder: globalThis.Folder };
  game.actors = [wizard, npc]; game.packs = packs; game.folders = folders;
  game.items = { fromCompendium: doc => { const d = doc.toObject(); delete d._id; d._stats = { compendiumSource: doc.uuid }; return d; } };
  globalThis.Item = { create: async d => { made.push(d); return d; } };
  globalThis.Folder = { create: async d => { const f = { id: "f1", ...d }; folders.push(f); return f; } };
  return { made, folders, restore: () => { Object.assign(game, { actors: saved.actors, packs: saved.packs, folders: saved.folders, items: saved.items }); globalThis.Item = saved.Item; globalThis.Folder = saved.Folder; } };
}

test("swap2014 whispers the plan and changes nothing when the GM says no", async () => {
  const w = world();
  const { made, restore } = install(w);
  const before = whispers.length;
  try {
    const r = await swap2014({ confirm: async () => false });
    assert.equal(r.cancelled, true);
    assert.deepEqual([w.wizard.created, w.wizard.deleted, made], [[], [], []]);
    assert.match(whispers[before].content, /Mage Armor \(spell\) on Test Wizard: replaced by its 2024 version from dnd5e\.spells24/);
    assert.match(whispers[before].content, /Staff of Testing \(weapon\) on Test Wizard: no 2024 version/);
    assert.match(whispers.at(-1).content, /cancelled/);
  } finally { restore(); }
});

test("swap2014 on yes copies the old item to the backup folder, adds the 2024 item with prepared kept, then removes the old one", async () => {
  const w = world();
  const { made, folders, restore } = install(w);
  try {
    const r = await swap2014({ confirm: async () => true });
    assert.deepEqual(r.done.map(s => s.item.name), ["Mage Armor"]);
    assert.deepEqual(folders.map(f => [f.name, f.type]), [[BACKUP_FOLDER, "Item"]]);
    assert.equal(made.length, 1);
    assert.equal(made[0].folder, "f1");
    assert.equal(made[0].system.source.rules, "2014", "the backup is the old item");
    assert.deepEqual(made[0].flags["usedtp-logger"].backupOf, { actor: "Actor.Test Wizard", actorName: "Test Wizard", item: "i1" });
    const [added] = w.wizard.created;
    assert.equal(added.system.source.rules, "2024");
    assert.deepEqual([added.system.prepared, added.system.sourceClass, added.sort, added._id], [1, "wizard", 7, undefined]);
    assert.equal(added._stats.compendiumSource, "Compendium.dnd5e.spells24.Item.s1");
    assert.deepEqual(w.wizard.deleted, ["i1"], "only the swapped item is removed");
    assert.deepEqual(w.npc.created, [], "an NPC is left alone");
    assert.match(whispers.at(-1).content, /done.*Mage Armor \(spell\) on Test Wizard: replaced/s);
  } finally { restore(); }
});

test("swap2014 keeps the old item when the 2024 one cannot be added", async () => {
  const w = world();
  w.wizard.createEmbeddedDocuments = async () => { throw new Error("refused"); };
  const { restore } = install(w);
  try {
    const r = await swap2014({ confirm: async () => true });
    assert.deepEqual(r.failed.map(f => [f.item.name, f.why]), [["Mage Armor", "refused"]]);
    assert.deepEqual(w.wizard.deleted, []);
    assert.match(whispers.at(-1).content, /Mage Armor \(spell\) on Test Wizard: not replaced<\/b> \(refused\)/);
  } finally { restore(); }
});

test("rulesOf reads dnd5e's source rules and never throws on a source that is not an object", () => {
  assert.equal(rulesOf({ system: { source: { rules: "2024", revision: 1 } } }), "2024");
  assert.equal(rulesOf({ _source: { system: { source: { rules: "2014" } } } }), "2014");
  for (const odd of [{ system: { source: 1 } }, { system: { source: "SRD 5.1" } }, { system: {} }, {}, null]) assert.equal(rulesOf(odd), "", JSON.stringify(odd));
});

test("a compendium that cannot be read is listed in the plan; the others are still used", async () => {
  const { wizard, packs } = world();
  packs.push({ collection: "world.broken24", documentName: "Item", metadata: { flags: { dnd5e: { rulesVersion: "modern" } } }, getIndex: async () => { throw new Error("index refused"); } });
  const plan = await planSwap([wizard], packs);
  assert.deepEqual(plan.swaps.map(s => s.item.name), ["Mage Armor"]);
  assert.deepEqual(plan.unread, ["world.broken24: index refused"]);
});
