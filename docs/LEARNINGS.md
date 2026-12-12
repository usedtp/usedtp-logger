# Learnings for agents working on usedtp modules

Short facts that save the next session from rediscovering them. One line each: what happens, what to do, date, how checked.

## Node tests
- A `setTimeout` left running keeps `node --test` alive until it fires. A 30 s timer cost 30 s per test run. Clear timers in `finally`; flush the logger in an `after` hook. (2026-12-11, timed: 37 s to 8 s)
- To find what keeps a test process alive: wrap `setTimeout` from a `--import` file, record stacks for long timers, print the ones still live after the tests end. (2026-12-11)
- `npm test` prints only failures through `test-support/only-failures.mjs`. Use `npm run test:verbose` for the full TAP output. (2026-12-11)
- The failures-only reporter prints `FAIL <file>:<line> <name>`: for a failed assert the line of the check (first stack frame of the AssertionError), for a thrown error the test's line plus the error type and its first 3 stack frames outside node:internal. It prints the first 10 failures and counts the rest. A node:test reporter cannot stop the run, only stop printing. (2026-12-11)
- The self-test runs only suites whose installed version is untested (selfTestState). Before 1.15.1 the whisper listed only those, so modules tested at an earlier load (light-cantrip, table-rules, wall_toggle on 2026-12-12) left no line and looked missing. It now lists every module. (2026-12-12, read runner.mjs runPending)

## CI (usedtp-logger/.github/workflows/check.yml)
- `npm run check` (ci/check.mjs) runs syntax, lint, tests and module.json checks and prints only problems. CI calls the same script one step at a time (`--only <step>`), so local and CI cannot drift. Lint tools install once to `<tmp>/usedtp-lint-<versions>` (`USEDTP_LINT_DIR` overrides; CI uses $RUNNER_TEMP/lint). In a module repo: `"check": "node node_modules/usedtp-logger/ci/check.mjs"`. No more hand-built eslint in /tmp. (2026-12-11)
- ESLint 9 dropped the unix formatter; for a one-line-per-problem list write a tiny formatter file and pass `-f ./fmt.cjs`. (2026-12-11)
- Other repos call `usedtp/usedtp-logger/.github/workflows/check.yml@<sha>` with `ci-ref: <sha>`. The called workflow checks out this repo into `.usedtp-ci` for `ci/check-module.mjs` and `ci/eslint.config.mjs`. Zip lines list files explicitly, so `.usedtp-ci` never ships. (2026-12-11)
- Lint is eslint 9 recommended with no-undef ON (since the stage-1 testing work): Foundry v14 and dnd5e globals are listed in `FOUNDRY` in ci/eslint.config.mjs, browser globals for scripts/, Node globals for tests/, test-support/, ci/. A lost import now fails CI. A real Foundry global that lint flags goes into `FOUNDRY`, never an eslint comment in a module. CI installs eslint, @eslint/js and globals (17.15.0). (2026-12-11)
- First no-undef run over all 9 repos (Dec 11, at each main): 2 fail. roll-lessons scripts/render.mjs:198 calls `canSeeChallenge` without importing it (a real ReferenceError when a non-attack roll with a target shows no outcome); light-cantrip tests/dryrun.test.mjs uses `branchRuns` as a bare global. Both fixed in their own stage-2 sessions; nothing breaks until a repo bumps its pin. (2026-12-11, run locally)
- check-module accepts `## 1.2.3` and Keep a Changelog `## [1.2.3] - date` headings (wm5e uses the second). (2026-12-11)
- A version equal to the newest tag passes; the release workflow then skips. Changes that ship nothing (CI, tests, docs) keep the version and make no release. (2026-12-11)

## Releases
- This session type cannot edit GitHub releases (PATCH make_latest returns 403), so "point latest back" must be done by Mick on github.com. Without that, any old version installs in Foundry from its own manifest: `https://github.com/usedtp/<repo>/releases/download/<version>/module.json`; its download field points at that version's zip. (2026-12-11, 1.7.0 zip downloaded and checked)

