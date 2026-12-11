import { test } from "node:test";
import assert from "node:assert/strict";
import { uploads, selfTest, SHA, fakeBranch, names, serveParts, lastParts, donePart, partsFile, stepsSuite } from "./helpers/selftest-env.mjs";

test("step has feature: each record names the feature it ran in, null for setup", async () => {
  selfTest.register("mod-feat", async t => {
    await t.step("s0", async () => t.ok(true));
    await t.feature("a", async () => { await t.step("a1", async () => t.ok(true)); await t.step("bad", async () => t.ok(false)); await t.step("nr", async () => t.notRun("no")); });
    await t.step("after", async () => t.ok(true));
  });
  const r = await selfTest.runSuite("mod-feat");
  assert.deepEqual(r.steps.map(s => s.feature), [null, "a", "a", "a", null]);
});

test("step has feature: a left behind record names its feature", async () => {
  selfTest.register("mod-featleft", async t => {
    t.afterFeature = async () => ["effect Prone"];
    await t.feature("a", async () => { await t.step("a1", async () => t.ok(true)); });
  });
  const r = await selfTest.runSuite("mod-featleft");
  assert.deepEqual(r.steps.map(s => [s.name, s.feature]), [["a1", "a"], ["left behind: a", "a"]]);
});

test("steps runs only named: setup and the named step; the others leave no record", async () => {
  stepsSuite("mod-steps", { a: ["a1", "a2", "a3"], b: ["b1"] });
  const r = await selfTest.runSuite("mod-steps", { only: ["a"], steps: ["a2"] });
  assert.deepEqual(names(r), ["s0", "a2"]);
  assert.equal(r.passed, 2);
  assert.equal(r.stepCount, 2);
  assert.deepEqual(r.stepsNotFound, []);
});

test("shared name runs all", async () => {
  stepsSuite("mod-shared", { a: ["x", "y", "x"] });
  const r = await selfTest.runSuite("mod-shared", { only: ["a"], steps: ["x"] });
  assert.deepEqual(names(r), ["s0", "x", "x"]);
});

test("upTo stops after the named step", async () => {
  stepsSuite("mod-upto");
  const r = await selfTest.runSuite("mod-upto", { only: ["a"], steps: ["a2"], upTo: true });
  assert.deepEqual(names(r), ["s0", "a1", "a2"]);
});

test("upTo on one entry: up to it, then only the other named steps", async () => {
  stepsSuite("mod-mixed", { a: ["a1", "a2", "a3", "a4", "a5"] });
  const r = await selfTest.runSuite("mod-mixed", { only: ["a"], steps: [{ name: "a2", upTo: true }, "a4"] });
  assert.deepEqual(names(r), ["s0", "a1", "a2", "a4"]);
});

test("upTo with two targets in one feature runs up to the last of them", async () => {
  stepsSuite("mod-two", { a: ["a1", "a2", "a3", "a4"] });
  const r = await selfTest.runSuite("mod-two", { only: ["a"], steps: ["a1", "a3"], upTo: true });
  assert.deepEqual(names(r), ["s0", "a1", "a2", "a3"]);
});

test("upTo entry with a feature stops only inside that feature", async () => {
  stepsSuite("mod-scope", { a: ["a1", "a2"], b: ["b1", "b2", "b3"] });
  const r = await selfTest.runSuite("mod-scope", { only: ["a", "b"], steps: ["a1", { name: "b2", upTo: true, feature: "b" }] });
  assert.deepEqual(names(r), ["s0", "a1", "b1", "b2"]);
});

test("upTo still runs afterFeature for that feature", async () => {
  const asked = [];
  selfTest.register("mod-uptoafter", async t => {
    t.afterFeature = async id => { asked.push(id); return []; };
    await t.feature("a", async () => { await t.step("a1", async () => t.ok(true)); await t.step("a2", async () => t.ok(true)); });
  });
  const r = await selfTest.runSuite("mod-uptoafter", { only: ["a"], steps: ["a1"], upTo: true });
  assert.deepEqual(names(r), ["a1"]);
  assert.deepEqual(asked, ["a"]);
});

test("steps needs only", async () => {
  stepsSuite("mod-needs");
  await assert.rejects(selfTest.runSuite("mod-needs", { steps: ["a2"] }), /steps needs only/);
  await assert.rejects(selfTest.dryRun({ repo: "mod-needs", sha: SHA, steps: ["a2"] }), /steps needs only/);
});

test("an empty or malformed steps list is refused", async () => {
  stepsSuite("mod-badsteps");
  for (const steps of [[], "a2", [""], [{ upTo: true }]]) {
    await assert.rejects(selfTest.runSuite("mod-badsteps", { only: ["a"], steps }), /steps must be/, JSON.stringify(steps));
  }
});

