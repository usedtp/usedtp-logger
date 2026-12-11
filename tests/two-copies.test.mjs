// Two copies of one module in one page: the installed copy, and a branch loaded by a dry run.
// Both register the same GM request. Which handler answers a player, during the dry run and after it?
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { selfTest, fakeBranch, SHA } from "./helpers/selftest-env.mjs";
import { registerGMRequest, requestGM } from "../scripts/gm-request.mjs";

// One module file, loaded twice under different URLs, as the installed copy and a dry run's branch copy are.
const dir = mkdtempSync(join(tmpdir(), "two-copies-"));
writeFileSync(join(dir, "copy.mjs"), `
export const copy = new URL(import.meta.url).searchParams.get("copy");
export function registerPing(gm) { gm.register("mod-two", "ping", { validate: () => true, handler: () => copy }); }
export async function dryRunSetup() {
  registerPing(globalThis.twoCopiesGM);
  return { suite: async t => {
    await t.step("the branch answers its own request during the run", async () => {
      const r = await CONFIG.queries["mod-two.ping"]({}, { user: game.users.get("gm1") });
      t.equal(r.value, "branch", JSON.stringify(r));
    });
  } };
}`);
const load = copy => import(`${pathToFileURL(join(dir, "copy.mjs")).href}?copy=${copy}`);
globalThis.twoCopiesGM = { register: registerGMRequest, request: requestGM };
const ask = () => CONFIG.queries["mod-two.ping"]({}, { user: game.users.get("gm1") });

test("a dry run's branch copy answers GM requests during the run, and the installed copy answers again after it", async () => {
  const installed = await load("installed");
  installed.registerPing(globalThis.twoCopiesGM);
  assert.deepEqual(await ask(), { ok: true, value: "installed" });
  assert.deepEqual(await requestGM("mod-two", "ping", {}), { ok: true, value: "installed" }, "the GM's own local call too");

  fakeBranch({ "module.json": { id: "mod-two", title: "Mod Two" } });
  selfTest.dryRunDeps.importModule = () => load("branch");
  const r = await selfTest.dryRun({ repo: "mod-two", sha: SHA });
  assert.equal(r.passed, 1, JSON.stringify(r.steps));

  assert.deepEqual(await ask(), { ok: true, value: "installed" }, "a player's request after the dry run reaches the installed copy");
  assert.deepEqual(await requestGM("mod-two", "ping", {}), { ok: true, value: "installed" }, "the GM's own local call too");
});

test("a dry run that fails in setup still puts the installed handler back", async () => {
  fakeBranch({ "module.json": { id: "mod-two", title: "Mod Two" } });
  selfTest.dryRunDeps.importModule = async () => {
    const branch = await load("broken");
    return { dryRunSetup: () => { branch.registerPing(globalThis.twoCopiesGM); throw new Error("setup broke"); } };
  };
  const r = await selfTest.dryRun({ repo: "mod-two", sha: SHA });
  assert.equal(r.failed, 1);
  assert.deepEqual(await ask(), { ok: true, value: "installed" });
});