## Test kit (import "usedtp-logger/test-kit", entry test-support/kit.mjs)
- Kit v2 is `installWorld()` (test-support/world.mjs): Foundry-like documents with hooks, permissions, uuids, Roll, canvas tokens, UsedtpLogger.forModule and the real GM helper, `settle()`, `fakeTimers(t)`. `installFoundry()` (v1) still works unchanged except the id fix. All 8 module suites passed on the v2 branch with their current tests (Dec 11). (2026-12-11)
- v1 bug: `env.doc({ id: undefined })` gave every doc the id `undefined` because the data copy was spread after the id. Fixed by spreading first. Source: light-cantrip LEARNINGS. (2026-12-11, failed until fixed)
- Kit Roll: d6 average rounded up is 4, not `ceil(6/2)` = 3. The kit's own test caught it. (2026-12-11, failed until fixed)
- `foundry.utils.mergeObject` must accept a class instance as `original` (documents merge into themselves); `other` must be plain. (2026-12-11)
- installWorld's `Hooks.callAll` catches a handler's error like Foundry and keeps going; `env.settle()` rethrows the first one. A test that expects a handler to fail must `await assert.rejects(env.settle())`. (2026-12-11)
- In installWorld the logger stub's guard logs "<label> failed" and notifies, as the real Logger; v1 keeps the bare label and no notice so old tests stay green. (2026-12-11)
- In Foundry, `ui.notifications.info/warn/error` call `this.notify`. The self-test wraps `notify` to catch red warnings, so a mock whose warn does not call notify hides them. The kit routes them through notify. (2026-12-11, two selftest tests failed until fixed)
- The kit's `i18n.format` returns the key only, like the old mocks, so tests compare plain keys. (2026-12-11)

## Code layout (1.7.2)
- Self-test code: `scripts/selftest/` env, kit, runner, results, dry-run, kit-suite. Read only the part an item needs. `scripts/selftest.mjs` is the entry and the only self-test file that imports core.mjs; a test fails if a part imports core. Reason: a logger dry run rewrites only the entry's imports (core to the installed copy, the rest to jsDelivr), so a part importing core would load the branch core and split the log. (2026-12-11)
- Shared mutable runner state is `runState` in env.mjs. A local `const state` in runPending shadowed an imported `state` and broke 15 tests; do not name imports after common locals. (2026-12-11)
- After moving code between files, run eslint with no-undef on and Foundry globals declared to list every missing import. (2026-12-11)
- Self-test Node tests are split by area into tests/selftest-*.test.mjs with setup in tests/helpers/selftest-env.mjs. Each file runs in its own process, in parallel: npm test 8 s to 5 s. (2026-12-11)

## Self-test safety (1.8.1)
- A run's cards are only those spoken by a sandbox actor (`isSandboxCard` in env.mjs). Never key cleanup on `author === game.user`: the GM is the author of real game chat too. (2026-12-11)
- A run flag is not proof a run made a document: players can set flags on what they own. Sweep needs flag + `isSandbox` + no player owner + GM author for cards. (2026-12-11)
- Settings a run changes go through `remember`/`forget` in scripts/selftest/recover.mjs (localStorage), so a closed tab is undone on the next load. `tests/helpers/selftest-env.mjs` turns localStorage off; a test that needs it puts a Map-backed one back (see tests/selftest-world-safe.test.mjs). (2026-12-11)

## Logger API (1.9.0)
- The shipped adapter is `templates/diag.mjs`. `ci/check-module.mjs` compares an adopter's `scripts/diag.mjs` to it (only `const MODULE_ID`/`const TITLE` lines may differ), but only when module.json requires logger >= 1.9.0. Moving a module to the template means bumping that minimum in the same PR. (2026-12-11)
- A warn or info entry on the GM is batched for 30 s; a test that counts written entries must `await core.flush()` first. Errors and reports write at once. (2026-12-11)
- Logger rate state is per Logger and the registry lives for the whole test file: use a new module id per test. (2026-12-11)

## Logger minimum (1.9.1)
- `LOGGER_API` in ci/check-module.mjs maps each logger API to the version that added it; CI fails a module whose usedtp-logger minimum is lower. When the logger adds an API, add its line there and in the MIGRATION.md table in the same PR. (2026-12-11)
- Run against the local clones on Dec 11: only table-rules fails (requires 1.1.2, exports dryRunSetup from 1.3.0). (2026-12-11)

