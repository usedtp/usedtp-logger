import { test } from "node:test";
import assert from "node:assert/strict";
import { uploads, store, whispers, selfTest, SHA, fakeBranch, featureSuite, names, serveParts, lastParts, donePart, partsFile, abSuite } from "./helpers/selftest-env.mjs";

test("only one feature: setup and that feature run, the others are skipped whole", async () => {
  featureSuite("mod-only");
  const up = uploads.length;
  const r = await selfTest.runSuite("mod-only", { only: ["b"] });
  assert.deepEqual(names(r), ["s0", "b1"]);
  assert.deepEqual(r.features, ["b"]);
  assert.deepEqual(r.only, ["b"]);
  assert.equal(r.failed, 0);
  assert.deepEqual(uploads.slice(up).find(u => u.name === "mod-only-latest.json")?.body.only, ["b"], "result file carries only");
});

test("no only: everything runs", async () => {
  featureSuite("mod-all");
  const r = await selfTest.runSuite("mod-all");
  assert.deepEqual(names(r), ["s0", "a1", "a2", "b1"]);
  assert.deepEqual(r.features, ["a", "b"]);
  assert.equal(r.only, null);
});

test("only naming an unknown feature fails the run", async () => {
  featureSuite("mod-unk");
  const r = await selfTest.runSuite("mod-unk", { only: ["zzz"] });
  assert.equal(r.failed, 1, JSON.stringify(r.steps));
  assert.equal(r.steps.find(s => s.name === "unknown feature zzz")?.pass, false);
  assert.deepEqual(r.features, []);
  const mixed = await selfTest.runSuite("mod-unk", { only: ["a", "zzz"] });
  assert.deepEqual(names(mixed), ["s0", "a1", "a2", "unknown feature zzz"], "a known feature beside an unknown one runs, and the run still fails");
  assert.equal(mixed.failed, 1, JSON.stringify(mixed.steps));
});

test("an empty only is refused: it would run no feature and pass", async () => {
  featureSuite("mod-empty");
  await assert.rejects(selfTest.runSuite("mod-empty", { only: [] }), /only/);
  await assert.rejects(selfTest.runSuite("mod-empty", { only: "b" }), /only/);
  await assert.rejects(selfTest.dryRun({ repo: "mod-empty", sha: SHA, only: [] }), /only/);
});

test("dryRun passes only on to the runner; the result file and the whisper name it", async () => {
  fakeBranch({ "module.json": { id: "mod-do", title: "Mod DO" } });
  let seen = "not called";
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({
    suite: async t => { await t.step("s0", async () => t.ok(true)); await t.feature("a", async () => { await t.step("a1", async () => t.ok(true)); }); await t.feature("b", async () => { await t.step("b1", async () => t.ok(true)); }); },
    runner: { register: selfTest.register, runSuite: (id, o) => { seen = o.only; return selfTest.runSuite(id, o); } }
  }) });
  const up = uploads.length; const before = whispers.length;
  const r = await selfTest.dryRun({ repo: "mod-do", sha: SHA, only: ["b"] });
  assert.deepEqual(seen, ["b"], "runSuite called with only");
  assert.deepEqual(names(r), ["s0", "b1"]);
  assert.deepEqual(uploads.slice(up).find(u => /^mod-do-0123456-/.test(u.name))?.body.only, ["b"]);
  assert.match(whispers.slice(before)[0].content, /only b/);
});

test("the installed run is full: runPending never uses only", async () => {
  featureSuite("mod-pend");
  await game.settings.set("usedtp-logger", "selfTestLock", {});
  const results = await selfTest.runPending({ force: true, only: ["b"] });
  const r = results.find(x => x.moduleId === "mod-pend");
  assert.deepEqual(names(r), ["s0", "a1", "a2", "b1"]);
  assert.deepEqual(r.features, ["a", "b"]);
  assert.equal(r.only, null);
});

