# Changelog

## 1.24.0
- Test kit: real dnd5e 2024 data for Node tests. `dnd5e2024(pack, name)` gives a monster, item, spell, class, feat or origin exactly as the dnd5e system stores it in its own compendium (SRD 5.2, dnd5e 6.1.2), and `env.actor2024(name)` and `env.item2024(actor, pack, name)` make it the way Foundry loads it (new id, live activities). The data is in test-support/dnd5e-2024, rebuilt only with `ci/dnd5e-data.mjs`; it is not in the module zip.
- CI: test quality counts a new kind, `handBuiltData`: game data written by hand in a test data file (.json, .yml) or with a quoted key (`"system": {`). Before, a monster written by hand in a .json file passed the hand-built check unseen (Flight Plan 0.65.0's tests). Each repo starts the count at today's number; it may only go down. Play is unchanged.

## 1.23.1
- CI: lint started in 1.23.0 kept the install step open until lint ended (about 3 seconds), because GitHub ends a step only when all its output is closed. Lint's output now goes only to its file, so the step ends at once.

## 1.23.0
- CI: the shared check is quicker than before 1.18.0. Lint, the slowest quick check, now runs in the background beside the tests, as the break check does, and reports in the last step. The CI scripts come from the repo's own usedtp-logger devDependency instead of a second checkout; the check fails if that devDependency is pinned to another commit than `ci-ref`. Nothing is checked less.

## 1.22.0
- CI: the shared check has 4 steps after setup instead of 12, so a merge waits about as long as before 1.18.0. GitHub's runner takes about half a second to start each step: the quick checks (syntax, lint, 2024 rules, live steps, test quality, process changes) now run in one step, the break check starts in the install step and gives its result in the last step. Nothing is checked less.
- `ci/check.mjs --only` takes several steps at once: `--only syntax,lint`.

## 1.21.0
- CI: the break check no longer makes a merge wait longer. Since 1.18.0 it ran as a second job that "check" waited for. In a small module that job's own start-up took longer than the module's whole check: Wall Movement Toggle's check went from about 12 seconds to 22 and then 31. Its time limit also read the check's recent times, which now included that wait, so the limit grew with every run. Now it runs in the background of the check job itself, beside the tests, and is told to stop when the check's own steps end. The fix check still always runs to the end.
- CI: the "breaks" job is gone, and the shared check no longer needs `actions: read` (callers that grant it need no change).

## 1.20.1
- Self-test: the find2024 step looks up the Dagger, the item the kit suite already copies from dnd5e's 2024 equipment, so the step rests on a name proven in a real world.

## 1.20.0
- New: `UsedtpLogger.doors`, one tested way to do each Foundry job that gave the same bug in several modules. `savedPosition(token)`: where a token is saved, not where its move animation has it. `isActiveGM()`: only the active GM's browser writes. `canSee(token)`: Foundry's own answer on the canvas, the hidden flag off it. `saveJSON(dir, name, data)`: makes each missing folder and refuses names Foundry will not upload. `toGMs(data)`: a GM-only card through Foundry's "gm" message mode, dropping any whisper list first. `find2024(documentName, name)`: only from dnd5e's 2024 compendiums. `inViewLimit`: a time limit that counts only time with the page in view. Each names the Foundry page or the past fixes it comes from.
- CI: step "testquality" also counts module code that does a door's job by hand (raw position reads, activeGM, isVisible, uploads, GM whispers). Each count may only go down, so new code uses the door. A kind the baseline does not list yet starts at today's count with `--write`.
- Self-test: five new steps check each door on real Foundry and dnd5e.
- Test kit: documents have `_source`, and `env.sliding(token, at)` shows a token mid-move; `ChatMessage.applyMode`; a token placeable's `isVisible`; FilePicker `browse` fails on a missing folder and `createDirectory` on one that is there, as in Foundry; `env.dirs` lists the folders made; the kit's `UsedtpLogger.doors` is the real one.

## 1.19.0
- CI: every fix line a pull request adds to a CHANGELOG ends with "(why: ...)" naming why the build got it wrong: no test checked it, fixed elsewhere before, same fault in several modules, 2024 rule misread, 2014 rule used, hand-built test data, documentation not read, or written nowhere. The break check refuses a fix line without one.
- CI: new nightly workflow (`.github/workflows/nightly.yml`, callable by each module). It breaks up to 200 lines changed in the last 4 weeks and keeps one issue, "Breaks no test caught (nightly)", listing the breaks no test noticed. A pull request that changes one of those files must catch the break of each listed line in it.
- CI: new weekly workflow and `improvements.json`. Each change to these checks names what it should move, its value per week before, a target and a judging date 2 weeks on; at most 5 are open (CI step "improvements"). The weekly job measures each due change from the module repos' public changelogs, releases and test-quality baselines, opens a revert pull request for a miss, and records the results in one pull request. Its pull requests start their checks only when someone pushes to them.
- The shared check now also asks for `issues: read`: a calling workflow lists `contents: read`, `actions: read` and `issues: read`.

## 1.18.0
- CI: new "breaks" job beside "check". It breaks up to 20 of a pull request's changed lines in scripts/ on purpose, one at a time, and reruns only the test files that load that script. 9 in 10 of the breaks must make a test fail. It stops when its time is up, the median time of the repo's last successful check jobs, so no merge waits longer. On Flight Plan's real pull request that added the creatures panel, 5 of 20 breaks were caught: it would have been stopped. "check" waits for its result.
- CI: when a pull request's CHANGELOG adds a fix line, the tests it adds or changes must fail on the code before the fix and pass after it.
- CI: new step "testquality". Counts of hand-built dnd5e data in tests, a test file's own fakes of Foundry, tests reading module source, tests with no check, real waits in tests and `setTimeout` in module code may only go down from `test-quality-baseline.json`.
- A repo that calls the shared check must add `actions: read` to every workflow that calls it (check and release), or the run stops at startup.

## 1.17.5
- Fix: `UsedtpLogger.swap2014()` stopped with "Cannot use 'in' operator to search for 'rules' in 1" in a real world, before it listed or changed anything. It asked Foundry for each 2024 compendium's index with an extra field; it now uses the index Foundry already holds and reads each item's source rules only where they are an object. A compendium that cannot be read is listed in the plan instead of stopping the swap.
- The world check "no item made for the 2014 rules on a player character" now also says what `UsedtpLogger.swap2014()` would do, worked out on the world's real compendiums without changing anything, so the self-test whisper shows the swap works before the GM runs it.

## 1.17.4
- Fix: a step running when the Foundry page went out of view timed out and was recorded as not run, instead of waiting (seen live on 2026-12-19: 5 Flight Plan steps). Since 1.17.1 the run paused only between steps; a step already running kept a 30-second limit on the wall clock while the browser slowed the hidden page's timers. Now a step's limit counts only time with the page in view, and a step cut short by a hidden page runs once more when the page is back, after the suite's reset. Only if it is cut short again is it recorded as not run.

## 1.17.3
- One whisper to paste: the last self-test whisper now repeats, for every module not run this time, its saved result with its failure and not-run lines. Modules with a failure are listed first, so the other modules' lines never push a failure out of sight. A result saved by an older version shows its counts only until that module runs again.
- A FLAKY line now says why a run did not run the step (seen live on 2026-12-19: a Flight Plan step skipped one of 3 runs with no reason shown).
- New: `UsedtpLogger.swap2014()` swaps items made for the 2014 rules on player characters for their 2024 version from dnd5e's 2024 compendiums, after a whispered list and a confirm. Prepared, equipped, attuned and quantity are kept; each old item is copied to the Items folder "usedtp 2014 backups" first. Items with no 2024 match are listed and left alone.

## 1.17.2
- One stuck window no longer reads as 100 failures. In the live 3-run of 2026-12-18, Flight Plan's second run failed 101 steps with the same "planner closed" error: one step left the planner open and every later step failed on its own clean-up. Now a step's clean-up goes through `t.reset(fn)` (or `t.beforeEach(fn)` for every step): the first failed clean-up is the one fault, the steps after it are blocked (not run) until a clean-up works again, and the whisper shows one BLOCKED line with the count. Blocked steps are not counted as flaky.

## 1.17.1
- Fix: a self-test run could end with no whisper at all (seen live on 2026-12-18 during Flight Plan's 3-run). Now:
  - The whisper always comes. A suite whose run errors gets a failed line that names the error, and the suites after it still run. If something else stops the run, a short whisper says so and lists what ran.
  - A run no longer crawls or fails because the Foundry page went out of view. The browser runs a hidden page's timers about once a minute, so the run now pauses between steps while the page is hidden and goes on when it is back, with a notice. A step cut short by a hidden page is not counted as flaky.
  - Each suite is stopped after 30 minutes with its page in view, so a stuck suite is reported instead of holding the run and its whisper forever.
  - The whisper lists at most 15 failures per module and says how many more are in the result file; long errors are cut. If Foundry still refuses the card, a short one with the counts is posted.
  - A run first removes what a stopped run left in the self-test sandbox (its scene, actors, combat).
  - Messages when a run is already going in this browser, or another GM browser holds the run.
- New: `UsedtpLogger.selfTest.run({ force: true, repeat: 3, modules: ["flight-plan"] })` runs only the named modules.

## 1.17.0
- Live self-tests are steadier by construction. Most retests of a build were caused by faults in the test steps, not the modules, and the same faults kept coming back because each step was written from scratch. The fixes now live in the test kit:
  - No run starts while Foundry is still loading or its page is hidden. After 2 minutes the run is skipped and runs again on the next load.
  - The screen is kept on during a run (the browser's wake lock), so the Mac does not sleep mid-run.
  - A step that fails while the Foundry page was hidden is recorded as not run, with the reason, instead of as a failure.
  - New step form `t.check`: place tokens, take a turn, target, run actions in order, then wait for the expected results. Every token it does not place goes back to its starting square, so no step depends on where an earlier one left it.
  - New helpers: `t.place`, `t.turn`, `t.idle` (wait for the canvas to stop animating, in place of fixed pauses) and `t.never` (check that something does not happen).
- Stability check: `UsedtpLogger.selfTest.run({ force: true, repeat: 3 })` runs each suite 3 times. A step whose result changes is named as FLAKY in the whisper and counts as failed.
- CI: new "Live steps use the test kit" step in every module's check. It fails on a fixed wait in a live step file, and on more old-style steps than the repo's live-steps-baseline.json allows, so new steps use `t.check`.
- usedtp Logger's own suite has two new steps that check `t.check`, `t.place` and `t.never` in Foundry.

## 1.16.1
- The self-test step about 2014-rules items now fails only when a player character carries one. Items in the Items directory and on other actors (mostly adventure loot) are listed in one logged warning instead.
- Developer only: 5 tests that need npm are skipped where npm is missing, and one test works in a folder with spaces in its name.

## 1.16.0
- The 2024 rules (2024 PHB, DMG and Monster Manual) are the rule set for every usedtp module. dnd5e ships its 2014 and 2024 content side by side, and a flight-plan self-test once took the 2014 Bulette. Three guards now stop that:
  - CI: a new "2024 rules only" step in every module's check fails on a 2014 dnd5e compendium named in code, a search across every compendium (which includes the 2014 ones), or a 2014-only rules name (such as Use an Object, Ki Points, Half-Orc) in scripts, lang, data or templates. The names are in ci/rules-2014-terms.json, each checked absent from the 2024 books.
  - Self-test kit: `t.items()` refuses a 2014 compendium and any item dnd5e stamps as made for the 2014 rules. New `t.find2024(type, name)` finds a document in the 2024 compendiums only, and returns null rather than fall back to 2014.
  - Live self-test: two new steps check the world. dnd5e's Rules Version setting must be Modern (Legacy makes dnd5e itself use the 2014 rules), and no world item or actor's item may be made for the 2014 rules; the step lists each one it finds.
- `UsedtpLogger.rules2024` tells module code which compendiums hold 2024 content (`isPack2024`, `isPack2014`, `packs()`).

## 1.15.1
- The self-test whisper now has a line for every usedtp module, not only the ones that ran on this load:
  - A module already tested at its installed version shows "already tested at this version" with that result. Before, it left no line, so a module seemed to have dropped out.
  - An active module that needs usedtp Logger but registered no self-test this load (its ready hook failed, or it has none) shows in bold as "no self-test registered this load".

## 1.15.0
- Test kit v2 (`installWorld`) now has the Foundry and dnd5e parts the module repos added themselves as KIT-GAP lines, in the shapes they used. Nothing changes in the module itself, and every module suite passes on it unchanged (8 repos, 1,404 tests).
- Foundry: wall, door, disposition and grid constants; walls get Foundry's schema defaults (door 0, move/sight/light/sound 20); `isSelf`, `isActiveGM`, `targets` and `updateTokenTargets()` on users, iterable `game.users`; `game.settings.settings`, `menus`, `registerMenu`, `storage` and `onChange` after a set that changes the value; `game.time`, `game.packs` (`env.pack`), `game.keybindings`, `ui.controls`, `ui.combat`; `ApplicationV2`, `HandlebarsApplicationMixin` and `DialogV2` (prompt, wait, confirm, query) answered from `env.dialogAnswers` and recorded in `env.dialogs`; `foundry.utils.getRoute` and `Color` (a light's `config.color.css`); `Roll.replaceFormulaData`, `Roll.safeEval` and max/min/floor/ceil/round/abs in formulas; `ChatMessage.getSpeakerActor` and `getWhisperRecipients`.
- Documents: `Actor#hasPlayerOwner` and `statuses` (from enabled effects), `Scene#isView`, `TokenDocument#isLinked`, `getCenterPoint`, `measureMovementPath`; `Combat#scene` is the Scene document (stored as its id) and `startCombat()` fires `combatStart`; canvas walls and lighting layers with `control()`, `release()`, `releaseAll()`; `canvas.grid` `measurePath`, `getOffset`, `getCenterPoint`, `getTopLeftPoint`.
- dnd5e: `CONFIG.DND5E` basics, `env.activity(item, data)` (found by fromUuid at `<item uuid>.Activity.<id>`), `env.card(...)` with dnd5e card flags and `getAssociatedActivity/Item/Actor`, `env.effect(parent, data)`.
- The logger stub's `warn`, `info` and `debug` now also put their second argument in `data` (as the real Logger's `(msg, data)`); `err` keeps it for older tests.

## 1.14.0
- New: **Copy as bug ticket** on every entry in usedtp Logs. It copies the entry as Markdown ready to paste into an issue or a build session: module and version, Foundry, system and Logger versions, user, time, scene, the module's last calls as numbered steps, the error's stack and the rest of the data (cut at 3000 characters).
- Test kit: `game.clipboard.copyPlainText` (Foundry's ClipboardHelper); copied text lands in `env.copied`.

## 1.13.0
- New: session digest. When a GM opens the world after a break of 2 hours or more, one card is whispered to the GMs with the last session's errors, warnings and reports per module, the most common messages, and Mark fixed / Won't fix for each module. A **Session digest** button in usedtp Logs (and `UsedtpLogger.digest()`) posts one for the session so far. New world setting **Session digest card** (default on) turns the automatic card off.

## 1.12.1
- Fixed: the self-test step "Viewer: 60 entries scroll, and both export buttons are there (B29)" failed with "Failed to fetch dynamically imported module .../scripts/selftest/reports-app.mjs". The step imported `./reports-app.mjs` from `scripts/selftest/`, where no such file is; it is `../reports-app.mjs`. The viewer itself was never affected. `npm run check` (syntax step) now fails any relative import in scripts/ that names no file, in every repo that uses it.
- Test kit, to match Foundry v14 as the 1.12.0 live run found it: update hooks see a deleted key as `key: ForcedDeletion` (`foundry.data.operators.ForcedDeletion`, JSON `{"__$OPERATOR$__":"ForcedDeletion"}`), not `"-=key"`; an update that changes nothing fires `preUpdate` (then no update hook, returns undefined). New in the kit: the global `_del`, `foundry.data.operators.ForcedDeletion`, and `mergeObject`'s `applyOperators` option. `"-=key"` input still works.
- Self-test: the kit contract step also checks what `preUpdateItem` receives, for a real and a no-change update, and ignores key order.

## 1.12.0
- Fixed: after a dry run, a module's GM requests kept running the branch copy's handlers until the page was reloaded, because a second registration of the same request replaces the first. A dry run now puts the installed copy's GM requests back when it ends, also when setup fails. New `keepRegistrations(moduleId)` in `scripts/gm-request.mjs`.

## 1.11.0
- Self-test: new step "Kit: create, update with -= and delete fire the hooks the test kit fires". It runs the same probe (`scripts/selftest/crud-probe.mjs`) that `tests/kit-contract.test.mjs` runs on the test kit, so a GM's live run shows where the kit and Foundry differ.
- Test kit v2 for modules (`usedtp-logger/test-kit`, not in the module zip): `installWorld` with actors, items, tokens, scenes, chat messages, uuids, a Roll stub, pre and post hooks, deep `mergeObject` with `-=`, `settle()` and fake timers. v1 (`installFoundry`) still works; its `env.doc` no longer gives two documents the same id.
- CI and tests only: `no-undef` lint with Foundry and dnd5e globals, a reporter that prints file and line of each failure, `npm run check` (what CI runs), and contract tests that keep the kit's logger stub in line with the real logger.

## 1.10.0
- Viewer: reads the last 7 days instead of every log file ever written. A **Load older days** button reads the rest. When more than 300 entries match, it says how many it is not drawing. Export text saves the entries shown.
- **Log info to file** now defaults to off for new worlds. Warnings, errors and reports are always written. A world that set it keeps its setting.
- Fixed and Won't fix marks are saved one file per entry (`usedtp-logs/status/<id>.json`). Two GMs marking at once no longer lose one change. Marks in the old `report-status.json` still count.
- Self-test: `dryRun` only loads repositories under github.com/usedtp, refuses a branch whose module is not installed, and refuses a module.json whose id is not the repo's unless its url names the repo. Running a suite or a dry run needs a GM.
- Viewer tests now click buttons on a small DOM instead of matching source text.

## 1.9.0
- Adapter shipped: `templates/diag.mjs`. Modules copy it as `scripts/diag.mjs` and change only the id and title. Its fallback report now says `"not-saved"` instead of claiming it was queued. CI fails a module whose `diag.mjs` differs from the template once it requires logger 1.9.0 or later.
- `UsedtpLogger.forModule(id, { title })`: the module's logger, registered on first call. The adapter calls it.
- `guard(label, fn, { fallback, notify, rethrow, data })`. `notify: false` skips the error notice on hot hooks, `fallback` is returned on error, `rethrow: true` throws again after logging. A 3rd argument with other keys still counts as `data`.
- Rate limit: the same module, level and message more than 10 times a minute is dropped (returns `"limited"`) and written once after the minute as "msg (repeated N more times)". Reports are never dropped.
- Trace: each module's last 50 calls of every level are kept (`log.trace()`). An error entry carries the last 10, a report the last 30. Modules can drop their own trace rings.
- Self-test: `t.waitFor` is deprecated and now calls `t.until`; the kit uses `until` everywhere.

## 1.8.1
- Self-test: the GM's own chat cards are no longer removed by a run. Before, every card the GM posted while a suite ran (the 8 s after an update included) was deleted at cleanup. Only cards spoken by a sandbox actor count now; a suite card with no sandbox speaker goes to `t.track()`.
- Self-test: the resume sweep deletes a flagged document only if it is in the sandbox (self-test folder, or on or about something there), owned by no player, and, for a card, written by a GM. A player could set the run flag on their own character or card and have it deleted.
- Self-test: the settings a run changes (message mode, manual dice) and the run lock are noted in the browser before the change. A tab closed mid-run gets them back on the next load instead of keeping GM-only rolls, manual dice off and a 10-minute lock.
- New `UsedtpLogger.selfTest.isSandbox(doc)`: true for a scene or actor in the self-test folder and for anything on or about one. Modules use it instead of copying the folder name.

## 1.8.0
- Security: a player's log entries now go to the active GM as a Foundry query instead of a module socket message. Foundry names who sent a query; a socket message names no sender. The GM writes the entry under that user, whatever the entry says, and refuses an entry whose module is not installed or not a plain module id, whose level is unknown, that is over 16 KB, or that comes faster than 120 a minute from one user. A crafted message can no longer make the GM's browser write files outside `usedtp-logs/<module>/`, flood the disk, or pretend to come from the GM.
- Report text from players is escaped in the GM's notice.
- The hello, here and ack socket messages and the GM election are gone; `game.users.activeGM` writes players' entries. The module no longer opens a socket.
- New `UsedtpLogger.gm.register(moduleId, name, { validate, handler })` and `UsedtpLogger.gm.request(moduleId, name, data)` for any usedtp module that needs a GM to act for a player. The handler runs only on a GM, for the real sender, after the size, rate and validate checks. Every answer is `{ ok: true, value }` or `{ ok: false, reason }`.
- A report the GM refuses says so instead of claiming it was sent.

## 1.7.2
- No change in behaviour. The self-test code is split from one 1,133-line file into six files under `scripts/selftest/` (shared state, test kit, runner, result files, dry run, the logger's own suite). `scripts/selftest.mjs` keeps the same exports, so modules and dry-run macros need no change.
- Helpers that were copied between the logger and the self-test (HTML escaping, folder making, JSON upload) now live once in `scripts/util.mjs`.

## 1.7.1
- Self-test: a step or afterFeature that finishes no longer leaves its 30 s timeout timer running. A step that times out no longer has its timer outlive the run.
- Tests: `npm test` takes about 8 s instead of 38 s and prints only failures and one summary line. `npm run test:verbose` prints everything.

## 1.7.0
- Log viewer: opens at once with a "Reading the log files..." line instead of a blank window. The log files are read 16 at a time instead of one by one (5,082 files took 72 s).
- Log viewer: the window scrolls; the filter bar stays at the top.
- Log viewer: new "Export text" button saves the shown entries as a plain text file for pasting.

## 1.6.0
- Single steps can be run again after a fix: `dryRun({ repo, sha, only: ["<feature>"], steps: ["<step name>"] })` runs the setup steps and only those steps. `upTo: true` (or `{ name, upTo: true }` for one entry) runs the feature from its start up to the named step. A name no step has fails the run and is listed under `stepsNotFound`.
- Such a run keeps its own saved part, so it never counts as the whole feature having passed.
- Every step in a result file names the feature it ran in.

## 1.5.0
- A dry run can be resumed: `dryRun({ repo, sha, resume: true })` skips every feature that already passed for that commit (the installed version for `runSuite`) and first removes the scene, combat, actors and cards a lost run left behind. Anything a person made is never touched. The results list the skipped features under `resumed`. The installed run after an update is always full.
- A step can say it did not run: `t.notRun("reason")`. It is counted apart, never as passed, and listed with its reason. Summaries read passed / failed / not run.
- A suite can check that a feature leaves nothing behind: `t.afterFeature = async id => differences`. Anything listed fails the run.
- `dryRun({ ..., layout: true })` asks a suite to run the steps a dry run normally leaves out.

## 1.4.0
- Self-tests can run one feature alone. A suite marks its features with `await t.feature("<id>", async () => { ... })`; `dryRun({ repo, sha, only: ["<id>"] })` runs the setup steps and those features and skips the others. An id the suite does not have fails the run. Result files add `only` and `features`. The installed run after an update is always full.

## 1.3.0
- One shared dry run for every module: `UsedtpLogger.selfTest.dryRun({ repo, sha })` loads the module from that pushed commit, adds its English strings, runs its self-test, saves the result under the short commit, whispers it to the GM and puts the installed suite and strings back. Each module exports `dryRunSetup()` from `scripts/selftest.mjs`. This replaces the per-module dry-run macros.
- Red warnings in a self-test result now name the step, and a "does not exist" warning lists every delete of that document in the run with the copy that made it (installed or branch).

## 1.2.2
- Self-tests start after an update with a browser reload; the world no longer needs a relaunch. Foundry keeps the module version it read when the world launched, so the runner now reads the version from the installed module.json file. Results also record `loadedVersion`, the version the world loaded.

## 1.2.1
- Every self-test run saves its result to `Data/usedtp-logs/selftest/`: one file per run (`<module>-<version>-<time>.json`, or the commit for a dry run) and `<module>-latest.json`. It lists each step, pass or fail, the step count and any red warnings during the run with the copy that raised them (installed or branch). Claude reads these on the server, so no screenshot is needed.
- `runSuite(id, { tag })` marks a dry run with the branch commit.

## 1.2.0
- Shared test kit for self-tests: `t.until`, `t.where`, `t.settle`, `t.wallAt`, `t.effectOn`, `t.dropEffects`, `t.messageIds`, `t.newCard`, `t.useActivity`, `t.press`, `t.cardButton`, `t.pause`. Modules used to keep their own copies of these. Known traps are built in: items are found by name, hidden buttons are never clicked, and `settle` waits for the animation after the position.
- usedtp Logger now has its own self-test (8 steps) that checks the kit on each update.

## 1.1.6
- Fixed a 1.1.5 fault: cards about self-test actors were removed while the test was still running, so steps that need a usage card failed (seen with enchantments in Roll Lessons). Cards are now removed only after the test.

## 1.1.5
- Self-tests release their lock when a run ends. Before, a reload within 10 minutes of a run skipped the automatic self-test without saying so.
- A run skipped because another browser holds the lock is now logged as a warning.
- Chat cards about a self-test actor are removed even when they arrive after the test has finished (seen with a spell list notice from another module).

## 1.1.4
- Self-test `t.combat()` makes the combat tracker show the sandbox combat, and switches back afterwards. Core records token movement only for the combat the tracker shows, so another started combat in the world (for example one not linked to a scene) broke movement tests.

## 1.1.3
- MIT LICENSE added and shipped in the release. No code changes.

## 1.1.2
- Self-tests turn off manual dice entry in the GM's browser while they run (Physical Dice Rolls "Manual Roll Mode", core manual dice), then restore it. Before, a test roll waited for someone to type a die result.

## 1.1.1
- Self-test chat cards use Foundry v14's GM-only message mode ("gm"). "gmroll" broke card creation on v14.

## 1.1.0
- Self-test runner. Modules register live tests; the GM's browser runs each module's tests once per new version, in a hidden sandbox it removes afterwards. Failures are logged under the module; a summary is whispered to the GM. Setting: Run self-tests after updates (on).

## 1.0.1
- Any GM writes its own entries directly. Before, a second GM's entries waited for the active GM and were lost if that GM's browser had the logger off.
- Player entries go to every GM; one GM writes them, chosen among GMs that announced they run usedtp Logger.
- Queued entries are resent as soon as a GM running the logger connects.
- Error notice from guard now says what happened: Logged, Sent to the GM, Saved on this computer, or Not saved. It no longer says "Logged for the GM" when nothing was saved.
- Viewer drops repeated entry ids.
- Added Node tests.

## 1.0.0
- First release: shared file log, socket delivery with offline queue, Error/Unclear reports, GM log viewer with status and export.