## Viewer and dry run (1.10.0)
- The viewer reads with `readRecent({ days })` (core.mjs), which skips day folders older than the cutoff by folder name, without listing their files. Folders under usedtp-logs that hold no YYYY-MM-DD folders (selftest, status) are not log modules. (2026-12-11)
- Report status is one file per entry in usedtp-logs/status; a record with `s: null` is a reopen. Never rewrite a shared file that two GMs can change at once. Entry ids are checked against `^[\w-]{1,64}$` before they become file names. (2026-12-11)
- tests/viewer.test.mjs renders the app on a small fake DOM and clicks buttons. Test behaviour, not source text: a test that matched `button(loc("export"), ...)` broke on any reformat. (2026-12-11)
- A changed default (persistInfo) only reaches new worlds; Foundry keeps a stored value. Say so in the changelog. (2026-12-11)

## Foundry v14: who sent a message (checked 2026-12-11 in @league-of-foundry-developers/foundry-vtt-types 14.370)
- `game.socket` is a plain socket.io client (client/game.d.mts:58). A module socket listener gets only what the sender emitted; nothing names the sender. A `from` or `userId` in the payload is whatever the sender typed. Never let a GM act on a socket message.
- `CONFIG.queries` handlers are called as `(queryData, { user, timeout })`, `user` being the User who sent it (client/config.d.mts:1835-1850). Send one with `user.query(name, data, { timeout })` (client/documents/user.d.mts:1233). Names must be prefixed with the module id (config.d.mts:558). Use `UsedtpLogger.gm.register/request` (scripts/gm-request.mjs), which adds GM-only, size, rate and validate checks.
- Inferred, not seen in source: the server, not the sending client, fills in `user`. The server code is not in the types package. Confirm in a live world before relying on it for anything beyond the logger.
- The test kit now matches both: `env.deliver(channel, data)` passes no sender; a query handler runs with `game.user` set to the receiving user. A test that passed a sender id to a socket listener was testing something Foundry never does. (2026-12-11)
- Kit contract (testing fix 2): tests/kit-contract.test.mjs fails when the stub logger's methods differ from Logger.prototype, when real report() outcomes differ from REPORT_OUTCOMES, or when the kit's API has a call the real API lacks. scripts/selftest/crud-probe.mjs runs create, update with "-=", no-change update and delete; the node test runs it on installWorld, the live self-test on Foundry, both against CRUD_EXPECTED. (2026-12-11)
- Confirmed by the live run on 1.12.0 (2026-12-12): Foundry v14 fires preUpdateItem on an update that changes nothing (no updateItem, update() returns undefined), and updateItem changes carry a deleted key as `a: ForcedDeletion` (JSON `{"__$OPERATOR$__":"ForcedDeletion"}`), placed after the other keys, not `"-=a": null`. Types (foundry-vtt-types 14.370, common/data/operators.d.mts, utils/helpers.d.mts, client/client.d.mts): `foundry.data.operators.ForcedDeletion`, global `_del`, `_replace` for ForcedReplacement; "-=" and "==" keys are deprecated; mergeObject's `performDeletions` is renamed `applyOperators` (since v14, until v16). The kit now does all of this except ForcedReplacement. A hook handler that looked for a `"-=key"` in changes never matched on real v14; look for `foundry.utils.getProperty(changes, path) instanceof foundry.data.operators.ForcedDeletion` instead. The 8 module suites pass on the changed kit (checked 2026-12-12 at each repo's main).
- Not yet confirmed live: whether preUpdate on a real update gets the diffed changes (the kit gives diffed) and what preUpdate gets on a no-change update (the kit gives what was asked). crud-probe.mjs now records both (preUpdateChanged, noChangePreUpdate); the next live run says.
- Bug (source: live self-test step B29 on 1.12.0, 2026-12-12): scripts/selftest/kit-suite.mjs did `import("./reports-app.mjs")`, which resolves to scripts/selftest/reports-app.mjs, a file that does not exist; the real one is scripts/reports-app.mjs and is in the zip. Node tests never ran that import (only Foundry does), and node --check does not resolve imports. Fixed in 1.12.1 with `../reports-app.mjs`; ci/check.mjs `missingImports` (syntax step) now fails a relative import or import() in scripts/ that names no file. It reads string literals only; a template-literal import is not checked.
- main.mjs can be imported in node once foundry.applications.api.ApplicationV2 exists (reports-app.mjs reads it at import time).
- Bug (source: memory note from the backlog build, confirmed by tests/two-copies.test.mjs): one handler per GM request name, so the last copy to register wins. A dry run loads a branch copy beside the installed one; its gm.register replaced the installed handler for good (until reload), so players' requests ran unreviewed branch code after the run. Fixed in 1.12.0: dryRun saves the module's registrations before loading the branch and puts them back in finally. light-cantrip's own workaround (net.mjs dispatches to the acting copy) still works and is no longer needed.
- Coverage floor (testing fix 7): ci/coverage.mjs, opt-in per repo by committing coverage-baseline.json. Turn it on: `node node_modules/usedtp-logger/ci/coverage.mjs --write` in the module repo, commit the file. Then the coverage step of `npm run check` and CI fails when a scripts/ file drops below its whole-percent figure, a new scripts/ file is loaded by no test, or a listed file is gone. null in the baseline = no test loads it yet (allowed to stay, should get a test). Measured with NODE_V8_COVERAGE during the normal tests run (no second run; CI passes $RUNNER_TEMP/coverage between steps). Line = its first non-blank character ran; comments and lone brackets do not count. flight-plan at main: 120 files, only main.mjs never loaded, selftest-*.mjs files 2 to 25% (live-only code). (2026-12-11)
- Bug (source: tests/coverage.test.mjs while building fix 7): a `node --test` run started from inside another `node --test` process inherits NODE_TEST_CONTEXT, reports to the outer runner, and exits 0 even when its tests fail. ci/check.mjs and ci/coverage.mjs now drop NODE_TEST_CONTEXT before running a repo's tests. Only tests that call check() on a repo using node --test were affected; `npm run check` and CI were not.

