import { test } from "node:test";
import assert from "node:assert/strict";
import { uploads, store, whispers, notes, selfTest, kit, SHA, BASE, fakeBranch } from "./helpers/selftest-env.mjs";

test("dryRun refuses a missing repo or a short commit before fetching anything", async () => {
  let fetched = 0;
  selfTest.dryRunDeps.fetch = async () => { fetched++; return { ok: false }; };
  await assert.rejects(selfTest.dryRun({ sha: SHA }), /repo/);
  await assert.rejects(selfTest.dryRun({ repo: "mod-x", sha: "0123456" }), /40-character/);
  assert.equal(fetched, 0);
});

test("dryRun loads the branch at the commit, merges its lang file, runs the suite tagged with the short commit, whispers it and puts back the installed suite and strings", async () => {
  game.i18n.translations = { MODX: { old: "Old", keep: "Keep" } };
  selfTest.register("mod-x", async t => { await t.step("installed step", async () => t.ok(true)); }, { title: "Mod X" });
  const asked = fakeBranch({
    "module.json": { id: "mod-x", title: "Mod X", languages: [{ lang: "en", path: "lang/en.json" }] },
    "lang/en.json": { MODX: { old: "New", added: "Added" }, NEWGROUP: { deep: { key: "Deep" } } }
  });
  let imported = null; let seenLang = null; let setupArgs = null;
  selfTest.dryRunDeps.importModule = async (url, opts) => {
    imported = { url, source: opts?.source };
    return { dryRunSetup: async args => { setupArgs = args; return { suite: async t => {
      await t.step("branch step", async () => { seenLang = structuredClone(game.i18n.translations.MODX); t.equal(game.i18n.translations.NEWGROUP?.deep?.key, "Deep", "new nested group live"); });
    } }; } };
  };
  const before = whispers.length;
  const r = await selfTest.dryRun({ repo: "mod-x", sha: SHA });
  assert.ok(asked.length && asked.every(u => u.startsWith(BASE("mod-x"))), `only the pinned commit is fetched: ${JSON.stringify(asked)}`);
  assert.deepEqual(imported, { url: `${BASE("mod-x")}scripts/selftest.mjs`, source: undefined }, "another module's selftest.mjs is imported straight from the commit");
  assert.equal(setupArgs?.tag, "0123456");
  assert.deepEqual(seenLang, { old: "New", keep: "Keep", added: "Added" }, "branch strings are live during the run");
  assert.equal(r.kind, "dry-run");
  assert.equal(r.tag, "0123456");
  assert.equal(r.passed, 1, JSON.stringify(r.steps));
  assert.equal(r.steps[0].name, "branch step");
  assert.deepEqual(game.i18n.translations, { MODX: { old: "Old", keep: "Keep" } }, "strings restored after the run, new groups removed");
  const w = whispers.slice(before);
  assert.equal(w.length, 1, "one whisper");
  assert.deepEqual(w[0].whisper, ["gm1"], "whispered to this GM");
  assert.match(w[0].content, /Mod X dry run \(0123456\): 1 passed \/ 0 failed \/ 0 not run/);
  const again = await selfTest.runSuite("mod-x");
  assert.equal(again.steps[0]?.name, "installed step", "the installed suite is registered again after the dry run");
});

test("dryRun of a branch without dryRunSetup saves and whispers a failed result, restores strings and suite, and the next dry run can start", async () => {
  game.i18n.translations = { MODY: { a: "A" } };
  selfTest.register("mod-y", async t => { await t.step("installed y", async () => t.ok(true)); });
  fakeBranch({ "module.json": { id: "mod-y", title: "Mod Y" }, "lang/en.json": { MODY: { a: "B" }, NEWY: { b: "C" } } });
  selfTest.dryRunDeps.importModule = async () => ({ suite: async () => {} });
  const up = uploads.length; const before = whispers.length;
  const r = await selfTest.dryRun({ repo: "mod-y", sha: SHA });
  assert.equal(r.failed, 1);
  assert.match(r.steps[0].error, /dryRunSetup/);
  assert.ok(uploads.slice(up).some(u => /^mod-y-0123456-\d{8}-\d{6}\.json$/.test(u.name) && u.body.failed === 1 && u.body.kind === "dry-run"),
    `failed result saved under the tag: ${JSON.stringify(uploads.slice(up).map(u => u.name))}`);
  assert.match(whispers.slice(before)[0]?.content ?? "", /dryRunSetup/);
  assert.deepEqual(game.i18n.translations, { MODY: { a: "A" } }, "strings restored after a failed dry run");
  assert.equal((await selfTest.runSuite("mod-y")).steps[0]?.name, "installed y", "installed suite untouched by a failed dry run");
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({ suite: async t => { await t.step("ok", async () => t.ok(true)); } }) });
  const next = await selfTest.dryRun({ repo: "mod-y", sha: SHA });
  assert.equal(next?.passed, 1, "a second dry run starts after a failed one");
});

