// ci/test-quality.mjs: counts of test faults that let bugs through may only go down.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { counts, testBodies, testQuality, writeBaseline, BASELINE_FILE } from "../ci/test-quality.mjs";

const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), "usedtp-quality-"));
  made.push(dir);
  for (const [p, s] of Object.entries(files)) { mkdirSync(join(dir, p, ".."), { recursive: true }); writeFileSync(join(dir, p), s); }
  return dir;
}

const BAD = [
  'import { test } from "node:test";',
  'import { readFileSync } from "node:fs";',
  "globalThis.game = {};",
  'const actor = { system: { attributes: {} } };',
  'test("runs only", () => { readFileSync("scripts/a.mjs", "utf8"); });',
  'test("waits", async () => { await new Promise(r => setTimeout(r, 200)); assert.ok(1); });'
].join("\n");

test("counts finds each kind of fault where it is", () => {
  const c = counts(repo({ "tests/a.test.mjs": BAD, "scripts/a.mjs": "setTimeout(go, 10);\n", "scripts/selftest.mjs": "setTimeout(go, 10);\n" }));
  assert.deepEqual(Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.length])),
    { handBuilt: 1, ownFakes: 1, sourceReads: 1, noCheck: 1, realWaits: 1, moduleWaits: 1, handBuiltData: 0, rawPosition: 0, rawActiveGM: 0, rawVisible: 0, rawUpload: 0, rawGMWhisper: 0 });
});

test("a fake-time wait (env.wait) and a short wait are not real waits", () => {
  const c = counts(repo({ "tests/a.test.mjs": 'test("x", async () => { await env.wait(5000); await new Promise(r => setTimeout(r, 5)); assert.ok(1); });' }));
  assert.equal(c.realWaits.length, 0);
});

test("testBodies returns each test call whole, past brackets inside strings", () => {
  assert.equal(testBodies('test("a (b", () => { x(")"); });\nit(`c`, () => 1);').length, 2);
});

test("a repo with no baseline is not checked", () => {
  assert.equal(testQuality(repo({ "tests/a.test.mjs": BAD })).skipped, true);
});

test("a count above the baseline fails and names the file and what to do", () => {
  const dir = repo({ "tests/a.test.mjs": BAD, [BASELINE_FILE]: JSON.stringify({ handBuilt: 0, ownFakes: 1, sourceReads: 1, noCheck: 1, realWaits: 1, moduleWaits: 0 }) });
  const r = testQuality(dir);
  assert.equal(r.ok, false);
  assert.match(r.problems.join("\n"), /handBuilt: 1, up from 0 \(tests\/a\.test\.mjs\)/);
});

test("writeBaseline stores today's counts but never raises one", () => {
  const dir = repo({ "tests/a.test.mjs": BAD, [BASELINE_FILE]: JSON.stringify({ handBuilt: 0, ownFakes: 5 }) });
  writeBaseline(dir);
  const b = JSON.parse(readFileSync(join(dir, BASELINE_FILE), "utf8"));
  assert.equal(b.handBuilt, 0);
  assert.equal(b.ownFakes, 1);
});

const RAW_CODE = [
  "const at = { x: tokenDoc._source.x, y: token.y };",
  "if (game.users.activeGM === game.user) go();",
  "const seen = t.object?.isVisible;",
  'await FP.createDirectory("data", p); await FP.upload("data", p, file);',
  'const to = ChatMessage.getWhisperRecipients("GM"); const ids = game.users.filter(u => u.isGM);'
].join("\n");

test("module code that does a door's job by hand is counted, and doors.mjs itself is not", () => {
  const c = counts(repo({ "scripts/a.mjs": RAW_CODE, "scripts/doors.mjs": RAW_CODE, "scripts/selftest.mjs": RAW_CODE }));
  assert.deepEqual([c.rawPosition, c.rawActiveGM, c.rawVisible, c.rawUpload, c.rawGMWhisper].map(w => w.length), [2, 1, 1, 2, 2]);
  assert.ok(Object.values(c).flat().every(f => f === "scripts/a.mjs"));
});

test("a new raw use fails and names the door to use", () => {
  const dir = repo({ "scripts/a.mjs": RAW_CODE, [BASELINE_FILE]: JSON.stringify({ rawPosition: 2, rawActiveGM: 0, rawVisible: 1, rawUpload: 2, rawGMWhisper: 2 }) });
  assert.match(testQuality(dir).problems.join("\n"), /^rawActiveGM: 1, up from 0 \(scripts\/a\.mjs\)\. .*doors\.isActiveGM\(\)$/);
});

test("writeBaseline starts a kind the baseline lacks at today's count, so adopting a new kind does not fail", () => {
  const dir = repo({ "scripts/a.mjs": RAW_CODE, [BASELINE_FILE]: JSON.stringify({ handBuilt: 0, rawUpload: 1 }) });
  writeBaseline(dir);
  const b = JSON.parse(readFileSync(join(dir, BASELINE_FILE), "utf8"));
  assert.equal(b.rawPosition, 2);
  assert.equal(b.rawUpload, 1, "a kind already there still only goes down");
  assert.deepEqual(testQuality(dir).problems.map(p => p.split(":")[0]), ["rawUpload"], "only the kind that was already counted fails");
});

test("1.24.0 game data written by hand in a test data file or with a quoted key counts; data loaded from the kit does not", () => {
  const sys = "sys" + "tem"; // the kind's own test data, kept out of this file's own counts
  const monster = { name: "Wolf", type: "npc", [sys]: { abilities: { int: { value: 3 } } }, items: [{ name: "Bite", type: "weapon", [sys]: {} }] };
  const c = counts(repo({
    "tests/fixtures/wolf.json": JSON.stringify(monster, null, 1),
    "tests/fixtures/wolf.yml": `name: Wolf\n${sys}:\n  abilities: {}\nitems:\n  - name: Bite\n    ${sys}: {}\n`,
    "tests/b.test.mjs": 'const wolf = JSON.parse(\'{"name":"Wolf","system": {"x":1}}\'); const kit = dnd5e2024("monsters", "Wolf"); test("x", () => assert.ok(wolf && kit));',
    "tests/package.json": '{ "name": "not game data" }'
  }));
  assert.deepEqual(c.handBuiltData.sort(), ["tests/b.test.mjs", "tests/fixtures/wolf.json", "tests/fixtures/wolf.json", "tests/fixtures/wolf.yml", "tests/fixtures/wolf.yml"]);
  assert.equal(c.handBuilt.length, 0, "the unquoted form stays its own kind");
});

test("1.24.0 a repo adopting the new kind: --write starts it at today's count and lowers no other; a rise then fails", () => {
  const dir = repo({ "tests/fixtures/wolf.json": '{"name":"Wolf","system": {}}', [BASELINE_FILE]: JSON.stringify({ handBuilt: 5 }) });
  assert.deepEqual(writeBaseline(dir), { handBuilt: 0, ownFakes: 0, sourceReads: 0, noCheck: 0, realWaits: 0, moduleWaits: 0, handBuiltData: 1, rawPosition: 0, rawActiveGM: 0, rawVisible: 0, rawUpload: 0, rawGMWhisper: 0 });
  assert.equal(testQuality(dir).ok, true);
  writeFileSync(join(dir, "tests/fixtures/ogre.json"), '{"name":"Ogre","system": {"abilities": {}}}');
  const r = testQuality(dir);
  assert.equal(r.ok, false);
  assert.match(r.problems.join("\n"), /handBuiltData: 2, up from 1 \(tests\/fixtures\/ogre\.json, tests\/fixtures\/wolf\.json\)\. game data written by hand/);
});
