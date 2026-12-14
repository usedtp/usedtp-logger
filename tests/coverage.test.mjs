// Coverage floor (testing fix 7): ci/coverage.mjs and the coverage step of ci/check.mjs, on throwaway repos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { coverage, compare, BASELINE } from "../ci/coverage.mjs";
import { check } from "../ci/check.mjs";

// CI has npm; a Mac with only Foundry's own runtime does not (B118).
const NO_NPM = spawnSync("npm", ["--version"]).error ? "npm is not installed" : false;

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "usedtp-cov-test-"));
  mkdirSync(join(dir, "scripts"));
  mkdirSync(join(dir, "tests"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "m", type: "module", scripts: { test: "node --test tests/*.test.mjs" } }));
  writeFileSync(join(dir, "scripts/a.mjs"), [
    "// a comment line does not count",
    "export function used(x) {",
    "  return x + 1;",
    "}",
    "export function unused(x) {",
    "  const y = x * 2;",
    "  return y;",
    "}",
    ""
  ].join("\n"));
  writeFileSync(join(dir, "scripts/b.mjs"), "export const b = 1;\n");
  writeFileSync(join(dir, "tests/a.test.mjs"), [
    'import { test } from "node:test";',
    'import { used } from "../scripts/a.mjs";',
    'test("used", () => { if (used(1) !== 2) throw new Error("no"); });',
    ""
  ].join("\n"));
  return dir;
}
const baseline = dir => JSON.parse(readFileSync(join(dir, BASELINE), "utf8"));

test("without coverage-baseline.json the floor is off and runs nothing", () => {
  const dir = repo();
  assert.deepEqual(coverage(dir), { ok: true, skipped: true, problems: [] });
  const [r] = check(dir, ["coverage"]);
  assert.equal(r.ok, true);
  assert.equal(r.skipped, true);
});

test("--write records whole percents and marks a file no test loads as null; the same tests then pass", { skip: NO_NPM }, () => {
  const dir = repo();
  const w = coverage(dir, { write: true });
  assert.equal(w.ok, true);
  assert.deepEqual(w.unloaded, ["scripts/b.mjs"]);
  // a.mjs: 5 lines count (not the comment or the lone braces); both export lines and used's body ran: 3 of 5.
  assert.deepEqual(baseline(dir), { "scripts/a.mjs": 60, "scripts/b.mjs": null });
  assert.deepEqual(coverage(dir), { ok: true, problems: [] });
});

test("a file that drops below its figure, a new file no test loads, and a file gone from scripts/ each fail", { skip: NO_NPM }, () => {
  const dir = repo();
  coverage(dir, { write: true });
  writeFileSync(join(dir, BASELINE), JSON.stringify({ "scripts/a.mjs": 80, "scripts/b.mjs": null, "scripts/gone.mjs": 50 }));
  writeFileSync(join(dir, "scripts/new.mjs"), "export const n = 1;\n");
  const r = coverage(dir);
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, [
    "scripts/a.mjs: 60% of lines run, baseline 80%",
    "scripts/new.mjs: no test loads it",
    "scripts/gone.mjs: in coverage-baseline.json but not in scripts/ (remove it there)"
  ]);
});

test("a file the baseline lists as loaded fails when no test loads it any more", () => {
  assert.deepEqual(compare({ "scripts/x.mjs": 0 }, new Map([["scripts/x.mjs", null]])), ["scripts/x.mjs: no test loads it"]);
  assert.deepEqual(compare({ "scripts/x.mjs": null }, new Map([["scripts/x.mjs", 10]])), [], "a file that gains a test passes");
});

test("npm run check: the tests step writes coverage once and the coverage step reads it; failing tests are not measured", { skip: NO_NPM }, () => {
  const dir = repo();
  coverage(dir, { write: true });
  const r = check(dir, ["tests", "coverage"]);
  assert.deepEqual(r.map(x => [x.step, x.ok]), [["tests", true], ["coverage", true]], JSON.stringify(r));
  writeFileSync(join(dir, "tests/a.test.mjs"), 'import { test } from "node:test";\ntest("x", () => { throw new Error("broken"); });\n');
  const bad = check(dir, ["tests", "coverage"]);
  assert.deepEqual(bad.map(x => [x.step, x.ok]), [["tests", false], ["coverage", false]]);
  assert.equal(bad[1].out, "not measured: the tests failed");
  rmSync(dir, { recursive: true, force: true });
});