test("a skipped suite run with only stays skipped: no unknown feature failure", async () => {
  selfTest.register("mod-skip", async t => { t.skip("not ready"); });
  const r = await selfTest.runSuite("mod-skip", { only: ["a"] });
  assert.equal(r.skipped, "not ready");
  assert.equal(r.failed, 0, JSON.stringify(r.steps));
});

/* ---------- Parts, resume, not run, left behind (B85 Part 1) ---------- */

/** Serve a parts file (or none) the way Foundry serves Data files. Returns a restore function. */

test("parts saved: the parts file is uploaded after each feature", async () => {
  abSuite("mod-parts");
  const up = uploads.length;
  await selfTest.runSuite("mod-parts");
  const files = uploads.slice(up).filter(u => u.name === "mod-parts-parts.json");
  assert.equal(files.length, 2, "after a and after b");
  assert.ok(files[0].body.parts.a && !files[0].body.parts.b, `first upload has a only: ${JSON.stringify(files[0].body)}`);
  const last = files.at(-1).body;
  assert.equal(last.parts.a.passed, 1); assert.equal(last.parts.b.passed, 1);
  assert.equal(last.parts.a.failed, 0); assert.equal(last.parts.b.failed, 0);
  assert.equal(last.kind, "installed"); assert.equal(last.version, "1.0.0");
});

test("resume skips a saved feature that passed", async () => {
  abSuite("mod-res");
  const restore = serveParts(partsFile("mod-res", { a: donePart() }));
  const up = uploads.length;
  try {
    const r = await selfTest.runSuite("mod-res", { resume: true });
    assert.deepEqual(names(r), ["s0", "b1"]);
    assert.deepEqual(r.resumed, ["a"]);
    assert.deepEqual(r.features, ["b"]);
    assert.ok(lastParts("mod-res", up).parts.a && lastParts("mod-res", up).parts.b, "the skipped part stays in the file");
  } finally { restore(); }
});

test("resume reruns a failed feature", async () => {
  abSuite("mod-refail");
  const restore = serveParts(partsFile("mod-refail", { a: donePart({ passed: 0, failed: 1 }) }));
  try {
    const r = await selfTest.runSuite("mod-refail", { resume: true });
    assert.ok(names(r).includes("a1"), JSON.stringify(names(r)));
    assert.deepEqual(r.resumed, []);
  } finally { restore(); }
});

test("without resume a saved part changes nothing", async () => {
  abSuite("mod-nores");
  const restore = serveParts(partsFile("mod-nores", { a: donePart() }));
  try {
    const r = await selfTest.runSuite("mod-nores");
    assert.deepEqual(names(r), ["s0", "a1", "b1"]);
    assert.deepEqual(r.resumed, []);
  } finally { restore(); }
});

test("another sha is not resumed; the same sha is", async () => {
  fakeBranch({ "module.json": { id: "mod-sha", title: "Mod SHA" } });
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({ suite: async t => {
    await t.feature("a", async () => { await t.step("a1", async () => t.ok(true)); });
  } }) });
  const file = sha => partsFile("mod-sha", { a: donePart() }, { kind: "dry-run", sha, tag: sha.slice(0, 7) });
  let restore = serveParts(file("f".repeat(40)));
  try {
    const r = await selfTest.dryRun({ repo: "mod-sha", sha: SHA, resume: true });
    assert.deepEqual(names(r), ["a1"]); assert.deepEqual(r.resumed, []);
  } finally { restore(); }
  restore = serveParts(file(SHA));
  try {
    const r = await selfTest.dryRun({ repo: "mod-sha", sha: SHA, resume: true });
    assert.deepEqual(names(r), []); assert.deepEqual(r.resumed, ["a"]);
  } finally { restore(); }
});

test("sweep before resume deletes only documents flagged by another run", async () => {
  const gone = [];
  const doc = (id, run) => ({ id, name: id, folder: { name: "usedtp self-test" }, flags: run ? { "usedtp-logger": { run } } : {}, delete: async () => gone.push(id) });
  const before = { actors: game.actors, scenes: game.scenes, combats: game.combats, messages: game.messages };
  Object.assign(game, { actors: [doc("F"), doc("G", "old"), doc("H", "now")], scenes: [], combats: [], messages: [] });
  try {
    await selfTest.sweepRuns("now");
    assert.deepEqual(gone, ["G"]);
  } finally { Object.assign(game, before); }
});