## Session digest (1.13.0)
- A page that is closing cannot finish an async write (a ChatMessage create goes over the socket after the page is gone), but a localStorage write in `beforeunload` is synchronous and lands. So the digest of a finished session is posted on the next GM load after a 2 h gap, and the session window ({ start, seen }) lives in the GM browser's localStorage with a 60 s heartbeat. (2026-12-12, inferred from how browsers unload; not checked live)
- Wire chat card buttons in v14 with `renderChatMessageHTML(message, html)`, html an HTMLElement (foundry-vtt-types 14.370 client/hooks.d.mts:1415). (2026-12-12, read in the types)
- tests/helpers/data-folder.mjs is an in-memory Data folder on the kit: what the logger uploads can be browsed and fetched back, so a test can write entries with the real Logger and read them with readRecent/readStatus. Use it instead of hand-stubbing browse and fetch per test. (2026-12-12)

## Copy as bug ticket (1.14.0)
- Copy text with `game.clipboard.copyPlainText(text)` (v14 `game.clipboard` is foundry.helpers.interaction.ClipboardHelper; foundry-vtt-types 14.370 client/game.d.mts:248). The viewer falls back to `navigator.clipboard.writeText`. The kit now has `game.clipboard` and records copies in `env.copied`. (2026-12-12, read in the types)
- One release per feature with one fixed branch name: merge PR 1, then `git merge --ff-only origin/main` on the same branch and build feature 2 on top. Keep feature 2's files aside until then. (2026-12-12)

## Kit gaps filled (1.15.0)
- A kit getter must be configurable and come with a setter, because module helpers still set their own version: table-check and flight-plan assign `actor.statuses = new Set(...)` (a getter alone throws in strict mode), table-rules redefines `isSelf` without `configurable`. All 8 module suites pass with the new kit copied over their pinned one. (2026-12-12, ran each repo's npm test)
- Kit `game.settings.set` calls `onChange` only while it is still `game.settings.set`; a helper that wraps set (wm5e) calls onChange itself, so it does not fire twice. (2026-12-12, tests/kit-more.test.mjs)
- Signatures checked in foundry-vtt-types 14.370: `combatStart(combat, updateData)` (client/hooks.d.mts:1288), `ChatMessage.getSpeakerActor` (chat-message.d.mts:1238), `Roll.safeEval` and `replaceFormulaData` (roll.d.mts:315, 369), `getRoute(path, { prefix })` (common/utils/helpers.d.mts:360). Wall defaults (20 and 0), dnd5e card flags and grid measuring follow the module helpers, not a live run. (2026-12-12)

