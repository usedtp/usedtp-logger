// ci/live-steps.mjs: live self-test steps use the kit (no fixed waits; new steps in the t.check list form).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { codeOnly, countSteps, fixedWaits, likeSteps, liveSteps, stepWrappers } from "../ci/live-steps.mjs";
import { check } from "../ci/check.mjs";

const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function repo(files, baseline) {
  const dir = mkdtempSync(join(tmpdir(), "usedtp-live-"));
  made.push(dir);
  mkdirSync(join(dir, "scripts", "selftest"), { recursive: true });
  for (const [name, src] of Object.entries(files)) writeFileSync(join(dir, "scripts", name), src);
  if (baseline !== undefined) writeFileSync(join(dir, "live-steps-baseline.json"), JSON.stringify({ steps: baseline }));
  return dir;
}

test("a fixed wait in a live step file fails, with file and line; the same word in a comment or string does not", () => {
  const dir = repo({
    "selftest.mjs": [
      "export async function suite(t) {",
      "  await new Promise(r => setTimeout(r, 1500));",
      "  await t.pause(300);",
      "  // a pause( in a comment, and \"setTimeout(\" in a message, are fine",
      "  await sleep(100);",
      "}"
    ].join("\n"),
    "main.mjs": "setTimeout(() => {}, 5);\n"
  }, 0);
  const bad = fixedWaits(dir);
  assert.deepEqual(bad.map(b => b.split(": ")[0]), ["scripts/selftest.mjs:2", "scripts/selftest.mjs:3", "scripts/selftest.mjs:5"]);
  assert.match(bad[0], /setTimeout is a fixed wait: wait for a state/);
  assert.equal(liveSteps(dir).ok, false);
});

test("live step files are selftest*, scenarios* and *-suite files under scripts/, nested too", () => {
  const dir = repo({ "scenarios.mjs": "sleep(1);\n", "selftest-bar.mjs": "pause(1);\n", "selftest/kit-suite.mjs": "setTimeout(f);\n", "helpers.mjs": "sleep(1);\n" }, 0);
  assert.deepEqual(fixedWaits(dir).map(b => b.split(":")[0]).sort(), ["scripts/scenarios.mjs", "scripts/selftest-bar.mjs", "scripts/selftest/kit-suite.mjs"]);
});

test("t.check steps are free; t.step calls and calls of a helper around t.step count against the baseline", () => {
  const src = [
    "export async function suite(t) {",
    "  const barStep = (name, fn) => t.step(`Bar: ${name}`, fn);",
    "  const helper = x => x + 1;",
    "  await t.step(\"one\", async () => {});",
    "  await barStep(\"two\", async () => {});",
    "  await barStep(\"three\", async () => { helper(2); });",
    "  await t.check(\"four\", { do: [], expect: [] });",
    "}"
  ].join("\n");
  const dir = repo({ "selftest.mjs": src }, 3);
  const c = countSteps(dir);
  assert.deepEqual(c.wrappers, ["barStep", "suite"]);
  assert.equal(c.count, 4, "the wrapper's own t.step, the plain one and two barStep calls");
  assert.equal(liveSteps(dir).ok, false, "4 is over the baseline of 3");
  writeFileSync(join(dir, "live-steps-baseline.json"), JSON.stringify({ steps: 4 }));
  assert.equal(liveSteps(dir).ok, true, "at the baseline it passes");
});

test("a repo with no baseline file allows no old-style step", () => {
  const dir = repo({ "selftest.mjs": "export async function suite(t) { await t.step(\"a\", () => {}); }\n" });
  const r = liveSteps(dir);
  assert.equal(r.ok, false);
  assert.match(r.problems[0], /1 live steps written as free code .*0 allowed.*t\.check/);
});

test("stepWrappers reads only the helper's own body, not the next function", () => {
  const code = codeOnly("const name = x => x.name;\nconst run = async (t) => { await t.step(name(1), () => {}); };\n");
  assert.deepEqual([...stepWrappers(code)], ["run"]);
});

test("--like lists existing steps sharing the most words, t.check first on a tie", () => {
  const dir = repo({ "selftest.mjs": [
    "await t.step(\"Push moves the goblin\", f);",
    "await t.check(\"Push stops at a wall\", {});",
    "await t.step(\"Sap on a hit\", f);"
  ].join("\n") }, 3);
  const found = likeSteps(dir, "push the goblin east");
  assert.deepEqual(found.map(f => f.name), ["Push moves the goblin", "Push stops at a wall"]);
  assert.equal(likeSteps(dir, "push")[0].kind, "check");
  assert.equal(found[0].at, "scripts/selftest.mjs:1");
});

test("npm run check has a livesteps step that reports the problems", () => {
  const dir = repo({ "selftest.mjs": "await t.pause(100);\n" }, 0);
  const [r] = check(dir, ["livesteps"]);
  assert.equal(r.step, "livesteps");
  assert.equal(r.ok, false);
  assert.match(r.out, /selftest\.mjs:1: pause\(\) is a fixed wait/);
});
