// usedtp Logger adapter (template from usedtp-logger/templates/diag.mjs). Copy it as scripts/diag.mjs and change only
// MODULE_ID and TITLE: CI checks the rest is the same. Every file imports log from here; nothing else talks to the logger.
const MODULE_ID = "<module-id>";
const TITLE = "<Module Title>";

const say = (fn, msg, data) => console[fn](`${MODULE_ID} | ${msg}`, data ?? "");

/** Used only when usedtp Logger is not loaded: the console, and a report that says it was not saved. */
const fallback = {
  debug: (msg, data) => say("debug", msg, data),
  info: (msg, data) => say("log", msg, data),
  warn: (msg, data) => say("warn", msg, data),
  error: (msg, err, data) => console.error(`${MODULE_ID} | ${msg}`, err, data ?? ""),
  unclear: (key, msg, data) => say("warn", `unclear: ${msg}`, data),
  report: () => Promise.resolve("not-saved"),
  async guard(label, fn, options) {
    try { return await fn(); } catch (err) {
      console.error(`${MODULE_ID} | ${label} failed`, err);
      if (options?.rethrow === true) throw err;
      return options?.fallback;
    }
  },
  openReport: () => globalThis.ui?.notifications?.warn("Install usedtp Logger to send reports."),
  trace: () => []
};

/** The module's logger. Call it at use time (log().warn(...)); never keep the result from import time. */
export const log = () => globalThis.UsedtpLogger?.forModule?.(MODULE_ID, { title: TITLE }) ?? fallback;
