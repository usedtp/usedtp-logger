import * as core from "./core.mjs";
import { setCore } from "./selftest/env.mjs";

/*
 * usedtp self-test: live tests that run inside Foundry, so a module update is checked without anyone at the keyboard.
 *
 * A module registers one suite:
 *   UsedtpLogger.selfTest.register("my-module", async t => {
 *     const scene = await t.scene();
 *     await t.step("does the thing", async () => { t.ok(condition, "what should be true"); });
 *   });
 *
 * The active GM's browser runs each suite once per module version, shortly after loading the world. It works in a
 * hidden sandbox (scene, actors, combat, chat cards) that it removes afterwards. Results go to usedtp Logger under
 * the module's name (failures as errors) and a summary is whispered to the GM.
 *
 * Code layout (scripts/selftest/): env.mjs shared state and helpers, kit.mjs the TestContext a suite gets,
 * runner.mjs registering and running suites, results.mjs result files and leftovers, recover.mjs putting back settings
 * after a run that did not finish, dry-run.mjs running a branch,
 * kit-suite.mjs the logger's own live suite. Only this file imports core.mjs, so a dry run of a logger branch
 * (which rewrites this file's imports) keeps the installed core.
 */

setCore(core);

export { withTimeout, isSandbox } from "./selftest/env.mjs";
export { recover } from "./selftest/recover.mjs";
export { TestContext } from "./selftest/kit.mjs";
export { traceSource, sweepRuns } from "./selftest/results.mjs";
export { registerSettings, register, registeredSuites, installedVersion, runSuite, runRepeated, flakySteps, runPending, scheduleAutoRun } from "./selftest/runner.mjs";
export { dryRunDeps, dryRun, dryRunSetup } from "./selftest/dry-run.mjs";
export { kitSuite } from "./selftest/kit-suite.mjs";