test("a second dryRun while one runs is refused with a notice", async () => {
  fakeBranch({ "module.json": { id: "mod-z", title: "Mod Z" } });
  let release; const gate = new Promise(r => { release = r; });
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({ suite: async t => { await t.step("waits", async () => { await gate; }); } }) });
  let started; const inStep = new Promise(r => { started = r; });
  selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({ suite: async t => { await t.step("waits", async () => { started(); await gate; }); } }) });
  const first = selfTest.dryRun({ repo: "mod-z", sha: SHA });
  await inStep;
  const notesBefore = notes.length;
  const second = await selfTest.dryRun({ repo: "mod-z", sha: SHA });
  assert.equal(second, null);
  assert.ok(notes.slice(notesBefore).some(n => /dryRunBusy/.test(String(n))), `notice shown: ${JSON.stringify(notes.slice(notesBefore))}`);
  await game.settings.set("usedtp-logger", "selfTestLock", {});
  const stateBefore = structuredClone(store.get("usedtp-logger.selfTestState") ?? {});
  const pending = await selfTest.runPending({ force: true });
  assert.deepEqual(pending, [], "runPending does nothing while a dry run has the branch suite registered");
  assert.deepEqual(store.get("usedtp-logger.selfTestState") ?? {}, stateBefore, "no branch result stored as the installed version");
  release();
  assert.equal((await first).passed, 1);
});