test("a resumed run sweeps old run documents before the suite starts", async () => {
  const gone = [];
  const before = game.actors;
  game.actors = [{ id: "L", name: "L", folder: { name: "usedtp self-test" }, flags: { "usedtp-logger": { run: "old" } }, delete: async () => gone.push("L") }];
  let atStart;
  selfTest.register("mod-sweep", async t => { atStart = [...gone]; await t.step("ok", async () => t.ok(true)); });
  try {
    await selfTest.runSuite("mod-sweep");
    assert.deepEqual(gone, [], "no sweep without resume");
    await selfTest.runSuite("mod-sweep", { resume: true });
    assert.deepEqual(atStart, ["L"]);
  } finally { game.actors = before; }
});

test("actors made by the runner carry the run flag and keep their own flags", async () => {
  let made, runId;
  selfTest.register("mod-flag", async t => { runId = t.runId; made = await t.actor({ name: "X", type: "npc", flags: { other: { a: 1 } } }); });
  await selfTest.runSuite("mod-flag");
  assert.ok(runId);
  assert.equal(made.flags["usedtp-logger"].run, runId);
  assert.equal(made.flags.other.a, 1);
});

test("cards made during a run get the run flag before they are saved", async () => {
  const stamped = [];
  let runId;
  selfTest.register("mod-cardflag", async t => {
    runId = t.runId;
    const actor = await t.actor({ name: "Test Caster", type: "npc" });
    Hooks.call("preCreateChatMessage", { author: { id: "gm1" }, speaker: { actor: actor.id }, updateSource: d => stamped.push(d) });
    Hooks.call("preCreateChatMessage", { author: { id: "someone" }, speaker: {}, updateSource: d => stamped.push({ wrong: d }) });
  });
  await selfTest.runSuite("mod-cardflag");
  assert.deepEqual(stamped, [{ "flags.usedtp-logger.run": runId }]);
});

test("not run: t.notRun ends the step as not run, never as passed", async () => {
  selfTest.register("mod-nr", async t => {
    await t.step("s0", async () => t.ok(true));
    await t.step("layout", async () => { t.notRun("dry run: bar layout"); throw new Error("never reached"); });
  });
  const before = whispers.length;
  const r = await selfTest.runSuite("mod-nr");
  assert.equal(r.notRun, 1);
  assert.equal(r.passed, 1, JSON.stringify(r.steps));
  assert.equal(r.failed, 0, JSON.stringify(r.steps));
  assert.notEqual(r.steps[1].pass, true);
  assert.deepEqual(r.notRunSteps, [{ name: "layout", reason: "dry run: bar layout" }]);
  await selfTest.runPending({ force: true });
  assert.match(whispers.slice(before).at(-1).content, /1 passed \/ 0 failed \/ 1 not run/);
});

test("not run is kept in the part, and a resumed part still reports it", async () => {
  selfTest.register("mod-nrp", async t => {
    await t.feature("a", async () => { await t.step("layout", async () => t.notRun("installed run only")); });
  });
  const up = uploads.length;
  await selfTest.runSuite("mod-nrp");
  const saved = lastParts("mod-nrp", up);
  assert.equal(saved.parts.a.notRun, 1); assert.equal(saved.parts.a.passed, 0);
  const restore = serveParts({ ...saved, moduleId: "mod-nrp" });
  try {
    const r = await selfTest.runSuite("mod-nrp", { resume: true });
    assert.deepEqual(r.resumed, ["a"]);
    assert.equal(r.notRun, 1);
    assert.equal(r.passed, 0);
    const again = await selfTest.runSuite("mod-nrp", { resume: true, layout: true });
    assert.deepEqual(again.resumed, [], "asking for layout steps reruns a part that skipped some");
  } finally { restore(); }
});

