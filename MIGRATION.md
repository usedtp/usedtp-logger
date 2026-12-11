# Moving a usedtp module to usedtp-logger

Read this before changing a module. It is the full spec for the switch.

## What moves, what stays

**Moves to usedtp-logger (diagnostics):**
- console errors and warnings
- try/catch wrappers that log failures
- global error capture
- Error/Unclear reports, their socket delivery, offline queue and acknowledgements
- the GM report viewer
- debug on/off settings

**Stays in the module (data):**
- data the module records on purpose, as part of what it does: roll-lessons' roll log (the dataset) and its files, flight-plan's movement log.
- Keep its own writer and folder. If that writer fails, send the failure to usedtp-logger.

**Old log files** stay where they are. The usedtp-logger viewer reads only `Data/usedtp-logs/`. Nothing is migrated.

## 1. module.json

Add under `relationships`:

```json
"requires": [
  {
    "id": "usedtp-logger",
    "type": "module",
    "manifest": "https://github.com/usedtp/usedtp-logger/releases/latest/download/module.json",
    "compatibility": { "minimum": "1.9.0" }
  }
]
```

- `minimum` is the logger version that added the newest logger API the module calls. With the shipped adapter that is at least 1.9.0. Raise it when the module starts calling something newer:

| Logger API | Added in |
|---|---|
| `dryRunSetup()` exported from `scripts/selftest.mjs` (shared dry run) | 1.3.0 |
| `t.feature()` | 1.4.0 |
| `t.notRun()`, `t.afterFeature` | 1.5.0 |
| dry run `steps` / `upTo` | 1.6.0 |
| `UsedtpLogger.gm.register` / `request` | 1.8.0 |
| `UsedtpLogger.selfTest.isSandbox()` | 1.8.1 |
| `forModule()` (the adapter), `guard()` options, `trace()` | 1.9.0 |

- CI (`ci/check-module.mjs`) fails a module whose minimum is below an API its code calls and says which minimum to set.

- Keep `"socket": true` only if the module still uses its own socket for something other than reports.
- Bump the minor version, e.g. 1.5.1 to 1.6.0.

## 2. Add the adapter: `scripts/diag.mjs`

Copy `templates/diag.mjs` from the usedtp-logger repo as `scripts/diag.mjs` and change only `MODULE_ID` and `TITLE`. Every file imports `log` from it and nothing else talks to the logger. If usedtp-logger is missing, the module still runs and logs to the console; a report then returns `"not-saved"`.

- Do not add to it (no trace ring, no wrapper): the logger keeps recent calls itself (`log().trace()`), and CI fails a `diag.mjs` that differs from the template once the module requires logger 1.9.0 or later.
- Call `log()` at use time, never keep its result from import time.

Call `log()` once in the module's `ready` hook (e.g. `log().info("ready")`) so the module shows up in the Error/Unclear dialog straight away.

## 3. API

| Call | Writes to file | Use for |
|---|---|---|
| `log().debug(msg, data)` | only if "Log debug to file" is on | step-by-step tracing |
| `log().info(msg, data)` | if "Log info to file" is on (default on) | normal actions worth a trail |
| `log().warn(msg, data)` | always | something odd that was handled |
| `log().error(msg, err, data)` | always, at once | anything caught in a catch |
| `log().unclear(key, msg, data)` | always, once per key per session | the module could not decide or explain something |
| `log().report("error" \| "unclear", { comment, context })` | always, at once | a person's report from the module's own UI. Returns `"logged"`, `"sent"`, `"queued"`, `"rejected"` (the GM refused it) or, with no logger, `"not-saved"`. Carries the module's last 30 calls |
| `await log().guard(label, async fn, { fallback, notify, rethrow, data })` | on throw | wraps a handler: logs, shows "X failed" (not with `notify: false`, for hot hooks), returns `fallback` (default undefined), or throws again with `rethrow: true`. A 3rd argument with other keys is the old `data` form |
| `log().trace()` | | the module's last 50 calls of every level, `{ t, level, msg }` |
| `log().openReport(category, context)` | | opens the shared Error/Unclear dialog |

Every entry automatically carries:
- user, GM flag, scene, time
- Foundry, system, module and logger versions

**`data` and `context` rules:**
- Plain objects only.
- Documents are reduced to `{document, uuid, name}`.
- Errors are reduced to `{name, message, stack}`.
- Anything over 8 KB is cut.
- Put `messageId` in `data`/`context` when the entry is about a chat message. The viewer then shows a "Show in chat" button.

- An error entry carries the module's last 10 calls (`trace`), a report the last 30. Debug calls are traced even when not written to file.
- The same module, level and message more than 10 times a minute: the rest are dropped and one entry "msg (repeated N more times)" with `repeated: N` is written after the minute. A dropped call returns `"limited"`. Reports are never dropped.

Uncaught errors whose stack contains `modules/<module-id>/` are logged automatically once the module has called `log()`.

## 4. Replace old patterns

| Old | New |
|---|---|
| `console.error(\`${MOD} \| x\`, err)` | `log().error("x", err)` |
| `console.warn(...)` | `log().warn(...)` |
| `console.log` / debug-gated console output | `log().debug(...)` or `log().info(...)` |
| own `safe(where, fn, fallback)` / `fail(where, err, ctx)` | `log().guard(where, fn, { fallback })` / `log().error(where, err, ctx)` |
| own trace ring or wrapper in diag.mjs | delete it; use `log().trace()` |
| own dedup of repeated warnings on hot paths | delete it; the logger rate-limits |
| own copy of the "usedtp self-test" folder name | `UsedtpLogger.selfTest.isSandbox(doc)` |
| `t.waitFor(fn, { timeout, message })` in a self-test | `t.until(fn, message, { timeout })` |
| own `captureGlobalErrors()` | delete it |
| own debug setting (e.g. `debug`) | delete it, plus every read of it. Console detail is now set in usedtp Logger settings |
| own report socket actions, ack, localStorage queue, `resendQueued`, `userConnected` resend | delete them |
| own report dialog with module-specific fields (e.g. rows to tick) | keep the dialog, replace its send step with `log().report(category, { comment, context })`, and show `ui.notifications.info` for the outcome |
| simple report button with no module-specific fields | `log().openReport(category, context)` |
| own reports viewer app and its settings menu | delete them. Optionally keep a menu button that calls `game.modules.get("usedtp-logger").api.openViewer()` |
| own report-status file and status marking | delete them. The viewer marks Fixed / Won't fix |

## 5. Checklist

1. Add `requires` to module.json. Bump the version. Add a CHANGELOG entry: "Diagnostics and reports now go through usedtp Logger."
2. Add `scripts/diag.mjs`. Replace every old call with it.
3. Delete what is listed in section 4. Delete lang keys that are no longer used.
4. `grep -rn "console\." scripts` should only find lines in `diag.mjs`.
5. Run the module's tests, then `node ci/check-module.mjs` from the usedtp-logger repo on the module (CI runs both on every PR).
6. In Foundry:
   - Turn on the module. It should list usedtp Logger as required.
   - Make the module log an error: GM Settings > usedtp Logger > Open logs should show it under the module's name.
   - As a player with no GM online, send a report. Log a GM in: the report should arrive.
7. Release: bump the version, add its CHANGELOG entry and merge the PR. The release workflow builds the zip, the manifest and the GitHub release. Do not zip or upload by hand.