test("dryRun of usedtp-logger runs the branch's own runner, with the branch imports pointed at the installed core", async () => {
  const src = `import { MODULE_ID } from "./core.mjs";\nimport { x } from './other.mjs';\nexport const y = 1;`;
  fakeBranch({ "module.json": { id: "usedtp-logger", title: "usedtp Logger" }, "scripts/selftest.mjs": src });
  let source = null; const calls = [];
  selfTest.dryRunDeps.importModule = async (url, opts) => {
    source = opts?.source;
    return { dryRunSetup: () => ({ suite: async () => {}, runner: {
      register: (id) => calls.push(["register", id]),
      runSuite: async (id, o) => { calls.push(["runSuite", id, o?.tag]); return { moduleId: id, title: "usedtp Logger", kind: "dry-run", tag: o.tag, passed: 8, failed: 0, stepCount: 8, steps: [], redWarnings: [] }; }
    } }) };
  };
  const r = await selfTest.dryRun({ repo: "usedtp-logger", sha: SHA });
  assert.ok(source, "the logger's selftest.mjs is imported from its rewritten source");
  assert.match(source, /from "[^"]*\/scripts\/core\.mjs"/);
  assert.doesNotMatch(source, /cdn\.jsdelivr\.net[^"]*core\.mjs/, "core is the installed copy, not the branch");
  assert.ok(source.includes(`'${BASE("usedtp-logger")}scripts/other.mjs'`), `other relative imports come from the commit: ${source}`);
  assert.deepEqual(calls, [["register", "usedtp-logger"], ["runSuite", "usedtp-logger", "0123456"]]);
  assert.equal(r.passed, 8);
});

test("a red 'does not exist' warning lists who deleted that document, in which step and from which copy", async () => {
  selfTest.register("mod-t", async t => {
    await t.step("deletes twice", async () => {
      Hooks.call("preDeleteActiveEffect", { id: "abcdefghijklmnop", name: "Prone" });
      Hooks.call("preDeleteActiveEffect", { id: "abcdefghijklmnop", name: "Prone" });
      Hooks.call("preDeleteActiveEffect", { id: "zzzzzzzzzzzzzzzz", name: "Other" });
      ui.notifications.warn('ActiveEffect "abcdefghijklmnop" does not exist!');
    });
  });
  const r = await selfTest.runSuite("mod-t");
  const red = r.redWarnings[0];
  assert.equal(red?.step, "deletes twice", JSON.stringify(r.redWarnings));
  assert.equal(red.deletes?.length, 2, `both deletes of that id, not the other one: ${JSON.stringify(red)}`);
  assert.equal(red.deletes[0].name, "Prone");
  assert.equal(red.deletes[0].type, "ActiveEffect");
  assert.equal(red.deletes[0].step, "deletes twice");
  // In Node no copy is under /modules/ or a blob, so traceSource says "other"; live it says branch / installed: <id>.
  assert.equal(red.deletes[0].source, "other");
  assert.ok(red.deletes.every(d => d.name === "Prone"), JSON.stringify(red.deletes));
});

test("the logger's own dryRunSetup runs the kit suite on the branch runner", () => {
  const s = selfTest.dryRunSetup();
  assert.equal(s.suite, selfTest.kitSuite);
  assert.equal(s.runner.runSuite, selfTest.runSuite);
  assert.equal(s.runner.register, selfTest.register);
});

/* ---------- Features and only (B80 Part A) ---------- */

test("split: the real selftest.mjs, loaded as a branch, imports the installed core and its parts from the commit", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../scripts/selftest.mjs", import.meta.url), "utf8");
  fakeBranch({ "module.json": { id: "usedtp-logger", title: "usedtp Logger" }, "scripts/selftest.mjs": src });
  let source = null;
  const real = selfTest.dryRunDeps.importModule;
  selfTest.dryRunDeps.importModule = async (url, opts) => {
    source = opts?.source;
    return { dryRunSetup: () => ({ suite: async () => {}, runner: { register() {}, runSuite: async (id, o) => ({ moduleId: id, title: "t", kind: "dry-run", tag: o.tag, passed: 0, failed: 0, stepCount: 0, steps: [], redWarnings: [] }) } }) };
  };
  try { await selfTest.dryRun({ repo: "usedtp-logger", sha: SHA }); } finally { selfTest.dryRunDeps.importModule = real; }
  const froms = [...source.matchAll(/from\s*"([^"]+)"/g)].map(m => m[1]);
  assert.equal(froms.filter(f => /core\.mjs$/.test(f)).length, 1, `one core import: ${froms.join(", ")}`);
  assert.doesNotMatch(froms.find(f => /core\.mjs$/.test(f)), /jsdelivr/, "core is the installed copy");
  const parts = froms.filter(f => f.includes("/scripts/selftest/"));
  assert.ok(parts.length >= 6 && parts.every(f => f.startsWith(BASE("usedtp-logger"))), `parts come from the commit: ${parts.join(", ")}`);
});

test("split: no file under scripts/selftest/ imports core.mjs (only the entry does)", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const dir = new URL("../scripts/selftest/", import.meta.url);
  for (const f of readdirSync(dir)) assert.doesNotMatch(readFileSync(new URL(f, dir), "utf8"), /(\bfrom|\bimport\s*\()\s*["'][^"']*core\.mjs/, f);
});

/* ---- Item 10 (UL-9): dryRun runs only usedtp repos of installed modules, and only for a GM ---- */

test("dryRun refuses another GitHub owner before fetching anything", async () => {
  let fetched = 0;
  selfTest.dryRunDeps.fetch = async () => { fetched++; return { ok: false }; };
  await assert.rejects(selfTest.dryRun({ repo: "mod-x", sha: SHA, owner: "someone" }), /usedtp/);
  assert.equal(fetched, 0);
});

test("dryRun refuses a branch whose module is not installed or is not that repo's", async () => {
  const realGet = game.modules.get;
  game.modules.get = id => (id === "not-installed" ? undefined : realGet(id));
  selfTest.dryRunDeps.importModule = async () => { throw new Error("must not import"); };
  try {
    fakeBranch({ "module.json": { id: "not-installed", title: "N" } });
    let r = await selfTest.dryRun({ repo: "mod-n", sha: SHA });
    assert.match(r.steps[0].error, /not installed/);
    fakeBranch({ "module.json": { id: "mod-other", title: "O", url: "https://github.com/usedtp/elsewhere" } });
    r = await selfTest.dryRun({ repo: "mod-n", sha: SHA });
    assert.match(r.steps[0].error, /mod-n/);
    fakeBranch({ "module.json": { id: "mod-other", title: "O", url: "https://github.com/usedtp/mod-n" } });
    selfTest.dryRunDeps.importModule = async () => ({ dryRunSetup: () => ({ suite: async t => { await t.step("ok", async () => t.ok(true)); } }) });
    r = await selfTest.dryRun({ repo: "mod-n", sha: SHA });
    assert.equal(r.passed, 1, "id differs from the repo but its url names the repo (wall_toggle)");
  } finally { game.modules.get = realGet; }
});

test("only a GM can run suites or a dry run", async () => {
  const gmUser = game.user;
  game.user = { id: "p1", name: "Player", isGM: false };
  try {
    selfTest.register("mod-gate", async t => { await t.step("ok", async () => t.ok(true)); });
    await assert.rejects(selfTest.runSuite("mod-gate"), /GM/);
    await assert.rejects(selfTest.dryRun({ repo: "mod-gate", sha: SHA }), /GM/);
  } finally { game.user = gmUser; }
});
