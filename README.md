# usedtp Logger

One log and one Error/Unclear report system for all usedtp Foundry modules. Foundry VTT v14.

## Install
Manifest URL: `https://github.com/usedtp/usedtp-logger/releases/latest/download/module.json`

Modules that use it list it under `relationships.requires`, so Foundry installs it with them.

## Where logs go
- `Data/usedtp-logs/<module>/YYYY-MM-DD/HHMMSS-nnn-id.json`, written in batches (every 30 s; errors and reports at once).
- A GM's browser writes its own entries.
- A player's browser sends its entries to the active GM as a Foundry query. The GM writes them under the user Foundry names as the sender, after checking the module id, level, size (16 KB) and rate (120 a minute per user).
- With no active GM, a player's entries wait in the browser and are sent when a GM connects. An entry the GM refuses is dropped and shown in the browser console.
- The viewer shows each entry once, even if it was written twice.
- The viewer reads the last 7 days. **Load older days** reads the rest. It draws 300 entries and says how many more there are; filter to see them.
- Fixed and Won't fix marks are saved one file per entry in `Data/usedtp-logs/status/`, so two GMs marking at once keep both. The old `report-status.json` is still read, never rewritten.
- Anything under `Data/` can be fetched by anyone who knows the world's address and the file name. Do not log secrets or personal details.
- Remove old logs by hand from the Data folder. Browsers can't delete files.

## Settings
- **Console detail** (per browser): what shows in F12.
- **Log info to file** (default off): normal actions. Warnings, errors and reports are always written.
- **Log debug to file** (default off): turn on only while chasing a problem.
- **Session digest card** (world, default on): see Session digest below.
- **Log viewer** (GM): filter by module and type, mark Fixed or Won't fix, Export JSON or text of what is shown. **Copy as bug ticket** on any entry copies it as Markdown, ready to paste into a GitHub issue or a build session: the module and its version, Foundry, system and Logger versions, who, when and which scene, the module's last calls as steps, the error's stack and the data.
- **Error / Unclear** (everyone): send a report for any registered module.

