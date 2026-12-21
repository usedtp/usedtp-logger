import * as core from "./core.mjs";
import { registerMenus, LogViewer } from "./reports-app.mjs";
import * as selfTest from "./selftest.mjs";
import { registerGMRequest, requestGM } from "./gm-request.mjs";
import * as digest from "./digest.mjs";
import { isPack2014, isPack2024, packs2024 } from "./rules2024.mjs";
import { swap2014 } from "./swap2014.mjs";
import { doors } from "./doors.mjs";

const { MODULE_ID } = core;

/**
 * Public API. Available as game.modules.get("usedtp-logger").api and globalThis.UsedtpLogger.
 *   const log = UsedtpLogger.register("my-module", { title: "My Module" });
 *   log.info("text", data); log.warn(...); log.error("text", err, data); log.unclear(key, "text", data);
 *   log.guard("label", async () => { ... }, { fallback, notify, rethrow, data });   log.openReport("error" | "unclear", context);
 *   log.trace();   // recent calls; reports carry the last 30, errors the last 10
 *   UsedtpLogger.forModule("my-module", { title });   // what templates/diag.mjs calls
 *   UsedtpLogger.selfTest.register("my-module", async t => { ... });   // live tests, see selftest.mjs
 *   UsedtpLogger.gm.register("my-module", "name", { validate, handler }); // GM side, in init
 *   UsedtpLogger.digest();   // GM: whisper the session digest card now (errors, warnings, reports per module)
 *   const r = await UsedtpLogger.gm.request("my-module", "name", data);   // { ok, value } or { ok: false, reason }
 *   UsedtpLogger.swap2014();   // GM: swap 2014 items on player characters for their 2024 version, after a confirm
 */
const api = {
  register: core.register,
  forModule: core.forModule,
  get: core.get,
  openReport: core.openReportDialog,
  openViewer: () => new LogViewer().render(true),
  digest: (options = {}) => digest.postDigest(options),
  flush: core.flush,
  Logger: core.Logger,
  gm: { register: registerGMRequest, request: requestGM },
  /** The 2024 rules are the rule set: which dnd5e compendiums are 2024 content (rules2024.mjs). */
  rules2024: { isPack2014, isPack2024, packs: (documentName = null) => packs2024(game.packs, documentName) },
  swap2014: (options = {}) => swap2014(options),
  /** One tested way to do each Foundry job that gave the same bug in several modules (doors.mjs). */
  doors,
  selfTest: {
    register: selfTest.register,
    run: (options = {}) => selfTest.runPending(options),
    runSuite: selfTest.runSuite,
    runRepeated: selfTest.runRepeated,
    dryRun: selfTest.dryRun,
    suites: selfTest.registeredSuites,
    isSandbox: selfTest.isSandbox,
    recover: selfTest.recover
  }
};
globalThis.UsedtpLogger = api;

Hooks.once("init", () => {
  const mod = game.modules.get(MODULE_ID);
  if (mod) mod.api = api;

  game.settings.register(MODULE_ID, "consoleLevel", {
    name: "USEDTPLOG.settings.consoleLevel.name",
    hint: "USEDTPLOG.settings.consoleLevel.hint",
    scope: "client",
    config: true,
    type: String,
    choices: { debug: "Debug", info: "Info", warn: "Warnings", error: "Errors" },
    default: "warn"
  });
  game.settings.register(MODULE_ID, "persistInfo", {
    name: "USEDTPLOG.settings.persistInfo.name",
    hint: "USEDTPLOG.settings.persistInfo.hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });
  game.settings.register(MODULE_ID, "persistDebug", {
    name: "USEDTPLOG.settings.persistDebug.name",
    hint: "USEDTPLOG.settings.persistDebug.hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });
  game.settings.register(MODULE_ID, "digestAuto", {
    name: "USEDTPLOG.settings.digestAuto.name",
    hint: "USEDTPLOG.settings.digestAuto.hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });
  core.registerEntryRequest();
  registerMenus();
  selfTest.registerSettings();
  core.captureUncaught();
  Hooks.callAll("usedtpLogger.ready", api);
});

/** What the ready hook runs. Tests pass stand-ins for the self-test runner, the digest and the page's listeners. */
export function onReady({ tests = selfTest, digests = digest, listen = (type, fn) => globalThis.addEventListener?.(type, fn) } = {}) {
  setTimeout(() => core.resendQueued(), 3000);
  Hooks.on("userConnected", (user, connected) => core.onUserConnected(user, connected));
  listen("beforeunload", () => { core.flush(); digests.touchSession(); });
  Hooks.on("renderChatMessageHTML", (message, html) => digests.bindCard(message, html));
  setTimeout(() => {
    const log = core.get(MODULE_ID);
    log.guard("session digest", () => digests.startSession({ auto: game.settings.get(MODULE_ID, "digestAuto") !== false }), { notify: false });
  }, 5000);
  try {
    tests.register(MODULE_ID, tests.kitSuite, { title: "usedtp Logger" });
  } catch (err) {
    core.get(MODULE_ID).error("self-test suite not registered", err);
  }
  tests.recover().catch(err => core.get(MODULE_ID).error("self-test recover failed", err));
  tests.scheduleAutoRun();
}
Hooks.once("ready", () => onReady());