test("left behind: a non-empty afterFeature diff fails a step named after the feature", async () => {
  const asked = [];
  selfTest.register("mod-left", async t => {
    t.afterFeature = async id => { asked.push(id); return id === "a" ? ["effect Prone on fighter"] : []; };
    await t.feature("a", async () => { await t.step("a1", async () => t.ok(true)); });
    await t.feature("b", async () => { await t.step("b1", async () => t.ok(true)); });
  });
  const up = uploads.length;
  const r = await selfTest.runSuite("mod-left");
  assert.deepEqual(asked, ["a", "b"]);
  assert.deepEqual(names(r), ["a1", "left behind: a", "b1"]);
  assert.match(r.steps[1].error, /Prone/);
  assert.equal(r.failed, 1);
  assert.equal(lastParts("mod-left", up).parts.a.failed, 1, "so a resume runs it again");
});

test("a feature that throws outside a step is saved as failed", async () => {
  selfTest.register("mod-throw", async t => { await t.feature("a", async () => { throw new Error("boom"); }); });
  const up = uploads.length;
  const r = await selfTest.runSuite("mod-throw");
  assert.equal(r.failed, 1);
  assert.equal(lastParts("mod-throw", up).parts.a.failed, 1);
});

test("dryRun passes layout on; a suite sees it", async () => {
  fakeBranch({ "module.json": { id: "mod-lay", title: "Mod LAY" } });
  const seen = [];
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({ suite: async t => { seen.push(t.layout); } }) });
  await selfTest.dryRun({ repo: "mod-lay", sha: SHA });
  await selfTest.dryRun({ repo: "mod-lay", sha: SHA, layout: true });
  assert.deepEqual(seen, [false, true]);
});

test("installed run never resumes", async () => {
  abSuite("mod-inst");
  await game.settings.set("usedtp-logger", "selfTestLock", {});
  const restore = serveParts(partsFile("mod-inst", { a: donePart(), b: donePart() }));
  try {
    const r = (await selfTest.runPending({ force: true })).find(x => x.moduleId === "mod-inst");
    assert.deepEqual(r.features, ["a", "b"]);
    assert.deepEqual(r.resumed, []);
  } finally { restore(); }
});

/* ---------- 1.5.0 review: resume must never turn a failure or a step that never ran into green ---------- */

test("an id used twice in one run: a failure in the first block is kept, and the second block still runs", async () => {
  selfTest.register("mod-twice", async t => {
    await t.feature("a", async () => { await t.step("bad", async () => t.ok(false, "first block fails")); });
    await t.feature("a", async () => { await t.step("good", async () => t.ok(true)); });
  });
  const up = uploads.length;
  const r = await selfTest.runSuite("mod-twice");
  assert.deepEqual(names(r), ["bad", "good"]);
  const part = lastParts("mod-twice", up).parts.a;
  assert.equal(part.failed, 1, JSON.stringify(part));
  assert.equal(part.passed, 1, JSON.stringify(part));
  const resumed = await selfTest.runSuite("mod-twice", { resume: true });
  assert.deepEqual(names(resumed), ["bad", "good"], "no saved part: both blocks run on resume too");
  assert.equal(resumed.failed, 1);
});

test("a feature that skips the suite is never saved as passed", async () => {
  let skip = true;
  selfTest.register("mod-skipf", async t => {
    await t.feature("a", async () => { if (skip) return t.skip("no pack"); await t.step("a1", async () => t.ok(true)); });
  });
  const up = uploads.length;
  const first = await selfTest.runSuite("mod-skipf");
  assert.equal(first.skipped, "no pack");
  const saved = lastParts("mod-skipf", up);
  assert.equal(saved?.parts?.a, undefined, JSON.stringify(saved));
  skip = false;
  const restore = serveParts(saved ? { ...saved, moduleId: "mod-skipf" } : null);
  try {
    const r = await selfTest.runSuite("mod-skipf", { resume: true });
    assert.deepEqual(names(r), ["a1"]);
    assert.deepEqual(r.resumed, []);
  } finally { restore(); }
});

