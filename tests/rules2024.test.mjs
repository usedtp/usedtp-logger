// The 2024 rules are the rule set: dnd5e's 2014 compendiums are refused by the kit and caught by CI (1.16.0).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { isItem2014, isPack2014, isPack2024, items2014, packs2024, nameMatches } from "../scripts/rules2024.mjs";
import { find2014 } from "../ci/rules-2014.mjs";
import { kit, failsWith } from "./helpers/selftest-env.mjs";

// Built at run time, so this file never names a 2014 compendium itself.
const old = name => ["dnd5e", name].join(".");

test("a dnd5e compendium whose name ends in 24 is 2024 content; any other dnd5e compendium is 2014", () => {
  for (const id of ["dnd5e.spells24", "dnd5e.equipment24", "dnd5e.actors24", "dnd5e.classes24"]) {
    assert.ok(isPack2024(id), id);
    assert.ok(!isPack2014(id), id);
  }
  for (const id of [old("spells"), old("monsters"), old("classfeatures"), old("items")]) {
    assert.ok(isPack2014(id), id);
    assert.ok(!isPack2024(id), id);
  }
  assert.ok(!isPack2014("world.gear") && !isPack2024("world.gear"), "a world compendium is neither");
});

test("packs2024 keeps only dnd5e's 2024 compendiums of the asked document type", () => {
  const packs = [
    { collection: old("monsters"), documentName: "Actor" },
    { collection: "dnd5e.actors24", documentName: "Actor" },
    { collection: "dnd5e.spells24", documentName: "Item" },
    { collection: "world.monsters", documentName: "Actor" }
  ];
  assert.deepEqual(packs2024(packs, "Actor").map(p => p.collection), ["dnd5e.actors24"]);
  assert.deepEqual(packs2024(packs).map(p => p.collection), ["dnd5e.actors24", "dnd5e.spells24"]);
  assert.ok(nameMatches("Eldritch Invocation: Devil's Sight", /devil'?s sight/i) && nameMatches("Bulette", "Bulette") && !nameMatches("Bulettes", "Bulette"));
});

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), "usedtp-2014-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

test("CI check: a 2014 compendium named in a string, a 2014 uuid, or a search of every compendium fails", () => {
  const q = String.fromCharCode(34);
  const dir = repo({
    "scripts/a.mjs": `await t.items(actor, ${q}${old("spells")}${q}, ["Light"]);\n`,
    "scripts/b.mjs": `const u = ${q}Compendium.${old("monsters")}.Actor.abc${q};\n`,
    "tests/c.test.mjs": "for (const p of game.packs.filter(x => x)) {}\n", // rules-2024-ok: test input for the check
    "qa/d.js": "const all = [...game.packs];\n" // rules-2024-ok: test input for the check
  });
  const bad = find2014(dir);
  assert.equal(bad.length, 4, bad.join("\n"));
  assert.match(bad[0], /scripts\/a\.mjs:1: names dnd5e's 2014 compendium/);
  assert.match(bad[1], /scripts\/b\.mjs:1: (uuid in|names) dnd5e's 2014 compendium/);
  assert.match(bad.join("\n"), /tests\/c\.test\.mjs:1: searches every compendium/);
  assert.match(bad.join("\n"), /qa\/d\.js:1: searches every compendium/);
});

test("CI check: 2024 compendiums, hook names, dnd5e's API and an explained exception pass", () => {
  const q = String.fromCharCode(34);
  const dir = repo({
    "scripts/a.mjs": [
      `await t.items(actor, ${q}dnd5e.spells24${q}, ["Light"]);`,
      `const u = ${q}Compendium.dnd5e.spells24.Item.phbsplHaste00000${q};`,
      `Hooks.on(${q}dnd5e.postUseActivity${q}, f);`,
      "dnd5e.rules.postFallDamage([t], 20);",
      `const p = game.packs.get(${q}dnd5e.actors24${q});`,
      "const all = game.packs.filter(x => x); // rules-2024-ok: lists pack names only, reads no entry"
    ].join("\n")
  });
  assert.deepEqual(find2014(dir), []);
});

test("a pack's own rules flag decides: legacy is 2014, modern is 2024; dnd5e.effects is neither", () => {
  const flagged = (id, rulesVersion) => ({ collection: id, metadata: { flags: { dnd5e: { rulesVersion } } } });
  assert.ok(isPack2014(flagged("dnd-phb-2014.spells", "legacy")), "a premium 2014 module");
  assert.ok(isPack2024(flagged("dnd-players-handbook.spells", "modern")), "a premium 2024 module");
  assert.ok(isPack2024(flagged("dnd5e.spells24", "modern")) && !isPack2014(flagged("dnd5e.spells24", "modern")));
  assert.ok(!isPack2014("dnd5e.effects") && !isPack2024("dnd5e.effects"), "the effects pack holds no rules content");
});

test("an item stamped with source rules 2014 is 2014 content", () => {
  assert.ok(isItem2014({ system: { source: { rules: "2014" } } }));
  assert.ok(!isItem2014({ system: { source: { rules: "2024" } } }));
  assert.ok(!isItem2014({ system: {} }), "no stamp: not judged 2014");
});

test("CI check: a 2014-only rules name in scripts, lang or data fails; the same word in a test passes", () => {
  const dir = repo({
    "lang/en.json": JSON.stringify({ a: "Take the " + ["Use", "an", "Object"].join(" ") + " action" }),
    "data/rules.json": JSON.stringify({ b: "Spend " + ["Ki", "Points"].join(" ") }),
    "scripts/x.mjs": "const n = \"" + ["Half", "Orc"].join("-") + "\";\n",
    "tests/y.test.mjs": "const n = \"" + ["Half", "Orc"].join("-") + "\";\n"
  });
  const bad = find2014(dir).join("\n");
  assert.match(bad, /lang\/en\.json:1: "Use an Object" is a 2014 rules name: use the Utilize action/);
  assert.match(bad, /data\/rules\.json:1: "Ki Point" is a 2014 rules name: use Focus Point/);
  assert.match(bad, /scripts\/x\.mjs:1: "Half-Orc"/);
  assert.doesNotMatch(bad, /tests\/y/);
});

test("t.items refuses a dnd5e 2014 compendium before reading it", async () => {
  const t = kit();
  const before = globalThis.game.packs;
  let read = false;
  globalThis.game.packs = { get: () => { read = true; return null; } };
  try {
    await failsWith(t.items({ createEmbeddedDocuments: async d => d }, old("spells"), ["Light"]), /2014 content/);
    assert.ok(!read, "the 2014 compendium was not opened");
  } finally { globalThis.game.packs = before; }
});

test("t.items refuses an item stamped as made for the 2014 rules, even from a 2024-looking compendium", async () => {
  const t = kit();
  const before = globalThis.game.packs;
  const pack = { collection: "world.gear", getIndex: async () => [{ _id: "x", name: "Old Torch" }], getDocument: async () => ({ toObject: () => ({ name: "Old Torch", system: { source: { rules: "2014" } } }) }) };
  globalThis.game.packs = { get: () => pack };
  let made = null;
  try {
    await failsWith(t.items({ createEmbeddedDocuments: async (_, d) => { made = d; return d; } }, "world.gear", ["Old Torch"]), /made for the 2014 rules/);
    assert.equal(made, null, "nothing was put on the actor");
  } finally { globalThis.game.packs = before; }
});

test("t.find2024 finds an entry in dnd5e's 2024 compendiums and never in a 2014 one", async () => {
  const t = kit();
  const pack = (collection, documentName, entries) => ({
    collection, documentName,
    getIndex: async () => entries,
    getDocument: async id => ({ id, pack: collection, name: entries.find(e => e._id === id).name })
  });
  const before = globalThis.game.packs;
  globalThis.game.packs = [
    pack(old("monsters"), "Actor", [{ _id: "m14", name: "Bulette" }, { _id: "o14", name: "Owlbear" }]),
    pack("dnd5e.spells24", "Item", [{ _id: "s", name: "Bulette" }]),
    pack("dnd5e.actors24", "Actor", [{ _id: "b24", name: "Bulette" }])
  ];
  try {
    const bulette = await t.find2024("Actor", "Bulette");
    assert.equal(bulette?.pack, "dnd5e.actors24", "the 2024 Bulette, not the 2014 one listed first");
    assert.equal(await t.find2024("Actor", "Owlbear"), null, "only a 2014 Owlbear: null, no fallback");
    assert.equal((await t.find2024("Item", /bul/i))?.pack, "dnd5e.spells24", "a RegExp name");
  } finally { globalThis.game.packs = before; }
});

test("items2014 lists 2014 items in the world and on actors, and leaves sandbox actors out", () => {
  const old = { name: "Old Torch", system: { source: { rules: "2014" } } };
  const fresh = { name: "Torch", system: { source: { rules: "2024" } } };
  const actors = [{ id: "a1", name: "Test Fighter", items: [old, fresh] }, { id: "sb", name: "Test Kit Fighter", items: [old] }];
  assert.deepEqual(items2014([old, fresh], actors, new Set(["sb"])), ["Old Torch (world item)", "Old Torch (on Test Fighter)"]);
});
