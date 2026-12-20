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
    { handBuilt: 1, ownFakes: 1, sourceReads: 1, noCheck: 1, realWaits: 1, moduleWaits: 1 });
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
