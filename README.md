# usedtp Logger

One log and one Error/Unclear report system for all usedtp Foundry modules. Foundry VTT v14.

## Install
Manifest URL: `https://github.com/usedtp/usedtp-logger/releases/latest/download/module.json`

Modules that use it list it under `relationships.requires`, so Foundry installs it with them.

## Where logs go
- `Data/usedtp-logs/<module>/YYYY-MM-DD/HHMMSS-nnn-id.json`, written in batches (every 30 s; errors and reports at once).
- A GM's browser writes its own entries.
- A player's browser sends its entries to every GM. One GM writes them: the GM with the lowest user id among GMs running usedtp Logger. A GM whose browser has the logger off is never chosen.
- With no GM running usedtp Logger online, a player's entries wait in the browser and are sent when one connects.
- The viewer shows each entry once, even if two GMs wrote it.
- Remove old logs by hand from the Data folder. Browsers can't delete files.

## Settings
- **Console detail** (per browser): what shows in F12.
- **Log info to file** (default on): normal actions.
- **Log debug to file** (default off): turn on only while chasing a problem.
- **Log viewer** (GM): filter by module and type, mark Fixed or Won't fix, Export JSON.
- **Error / Unclear** (everyone): send a report for any registered module.

## For module code
```js
const log = UsedtpLogger.register("my-module", { title: "My Module" });
log.info("text", data); log.warn("text", data); log.error("text", err, data);
log.unclear("unique-key", "text", data);       // once per session per key
await log.guard("label", async () => { ... }); // logs and shows an error if it throws; the notice says Logged, Sent or Saved on this computer
log.openReport("error" | "unclear", context);
```
Uncaught errors whose stack points into a registered module's folder are logged automatically.

## Self-tests (live, inside Foundry)
Each usedtp module can register live tests. When a module's version changes, the GM's browser runs them once, about 8 seconds after the world loads. The version is read from the installed module.json file, so after files are replaced on the server a browser reload is enough:
- A hidden scene, actors and combat are made in a "usedtp self-test" folder, then removed. Your view returns to your scene.
- Test chat cards are GM-only and removed afterwards.
- Failures show in usedtp Logs under the module's name. A summary is whispered to the GM.
- Each run also saves its result to `Data/usedtp-logs/selftest/<module>-<version>-<time>.json` and `<module>-latest.json`: every step, pass or fail, the step count, and red warnings with the copy that raised them. A dry run (`runSuite(id, { tag: "<commit>" })`) is named by the commit.
- Dry run before a release, from a GM macro or console: `UsedtpLogger.selfTest.dryRun({ repo: "<repo>", sha: "<full commit>" })`. It loads the module from that commit, adds its English strings, runs its suite, saves the result under the short commit, whispers it to the GM, and puts the installed suite back. The module's `scripts/selftest.mjs` exports `dryRunSetup()`, returning `{ suite, title?, runner?, cleanup? }`. Hooks registered by `dryRunSetup` stay until the page reloads. A suite marks features with `await t.feature("<id>", async () => { ... })`; add `only: ["<id>"]` to run those alone (setup steps outside any feature always run).
- Resume: `dryRun({ ..., resume: true })` skips a feature that already passed for the same commit (version for an installed copy), saved in `<module>-parts.json` after each feature, and first deletes what a lost run left (documents flagged `usedtp-logger.run`; nothing else). Results list them under `resumed`. The installed run never resumes.
- Single steps: `dryRun({ ..., only: ["<feature>"], steps: ["<step name>"] })` runs the setup steps and those steps. `upTo: true`, or an entry `{ name, upTo: true, feature? }`, runs the feature from its start up to that step. An unknown name fails the run (`stepsNotFound`). The saved part is `<feature>@steps`, never the feature's own.
- Not run: `t.notRun("reason")` inside a step records it as not run, with the reason, never as passed. `dryRun({ ..., layout: true })` sets `t.layout` for steps a dry run normally leaves out.
- Left behind: set `t.afterFeature = async id => ["difference", ...]`; a non-empty list fails the step "left behind: <id>".
- A suite that skips itself (for example, because a needed module is off) runs again on the next load.
- Only one browser runs the tests at a time. The lock is released when the run ends. If the page is reloaded during a run, the lock expires after 10 minutes.
- Turn it off with the setting "Run self-tests after updates". Run all suites now from a macro: `UsedtpLogger.selfTest.run({ force: true })`.

For module code:
```js
UsedtpLogger.selfTest.register("my-module", async t => {
  const scene = await t.scene();                      // hidden sandbox scene, viewed by this GM only
  const actor = await t.actor({ name: "Test", type: "npc" });
  const token = await t.token(actor, { x: 200, y: 200 });
  await t.step("does the thing", async () => { t.ok(true, "what should be true"); });
});
```
Helpers: `step`, `ok`, `equal`, `skip`, `waitFor`, `scene`, `actor`, `items` (copy from a compendium), `token`, `combat`, `target`, `fixDice`.

Shared test kit (1.2.0). Use these instead of writing your own copy in each test file:
| Helper | What it does |
|---|---|
| `until(fn, message, { timeout })` | Waits up to 10 s. `message` can be a function: it is read at the timeout, so the failure shows the state then. |
| `where(token)` | "Name at 3,2 up 0": the stored position in grid squares, not the animated one. |
| `settle(token, { at: { col, row } })` | Waits for the stored position, then for the animation to finish and stay put. |
| `wallAt(x1, y1, x2, y2, data)` | A wall on the sandbox scene in grid squares. Add `{ sight: 0, light: 0 }` to test movement only. |
| `effectOn(actor, data)`, `dropEffects(actor, test)` | Add one effect; remove the matching ones. An effect already deleted by another copy is not an error. |
| `messageIds()`, `newCard(before, test, { what })` | Snapshot the chat, then wait for a new card. The failure lists the new cards. |
| `useActivity(actor, itemName, which)` | Uses an activity found by item name and activity id, name or type, without dialogs. |
| `press(selector, { root, label })` | Clicks the first visible, enabled match. Never clicks a hidden button. |
| `cardButton(message, action)` | Opens the chat tab and presses a card's button. |
| `pause(ms)` | Waits. |

usedtp Logger runs its own suite on these helpers after each update.

## Tests
`npm test` runs Node tests with a mocked Foundry.

## Test kit for other usedtp modules

Node tests in other usedtp repos can use this repo's Foundry mock instead of copying one. It is not shipped in module.zip.

1. In the module's package.json: `"devDependencies": { "usedtp-logger": "github:usedtp/usedtp-logger#<commit sha>" }`, then `npm install`.
2. In a test: `import { installFoundry, escapeHTML, OWNERSHIP } from "usedtp-logger/test-kit";`
3. `const env = installFoundry({ users, me, settings, modules })` sets `game`, `ui`, `foundry`, `Hooks`, `CONST`, `CONFIG` and `localStorage`. `env` records uploads, notifications, socket emits, logger calls, document updates and deletes. `env.setUser(id)` switches user, `env.doc(data, { ownership })` makes a document with real permission checks, `env.deliver(channel, data, userId)` hands a socket payload to listeners with its sender.
4. Failures-only output: `node --test --test-reporter=usedtp-logger/test-reporter tests/*.test.mjs`.

The shared PR check (`.github/workflows/check.yml`) runs `npm install` when package.json lists dependencies.