test("step not found is listed and fails the run", async () => {
  stepsSuite("mod-nf", { a: ["a1"] });
  const r = await selfTest.runSuite("mod-nf", { only: ["a"], steps: ["zz"] });
  assert.deepEqual(r.stepsNotFound, ["zz"]);
  assert.equal(r.failed, 1, JSON.stringify(r.steps));
  assert.deepEqual(r.steps.filter(s => s.pass === false).map(s => s.name), ["step not found: zz"]);
});

test("a skipped suite run with steps reports nothing as not found", async () => {
  selfTest.register("mod-nfskip", async t => { t.skip("not ready"); });
  const r = await selfTest.runSuite("mod-nfskip", { only: ["a"], steps: ["a1"] });
  assert.equal(r.failed, 0, JSON.stringify(r.steps));
  assert.deepEqual(r.stepsNotFound, []);
});

test("steps part kept apart: a steps run never counts as its area passing", async () => {
  stepsSuite("mod-apart");
  const up = uploads.length;
  await selfTest.runSuite("mod-apart", { only: ["a"], steps: ["a2"] });
  const saved = lastParts("mod-apart", up);
  assert.equal(saved.parts.a, undefined, JSON.stringify(saved.parts));
  assert.deepEqual(saved.parts["a@steps"].steps, ["a2"]);
  assert.equal(saved.parts["a@steps"].failed, 0);
  const restore = serveParts(saved);
  try {
    const next = uploads.length;
    const r = await selfTest.runSuite("mod-apart", { only: ["a"], resume: true });
    assert.deepEqual(names(r), ["s0", "a1", "a2", "a3"]);
    assert.deepEqual(r.resumed, []);
    assert.deepEqual(Object.keys(lastParts("mod-apart", next).parts).sort(), ["a", "a@steps"]);
  } finally { restore(); }
});

test("steps run resumes a passed @steps part with the same list, and only that", async () => {
  stepsSuite("mod-sres");
  const up = uploads.length;
  await selfTest.runSuite("mod-sres", { only: ["a"], steps: ["a2"] });
  const restore = serveParts(lastParts("mod-sres", up));
  try {
    const r = await selfTest.runSuite("mod-sres", { only: ["a"], steps: ["a2"], resume: true });
    assert.deepEqual(names(r), ["s0"]);
    assert.deepEqual(r.resumed, ["a@steps"]);
    assert.deepEqual(r.stepsNotFound, [], "the resumed part's steps were found before");
    assert.equal(r.failed, 0);
    const other = await selfTest.runSuite("mod-sres", { only: ["a"], steps: ["a3"], resume: true });
    assert.deepEqual(names(other), ["s0", "a3"], "another list is not resumed");
    const upTo = await selfTest.runSuite("mod-sres", { only: ["a"], steps: ["a2"], upTo: true, resume: true });
    assert.deepEqual(names(upTo), ["s0", "a1", "a2"], "alone passing is not upTo passing");
  } finally { restore(); }
});

test("a failed @steps part and an area part are not resumed by a steps run", async () => {
  stepsSuite("mod-sfail");
  const restore = serveParts(partsFile("mod-sfail", { a: donePart(), "a@steps": donePart({ failed: 1, steps: ["a2"], found: ["a2"] }) }));
  try {
    const r = await selfTest.runSuite("mod-sfail", { only: ["a"], steps: ["a2"], resume: true });
    assert.deepEqual(names(r), ["s0", "a2"]);
    assert.deepEqual(r.resumed, []);
  } finally { restore(); }
});

test("dryRun passes steps and upTo on to the runner", async () => {
  fakeBranch({ "module.json": { id: "mod-dst", title: "Mod DST" } });
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({
    suite: async t => { await t.feature("a", async () => { for (const n of ["a1", "a2", "a3"]) await t.step(n, async () => t.ok(true)); }); }
  }) });
  assert.deepEqual(names(await selfTest.dryRun({ repo: "mod-dst", sha: SHA, only: ["a"], steps: ["a2"] })), ["a2"]);
  assert.deepEqual(names(await selfTest.dryRun({ repo: "mod-dst", sha: SHA, only: ["a"], steps: ["a2"], upTo: true })), ["a1", "a2"]);
});

test("a resumed steps run still reports the step that was never found", async () => {
  stepsSuite("mod-nfres", { a: ["a1"] });
  const up = uploads.length;
  await selfTest.runSuite("mod-nfres", { only: ["a"], steps: ["a1", "zz"] });
  const restore = serveParts(lastParts("mod-nfres", up));
  try {
    const r = await selfTest.runSuite("mod-nfres", { only: ["a"], steps: ["a1", "zz"], resume: true });
    assert.deepEqual(r.resumed, ["a@steps"]);
    assert.deepEqual(r.stepsNotFound, ["zz"]);
    assert.equal(r.failed, 1, JSON.stringify(r.steps));
  } finally { restore(); }
});