test("installed parts of another version, or of a dry run, are not resumed", async () => {
  for (const [id, over] of [["mod-oldver", { version: "0.9.0" }], ["mod-otherkind", { kind: "dry-run", sha: SHA }]]) {
    abSuite(id);
    const restore = serveParts(partsFile(id, { a: donePart() }, over));
    try {
      const r = await selfTest.runSuite(id, { resume: true });
      assert.deepEqual(names(r), ["s0", "a1", "b1"], id);
      assert.deepEqual(r.resumed, [], id);
    } finally { restore(); }
  }
});

test("sweep removes old-run cards, combats and scenes too", async () => {
  const gone = [];
  const doc = (id, extra) => ({ id, folder: { name: "usedtp self-test" }, flags: { "usedtp-logger": { run: "old" } }, delete: async () => gone.push(id), ...extra });
  const scene = doc("S");
  const actor = doc("A0", { delete: async () => {} });
  const before = { actors: game.actors, scenes: game.scenes, combats: game.combats, messages: game.messages };
  Object.assign(game, { actors: { contents: [actor], get: id => (id === "A0" ? actor : null) }, scenes: { contents: [scene] }, combats: [doc("C", { folder: null, scene })],
    messages: { contents: [doc("M", { folder: null, author: { isGM: true }, speaker: { actor: "A0" } })] } });
  try {
    await selfTest.sweepRuns("now");
    assert.deepEqual(gone, ["M", "C", "S"]);
  } finally { Object.assign(game, before); }
});

test("scenes and combats made by the runner carry the run flag", async () => {
  const made = {};
  const before = { Scene: globalThis.Scene, Combat: globalThis.Combat, canvas: globalThis.canvas };
  globalThis.Scene = { create: async d => { made.scene = d; return { id: "sc", ...d, view: async () => { globalThis.canvas = { ready: true, scene: { id: "sc" } }; }, delete: async () => {} }; } };
  globalThis.Combat = { create: async d => { made.combat = d; return { id: "co", ...d, createEmbeddedDocuments: async () => [], startCombat: async () => {}, delete: async () => {} }; } };
  let runId;
  selfTest.register("mod-sc", async t => { runId = t.runId; await t.scene(); await t.combat([]); });
  try {
    const r = await selfTest.runSuite("mod-sc");
    assert.equal(r.failed, 0, JSON.stringify(r.steps));
    assert.equal(made.scene.flags["usedtp-logger"].run, runId);
    assert.equal(made.combat.flags["usedtp-logger"].run, runId);
  } finally { Object.assign(globalThis, before); }
});

test("both whispers list what did not run; the stored state counts it; a throwing afterFeature fails the feature", async () => {
  selfTest.register("mod-wh", async t => {
    t.afterFeature = async () => { throw new Error("cannot compare"); };
    await t.feature("a", async () => { await t.step("layout", async () => t.notRun("dry run: bar layout")); });
  });
  await game.settings.set("usedtp-logger", "selfTestLock", {});
  const before = whispers.length;
  const r = (await selfTest.runPending({ force: true })).find(x => x.moduleId === "mod-wh");
  assert.equal(r.failed, 1, JSON.stringify(r.steps));
  assert.match(r.steps.find(s => s.name === "left behind: a").error, /cannot compare/);
  assert.match(whispers.slice(before).at(-1).content, /NOT RUN<\/b> layout: dry run: bar layout/);
  assert.equal(store.get("usedtp-logger.selfTestState")["mod-wh"].notRun, 1);
  fakeBranch({ "module.json": { id: "mod-whd", title: "Mod WHD" } });
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({ suite: async t => { await t.step("layout", async () => t.notRun("dry run: bar layout")); } }) });
  const mark = whispers.length;
  await selfTest.dryRun({ repo: "mod-whd", sha: SHA });
  assert.match(whispers.slice(mark)[0].content, /NOT RUN<\/b> layout: dry run: bar layout/);
});

/* ---------- Rerun after a fix (B96, 17-test-process Part 8): steps, upTo, feature on each step, @steps parts ---------- */