## Session digest
One card, whispered to the GMs, with a session's errors, warnings, Error/Unclear reports and unclear entries, grouped by module: how many of each, the 3 most common messages, and **Mark fixed** / **Won't fix** for each module (the same marks as the viewer; Mark fixed records each entry's module version). **Open usedtp Logs** opens the viewer. Entries already marked are left out.

- A browser cannot post a chat card while the page closes, so the card for a finished night comes when a GM next opens the world after a break of 2 hours or more. A reload during play is the same session.
- **Session digest** in the viewer's bar, or `UsedtpLogger.digest()` in a macro, posts one for the session so far at any time (for example at the end of the night). With nothing to show it says so instead of posting.
- The session is kept per GM browser (local storage), so another browser or a cleared cache starts a new one.
- Turn the automatic card off with **Session digest card**; the button still works.

## For module code
```js
const log = UsedtpLogger.register("my-module", { title: "My Module" });
log.info("text", data); log.warn("text", data); log.error("text", err, data);
log.unclear("unique-key", "text", data);       // once per session per key
await log.guard("label", async () => { ... }, { fallback, notify, rethrow }); // logs and shows an error if it throws; the notice says Logged, Sent or Saved on this computer. Returns fallback on error
log.trace(); // the last 50 calls; errors carry 10 of them, reports 30
log.openReport("error" | "unclear", context);
```
Uncaught errors whose stack points into a registered module's folder are logged automatically.
Modules use the shipped adapter, `templates/diag.mjs`, copied as `scripts/diag.mjs` (see MIGRATION.md).
The same module, level and message more than 10 times a minute is written once more after the minute with a count (`repeated`); reports are never dropped.

## Swap 2014 items for their 2024 version (1.17.3)
`UsedtpLogger.swap2014()` in a GM macro: for every item on a player character that dnd5e marks as made for the 2014 rules, it finds the item of the same name and type in dnd5e's 2024 compendiums (never a 2014 one), whispers the list, and asks before changing anything. On yes it copies each old item to the Items folder "usedtp 2014 backups", adds the 2024 item with prepared, equipped, attuned and quantity kept, then removes the old one. An item with no single 2024 match is listed and left alone. To undo one, drag its copy from that folder onto the sheet and delete the 2024 one.

## GM requests (a player asks the GM to act)
Use this instead of a module socket whenever the GM does something for a player. A socket message names no sender in Foundry v14, so the GM cannot tell who asked. A query does.
```js
// Every client, in init:
UsedtpLogger.gm.register("my-module", "openDoor", {
  validate: (data, sender) => typeof data?.wallId === "string" && canOpen(sender, data.wallId), // must return exactly true
  handler: async (data, sender) => { /* runs on the active GM */ return "opened"; },
  maxBytes: 16384, limit: 30, perMs: 10000                   // optional, these are the defaults
});
// A player:
const r = await UsedtpLogger.gm.request("my-module", "openDoor", { wallId }, { timeout: 5000 });
if (!r.ok) log().warn("door not opened", { reason: r.reason });
```
- The handler runs only on a GM, for a sender that is a user of this world, with data under `maxBytes`, under `limit` requests per `perMs` per sender, and only when `validate` returns exactly `true`. A throw or any other value means no.
- Answers: `{ ok: true, value }` or `{ ok: false, reason }`. Reasons: `no-gm`, `timeout`, `unreachable`, `not-gm`, `no-sender`, `too-big`, `rate`, `invalid`, `unknown`, `error`. Nothing throws to the caller.
- On the active GM a request runs locally with the GM as sender. A handler that throws is logged on the GM.
- Check rights in `validate` with the sender, for example `doc.canUserModify(sender, "update")`. Never trust a user id in the data.

## Self-tests (live, inside Foundry)
Each usedtp module can register live tests. When a module's version changes, the GM's browser runs them once, about 8 seconds after the world loads. The version is read from the installed module.json file, so after files are replaced on the server a browser reload is enough:
- A hidden scene, actors and combat are made in a "usedtp self-test" folder, then removed. Your view returns to your scene.
- Test chat cards are GM-only and removed afterwards. Only cards spoken by a sandbox actor count as test cards, so the GM's own rolls and messages during a run are never touched. A suite that posts a card with no sandbox speaker passes it to `t.track(card)`.
- Failures show in usedtp Logs under the module's name. A summary is whispered to the GM.
- Each run also saves its result to `Data/usedtp-logs/selftest/<module>-<version>-<time>.json` and `<module>-latest.json`: every step, pass or fail, the step count, and red warnings with the copy that raised them. A dry run (`runSuite(id, { tag: "<commit>" })`) is named by the commit.
- Dry run before a release, from a GM macro or console: `UsedtpLogger.selfTest.dryRun({ repo: "<repo>", sha: "<full commit>" })`. It loads the module from that commit, adds its English strings, runs its suite, saves the result under the short commit, whispers it to the GM, and puts the installed suite back. The module's `scripts/selftest.mjs` exports `dryRunSetup()`, returning `{ suite, title?, runner?, cleanup? }`. Hooks registered by `dryRunSetup` stay until the page reloads. A suite marks features with `await t.feature("<id>", async () => { ... })`; add `only: ["<id>"]` to run those alone (setup steps outside any feature always run).
- Resume: `dryRun({ ..., resume: true })` skips a feature that already passed for the same commit (version for an installed copy), saved in `<module>-parts.json` after each feature, and first deletes what a lost run left: documents flagged `usedtp-logger.run` that are also in the sandbox (the self-test folder, or on or about something there), owned by no player, and, for cards, written by a GM. Nothing else. Results list them under `resumed`. The installed run never resumes.
- Single steps: `dryRun({ ..., only: ["<feature>"], steps: ["<step name>"] })` runs the setup steps and those steps. `upTo: true`, or an entry `{ name, upTo: true, feature? }`, runs the feature from its start up to that step. An unknown name fails the run (`stepsNotFound`). The saved part is `<feature>@steps`, never the feature's own.
- Not run: `t.notRun("reason")` inside a step records it as not run, with the reason, never as passed. `dryRun({ ..., layout: true })` sets `t.layout` for steps a dry run normally leaves out.
- Left behind: set `t.afterFeature = async id => ["difference", ...]`; a non-empty list fails the step "left behind: <id>".
- A suite that skips itself (for example, because a needed module is off) runs again on the next load.
- Only one browser runs the tests at a time. The lock is released when the run ends.
- A run turns off manual dice entry and sets the message mode to GM only in this browser. Each old value is noted in this browser's storage first. If the tab is closed or reloaded mid-run, the next load puts the values back and frees the lock (`UsedtpLogger.selfTest.recover()` runs on every load).
- `UsedtpLogger.selfTest.isSandbox(doc)`: true for a scene or actor in the self-test folder, and for a token, item, effect, combat or card on or about one. Use it to leave sandbox scenes alone instead of checking the folder name.
- Turn it off with the setting "Run self-tests after updates". Run all suites now from a macro: `UsedtpLogger.selfTest.run({ force: true })`.
- Stability check: `UsedtpLogger.selfTest.run({ force: true, repeat: 3 })` runs each suite 3 times back to back (at most 5). Add `modules: ["<module id>"]` to run only those. A step whose result is not the same every time is flaky: the whisper lists it in bold as FLAKY with each run's result, and it counts as failed until it is fixed.
- One whisper to read (1.17.3): the last whisper repeats, for every module not run this time, its saved result with its failure and not-run lines. Modules with a failure come first. A FLAKY line says why a run did not run the step.
- Run conditions (1.17.0): no run starts until Foundry has loaded and its page is in view; if that does not happen within 2 minutes the run is skipped and runs again on the next load. During a run the screen is kept on (the browser's wake lock), so the Mac does not sleep. A step that fails while the page was hidden is recorded as not run, with the reason, because a hidden page draws nothing. While the page is hidden the run pauses between steps and goes on when it is back (1.17.1). A step cut short by the page going out of view runs once more when it is back, and a step's 30-second limit counts only time with the page in view (1.17.4). Each suite is stopped after 30 minutes with the page in view. The whisper always comes, even when a suite errors.

For module code:
```js
UsedtpLogger.selfTest.register("my-module", async t => {
  const scene = await t.scene();                      // hidden sandbox scene, viewed by this GM only
  const actor = await t.actor({ name: "Test", type: "npc" });
  const token = await t.token(actor, { x: 200, y: 200 });
  await t.check("does the thing", {                   // the list form: every new step uses it (CI "livesteps")
    place: [[token, 3, 2]],                           // put on 3,2 with no animation; other tokens go home
    do: [async () => token.actor.update({ "system.attributes.hp.value": 5 })],
    expect: [[() => token.actor.system.attributes.hp.value === 5, "the token at 5 HP"]]
  });
});
```

### Live steps: the list form (1.17.0)
`t.check(name, { place, home, turn, target, do, expect, never })` runs in this order, so a step cannot depend on an earlier one or on a fixed wait:
1. `place`: `[[token, col, row, elevation?], ...]` each put on its square with no animation, then waited for. With `home` (on by default), every other token made with `t.token()` goes back to the square it was made on.
2. `turn`: `[combat, token]` makes it that token's turn and waits until the combat shows it.
3. `target`: a token, a list of tokens, or `null` for none.
4. `do`: `[async results => ..., ...]` run one after another, each awaited, then the canvas is left to finish animating.
5. `expect`: `[[results => condition, "what should be true", { timeout }?], ...]` each waited for, never a fixed time.
6. `never`: `[[results => condition, "what must not happen", ms?], ...]` checked the whole time for ms (1.5 s by default).

CI step "livesteps" (`ci/live-steps.mjs`) holds this in place for scripts/selftest*.mjs, scripts/scenarios*.mjs and *-suite.mjs: no `setTimeout`, `pause()` or `sleep()`, and the number of steps written the old way (`t.step` or a helper around it) may only go down from `live-steps-baseline.json`. Start a new step from the closest one that passes: `node node_modules/usedtp-logger/ci/live-steps.mjs --like "<words of the new step>"`. After moving old steps to `t.check`, lower the baseline with `--write`.

CI also breaks a pull request's changed lines on purpose (`ci/breakcheck.mjs`, run in the background of "check / check" from 1.21.0): up to 20 changed lines in scripts/ are broken one at a time and only the test files that load that script run again. 9 in 10 of the breaks made must make a test fail. It starts after the test dependencies are installed, runs beside the tests on half the CPUs, and is told to stop when the check's own steps end, so no merge waits longer; a break cut short counts as neither caught nor missed. When the CHANGELOG adds a fix line, the tests the pull request adds or changes must fail on the code before the fix; that check always runs to the end. Run it locally: `node node_modules/usedtp-logger/ci/breakcheck.mjs --budget 30`.

CI step "testquality" (`ci/test-quality.mjs`) counts test faults that let bugs through and lets each count only go down from `test-quality-baseline.json`: hand-built dnd5e data (`system: {`), a test file's own fake of Foundry globals, tests reading scripts/ source, tests with no check, real waits over 50 ms, and `setTimeout` in module code. Lower the baseline with `node node_modules/usedtp-logger/ci/test-quality.mjs --write`.

Every fix line a pull request adds ends with "(why: ...)", one of the causes in `ci/breakcheck.mjs` (`WHY`). A nightly workflow (`.github/workflows/nightly.yml`; each module calls it on a schedule with `issues: write`) breaks lines changed in the last 4 weeks and keeps the issue "Breaks no test caught (nightly)"; a pull request that changes a listed file must catch each listed break in it. Each change to these checks is listed in `improvements.json` with a target, judged by the weekly workflow 2 weeks later; a miss gets a revert pull request.
### Real dnd5e 2024 data (1.24.0)
Node tests use real game data, not data written by hand: `import { dnd5e2024 } from "usedtp-logger/test-kit"`, then `dnd5e2024("monsters", "Wolf")` (packs: monsters, equipment, spells, classes, feats, origins). A name used twice needs `{ type }` or `{ _id }`. In a kit v2 world, `env.actor2024("Wolf", { name: "Test Wolf" })` and `env.item2024(actor, "equipment", "Longsword")` build them as Foundry loads them. The data is the dnd5e system's own compendium source (SRD 5.2, version and commit in test-support/dnd5e-2024/source.json); paid book or module data never goes in a test. CI step "testquality" counts game data written by hand in test code and test data files (kinds `handBuilt` and `handBuiltData`); each may only go down.

### Doors (1.20.0)
`UsedtpLogger.doors` holds one tested way to do each Foundry job that gave the same bug in several modules. Use them in new code; CI step "testquality" counts raw uses in scripts/ and lets each count only go down.
| Door | Use it for |
|---|---|
| `savedPosition(token)` | Where a token is saved `{ x, y, elevation }`. On v14 the live x and y follow the move animation. |
| `isActiveGM()` | Code that writes once for the world. With two GMs on, `isGM` alone writes twice. |
| `canSee(token)` | Whether this browser's user can see the token. |
| `saveJSON(dir, name, data)` | Saving a .json file under Data, making each missing folder first. |
| `toGMs(data)` | Chat data only the GMs get. |
| `find2024(documentName, name)` | A document by name from dnd5e's 2024 compendiums only. |
| `inViewLimit(promise, ms, msg)` | A time limit that counts only time with the page in view. |

Helpers: `check`, `step` (old form), `ok`, `equal`, `skip`, `until` (`waitFor` is deprecated: it calls `until`), `scene`, `actor`, `items` (copy from a compendium), `token`, `combat`, `target`, `fixDice`.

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
| `place(token, col, row, elevation?)` | Puts a token on a square with no animation and waits until it is stored and shown there (1.17.0). |
| `turn(combat, token)` | Makes it that token's turn and waits until the combat shows it (1.17.0). |
| `idle()` | Waits until no canvas animation runs, then two drawn frames. Use it where a fixed pause was used (1.17.0). |
| `never(fn, message, { ms })` | Fails the moment `fn` is true within ms. The only check that takes a time (1.17.0). |
| `reset(fn)`, `beforeEach(fn)` | A step's clean-up (or one run before every step). The first failed clean-up is the one fault; later steps are blocked until one works (1.17.2). |
| `pause(ms)` | Deprecated: a fixed wait, refused in live step files by CI. |

usedtp Logger runs its own suite on these helpers after each update.

## Tests
`npm test` runs Node tests with a mocked Foundry.

## Test kit for other usedtp modules

Node tests in other usedtp repos can use this repo's Foundry mock instead of copying one. It is not shipped in module.zip.

1. In the module's package.json: `"devDependencies": { "usedtp-logger": "github:usedtp/usedtp-logger#<commit sha>" }`, then `npm install`.
2. In a test: `import { installFoundry, escapeHTML, OWNERSHIP } from "usedtp-logger/test-kit";`
3. `const env = installFoundry({ users, me, settings, modules })` sets `game`, `ui`, `foundry`, `Hooks`, `CONST`, `CONFIG` and `localStorage`. `env` records uploads, notifications, socket emits, logger calls, document updates and deletes. `env.setUser(id)` switches user, `env.doc(data, { ownership })` makes a document with real permission checks, `env.deliver(channel, data)` hands a socket payload to listeners with no sender, as Foundry does. `user.query(name, data, { timeout })` runs the `CONFIG.queries` handler with `(data, { user, timeout })`, `user` being the sender; replace `env.query` to fake a timeout or a lost GM.
4. Failures-only output: `node --test --test-reporter=usedtp-logger/test-reporter tests/*.test.mjs`.

Kit v2: `const env = installWorld({ users, me, settings })` adds Foundry-like documents (create, update and delete fire hooks and check permissions), builders (`env.actor`, `env.item`, `env.scene`, `env.token`, `env.placeable`, `env.message`, `env.effect`, `env.activity`, `env.card`, `env.pack`), `env.settle()`, `env.fakeTimers(t)` and `env.queueRolls(...)`. Since 1.15.0 it also has settings definitions with onChange, DialogV2 (answers in `env.dialogAnswers`, calls in `env.dialogs`), user targets, canvas walls and grid measuring, `Combat#startCombat`, compendium packs and dnd5e cards and activities: see the top of test-support/world-more.mjs. A helper that still sets its own version of one of these replaces the kit's.

The shared PR check (`.github/workflows/check.yml`) runs `npm install` when package.json lists dependencies.
