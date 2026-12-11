import { esc, FP, dirMaker, uploadJson } from "./util.mjs";
import { configure as configureGMRequests, registerGMRequest, requestGM, MODULE_ID_PATTERN } from "./gm-request.mjs";
/*
 * usedtp Logger core.
 *
 * Every usedtp module registers here and gets one logger. Entries go to:
 *  - the browser console (detail level is a client setting), and
 *  - the shared file log in Data/usedtp-logs/<module>/YYYY-MM-DD/HHMMSS-nnn-id.json.
 *
 * Who writes:
 *  - A GM's browser writes its own entries directly.
 *  - A player's browser sends its entries to game.users.activeGM as a GM request (gm-request.mjs, a
 *    CONFIG.queries handler). Foundry names the sender, so the GM writes the entry under that user, not the
 *    one in the payload. The GM checks module id, level, size and rate before it writes anything.
 *  - With no active GM, or when the GM could not take it, a player's entries wait in local storage and are
 *    sent when a GM connects. An entry the GM refuses is dropped and shown in the console.
 *  - The viewer drops repeated entry ids, so a rare double write never shows twice.
 *
 * Browsers cannot delete files through Foundry, so old logs are removed by hand from the Data folder.
 */

export const MODULE_ID = "usedtp-logger";
export const LOG_DIR = "usedtp-logs";
export const STATUS_FILE = "report-status.json";
/** One status file per entry id (UL-15): two GMs marking at once never overwrite each other. */
export const STATUS_DIR = `${LOG_DIR}/status`;
/** The viewer reads this many days back unless asked for older ones (UL-4). */
export const RECENT_DAYS = 7;

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, report: 50 };
const FLUSH_MS = 30000;
const ENTRY_REQUEST = "entry";
const ENTRY_MAX_BYTES = 16384;
const ENTRY_LIMIT = { limit: 120, perMs: 60000 };
const RETRY = new Set(["no-gm", "timeout", "unreachable", "not-gm", "rate", "error"]);
const QUEUE_KEY = `${MODULE_ID}.pending`;
const DATA_MAX = 8000;
/** Same module, level and message more than this many times in RATE_MS: the rest collapse into one entry with a count. */
export const RATE = { limit: 10, perMs: 60000 };
/** Recent calls kept per module (all levels, also ones not written to file); reports carry 30, errors 10. */
export const TRACE = { keep: 50, report: 30, error: 10, msgMax: 160 };
const GUARD_OPTIONS = new Set(["data", "fallback", "notify", "rethrow"]);
/** guard's 3rd argument is options when every key is an option name; anything else is the old `data` form. */
const isGuardOptions = o => !!o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length > 0 && Object.keys(o).every(k => GUARD_OPTIONS.has(k));

const registry = new Map();
let queue = [];
let timer = null;
let seq = 0;
const ensureDir = dirMaker();
let resending = false;
let retryTimer = null;

/** Any GM writes its own entries. */
export const isWriter = () => !!game.user?.isGM;

/** Test hook: forget queued entries and timers. */
export function _reset() { queue = []; clearTimeout(timer); timer = null; clearTimeout(retryTimer); retryTimer = null; resending = false; }

function setting(key, fallback) {
  try { return game.settings.get(MODULE_ID, key); } catch (err) { return fallback; }
}

/** Plain, size-capped copy of any value so it can be stored as JSON. */
export function safeData(value) {
  if (value === undefined) return undefined;
  const seen = new WeakSet();
  let text;
  try {
    text = JSON.stringify(value, (k, v) => {
      if (v instanceof Error) return { name: v.name, message: v.message, stack: v.stack };
      if (typeof v === "object" && v !== null) {
        if (seen.has(v)) return "[circular]";
        seen.add(v);
        if (typeof v.uuid === "string" && typeof v.documentName === "string") return { document: v.documentName, uuid: v.uuid, name: v.name };
      }
      if (typeof v === "function") return undefined;
      return v;
    });
  } catch (err) {
    return String(value);
  }
  if (text === undefined) return undefined;
  if (text.length > DATA_MAX) return { truncated: true, text: text.slice(0, DATA_MAX) };
  return JSON.parse(text);
}

export function versions(moduleId) {
  return {
    foundry: game.version,
    system: `${game.system?.id ?? "?"} ${game.system?.version ?? "?"}`,
    module: moduleId ? game.modules?.get(moduleId)?.version : undefined,
    logger: game.modules?.get(MODULE_ID)?.version
  };
}

/* ---------- Local queue (no GM online) ---------- */

const storage = {
  load() {
    try { return JSON.parse(globalThis.localStorage?.getItem(QUEUE_KEY) ?? "[]") ?? []; } catch (err) { return []; }
  },
  save(list) {
    try {
      if (list.length) globalThis.localStorage?.setItem(QUEUE_KEY, JSON.stringify(list.slice(-500)));
      else globalThis.localStorage?.removeItem(QUEUE_KEY);
    } catch (err) { /* storage blocked */ }
  }
};

/* ---------- File writing (active GM only) ---------- */

export function batchPath(moduleId, date = new Date(), n = 0, id = "") {
  const iso = date.toISOString();
  const day = iso.slice(0, 10);
  const time = iso.slice(11, 19).replace(/:/g, "");
  const safe = typeof moduleId === "string" && MODULE_ID_PATTERN.test(moduleId) ? moduleId : "invalid-module";
  return { dir: `${LOG_DIR}/${safe}/${day}`, name: `${time}-${String(n).padStart(3, "0")}${id ? `-${id}` : ""}.json` };
}

const upload = (dir, name, data) => uploadJson(ensureDir, dir, name, data);

function enqueue(entries, now = false) {
  queue.push(...entries);
  if (now) return flush();
  timer ??= setTimeout(flush, FLUSH_MS);
  return Promise.resolve(0);
}

export async function flush() {
  clearTimeout(timer);
  timer = null;
  if (!queue.length || !isWriter()) return 0;
  const pending = queue;
  queue = [];
  const byModule = new Map();
  for (const e of pending) {
    const id = e.module ?? "unknown";
    if (!byModule.has(id)) byModule.set(id, []);
    byModule.get(id).push(e);
  }
  let written = 0;
  for (const [id, list] of byModule) {
    const { dir, name } = batchPath(id, new Date(), seq++, foundry.utils.randomID?.(4) ?? "");
    try {
      await upload(dir, name, list);
      written += list.length;
    } catch (err) {
      console.error(`${MODULE_ID} | log write failed`, err);
      queue = list.concat(queue);
      timer ??= setTimeout(flush, FLUSH_MS);
    }
  }
  return written;
}

/* ---------- Sending entries to the GM ---------- */

async function receive(entry) {
  await enqueue([entry], entry.level === "report" || entry.level === "error");
  if (entry.level === "report" && game.user?.isGM && entry.userId !== game.user.id) {
    ui.notifications?.info(game.i18n.format("USEDTPLOG.received", {
      user: esc(entry.user ?? "?"), module: esc(entry.moduleTitle ?? entry.module), category: esc(entry.category ?? "")
    }));
  }
}

/** True only for an entry a GM may write: known level, installed module, string id and message. */
export function validEntry(e) {
  if (!e || typeof e !== "object" || Array.isArray(e)) return false;
  if (typeof e.id !== "string" || !e.id || e.id.length > 64) return false;
  if (typeof e.msg !== "string" || !(e.level in LEVELS)) return false;
  if (typeof e.module !== "string" || !MODULE_ID_PATTERN.test(e.module)) return false;
  return e.module === MODULE_ID || !!game.modules?.get(e.module);
}

/** Registers the GM side of entry delivery. Call once in init. */
export function registerEntryRequest() {
  configureGMRequests({ logError: (moduleId, label, err, data) => register(moduleId).error(label, err, data) });
  return registerGMRequest(MODULE_ID, ENTRY_REQUEST, {
    validate: validEntry,
    handler: async (entry, sender) => {
      await receive({ ...entry, user: sender.name, userId: sender.id, gm: !!sender.isGM });
      return true;
    },
    maxBytes: ENTRY_MAX_BYTES,
    ...ENTRY_LIMIT
  });
}

function enqueueLocal(entry) {
  const list = storage.load();
  if (!list.some(e => e.id === entry.id)) list.push(entry);
  storage.save(list);
}

function retrySoon() {
  retryTimer ??= setTimeout(() => { retryTimer = null; resendQueued(); }, ENTRY_LIMIT.perMs);
}

/** Sends one entry to the active GM. @returns {Promise<"sent"|"queued"|"rejected">} */
async function send(entry) {
  const r = await requestGM(MODULE_ID, ENTRY_REQUEST, entry);
  if (r.ok) return "sent";
  if (RETRY.has(r.reason)) {
    if (r.reason === "rate") retrySoon();
    return "queued";
  }
  console.error(`${MODULE_ID} | the GM refused a log entry (${r.reason})`, entry);
  return "rejected";
}

/** @returns {Promise<"logged"|"sent"|"queued"|"rejected">} */
export async function deliver(entry) {
  if (isWriter()) { await receive(entry); return "logged"; }
  if (!game.ready || !game.users?.activeGM) { enqueueLocal(entry); return "queued"; }
  const outcome = await send(entry);
  if (outcome === "queued") enqueueLocal(entry);
  return outcome;
}

/** A GM came online: send what this browser queued. */
export function onUserConnected(user, connected) {
  if (connected && user?.isGM && !isWriter()) setTimeout(() => resendQueued(), 1000);
}

export async function resendQueued() {
  if (resending) return 0;
  const list = storage.load();
  if (!list.length || (!isWriter() && !game.users?.activeGM)) return 0;
  resending = true;
  const left = [];
  try {
    for (const e of list) {
      if (isWriter()) await receive(e);
      else if ((await send(e)) === "queued") left.push(e);
    }
  } finally {
    storage.save(left);
    resending = false;
  }
  return list.length - left.length;
}

/* ---------- Logger ---------- */

export class Logger {
  constructor(moduleId, { title } = {}) {
    this.moduleId = moduleId;
    this.title = title ?? game.modules?.get(moduleId)?.title ?? moduleId;
    this.seen = new Set();
    this.recent = [];
    this.rates = new Map();
  }

  /** Recent calls, oldest first: { t, level, msg }. Reports carry the last 30, errors the last 10. */
  trace() { return this.recent.map(r => ({ ...r })); }

  #remember(level, msg) {
    this.recent.push({ t: new Date().toISOString(), level, msg: String(msg ?? "").slice(0, TRACE.msgMax) });
    if (this.recent.length > TRACE.keep) this.recent.shift();
  }

  /** False when this message is over its rate. Writes the count of a finished minute first. */
  #allow(level, msg) {
    const now = Date.now();
    for (const [key, r] of this.rates) {
      if (now - r.start < RATE.perMs) continue;
      this.rates.delete(key);
      if (r.dropped) this.#write(r.level, `${r.msg} (repeated ${r.dropped} more times)`, undefined, { repeated: r.dropped });
    }
    const key = `${level}|${msg}`;
    const r = this.rates.get(key) ?? { start: now, n: 0, dropped: 0, level, msg: String(msg ?? "") };
    this.rates.set(key, r);
    if (++r.n <= RATE.limit) return true;
    r.dropped++;
    return false;
  }

  #entry(level, msg, data, extra = {}) {
    return {
      id: foundry.utils.randomID(),
      t: new Date().toISOString(),
      module: this.moduleId,
      moduleTitle: this.title,
      level,
      msg: String(msg ?? ""),
      data: safeData(data),
      user: game.user?.name,
      userId: game.user?.id,
      gm: !!game.user?.isGM,
      scene: game.canvas?.scene?.id ?? game.scenes?.viewed?.id,
      versions: versions(this.moduleId),
      ...extra
    };
  }

  #console(level, msg, data) {
    const min = LEVELS[setting("consoleLevel", "warn")] ?? LEVELS.warn;
    if ((LEVELS[level] ?? 0) < min && level !== "report") return;
    const fn = level === "error" ? console.error : level === "warn" ? console.warn : level === "debug" ? console.debug : console.log;
    if (data === undefined) fn(`${this.moduleId} | ${msg}`);
    else fn(`${this.moduleId} | ${msg}`, data);
  }

  #persist(level) {
    if (level === "error" || level === "warn" || level === "report") return true;
    if (level === "info") return !!setting("persistInfo", false);
    return !!setting("persistDebug", false);
  }

  #log(level, msg, data, extra) {
    if (!this.#allow(level, msg)) return Promise.resolve("limited");
    this.#remember(level, msg);
    return this.#write(level, msg, data, extra);
  }

  #write(level, msg, data, extra = {}) {
    this.#console(level, msg, data);
    if (!this.#persist(level)) return Promise.resolve(null);
    const more = level === "error" ? { trace: this.recent.slice(-TRACE.error), ...extra } : extra;
    const entry = this.#entry(level, msg, data, more);
    return deliver(entry).catch(err => console.error(`${MODULE_ID} | deliver failed`, err));
  }

  debug(msg, data) { return this.#log("debug", msg, data); }
  info(msg, data) { return this.#log("info", msg, data); }
  warn(msg, data) { return this.#log("warn", msg, data); }

  error(msg, err, data) {
    const payload = err instanceof Error ? { error: err, ...(data ?? {}) } : (data ?? err);
    return this.#log("error", msg, payload);
  }

  /** Something the module could not decide or explain. Logged once per key per session. */
  unclear(key, msg, data) {
    if (this.seen.has(key)) return Promise.resolve(null);
    this.seen.add(key);
    return this.#log("warn", msg, data, { category: "unclear-auto", key });
  }

  /** A report from a person: category "error" or "unclear". */
  report(category, { comment = "", context } = {}) {
    const entry = this.#entry("report", category === "unclear" ? "Unclear report" : "Error report", context, {
      category: category === "unclear" ? "unclear" : "error",
      comment: String(comment ?? "").trim().slice(0, 1000),
      trace: this.recent.slice(-TRACE.report)
    });
    this.#console("report", entry.msg, entry);
    return deliver(entry);
  }

  /**
   * Runs fn and logs anything it throws. Returns fn's result, or `fallback` on error.
   * Options: { data, fallback, notify = true, rethrow = false }. notify: false skips the error notice (hot hooks).
   * rethrow: true throws the error again after logging. A 3rd argument with other keys is the old `data` form.
   */
  async guard(label, fn, options) {
    const o = isGuardOptions(options) ? options : { data: options };
    try { return await fn(); } catch (err) {
      const logged = this.error(`${label} failed`, err, o.data);
      // Notice waits for the delivery outcome; the caller does not.
      if (o.notify !== false) {
        logged.then(outcome => {
          if (outcome === "limited") return;
          const key = ["logged", "sent", "queued"].includes(outcome) ? `failed_${outcome}` : "failed_console";
          ui.notifications?.error(game.i18n.format(`USEDTPLOG.${key}`, { module: this.title, label }));
        });
      }
      if (o.rethrow) throw err;
      return o.fallback;
    }
  }

  /** Opens the Error/Unclear dialog for this module. */
  openReport(category = "error", context) {
    return openReportDialog({ moduleId: this.moduleId, category, context });
  }
}

export function register(moduleId, options = {}) {
  if (!registry.has(moduleId)) registry.set(moduleId, new Logger(moduleId, options));
  return registry.get(moduleId);
}

/** The logger for a module, registered on first call. What the shipped adapter (templates/diag.mjs) calls. */
export function forModule(moduleId, { title } = {}) {
  const log = register(moduleId, { title });
  if (title && log.title !== title) log.title = title;
  return log;
}

export function get(moduleId) {
  return registry.get(moduleId) ?? register(moduleId);
}

export const registered = () => [...registry.values()];

/* ---------- Uncaught errors from registered modules ---------- */

export function moduleFromStack(stack) {
  const m = /modules\/([^/]+)\//.exec(String(stack ?? ""));
  return m ? m[1] : null;
}

export function captureUncaught() {
  const handle = (err, origin) => {
    const id = moduleFromStack(err?.stack);
    if (!id || !registry.has(id)) return;
    registry.get(id).error(`uncaught (${origin})`, err instanceof Error ? err : new Error(String(err)));
  };
  globalThis.addEventListener?.("error", ev => handle(ev.error, "error"));
  globalThis.addEventListener?.("unhandledrejection", ev => handle(ev.reason, "promise"));
}

/* ---------- Report dialog ---------- */

const loc = key => game.i18n.localize(`USEDTPLOG.${key}`);

export async function openReportDialog({ moduleId, category = "error", context } = {}) {
  const { DialogV2 } = foundry.applications.api;
  const mods = registered();
  if (!mods.length) return ui.notifications?.warn(loc("noModules"));
  const options = mods.map(l => `<option value="${esc(l.moduleId)}" ${l.moduleId === moduleId ? "selected" : ""}>${esc(l.title)}</option>`).join("");
  const content = `
    <label>${esc(loc("module"))} <select name="module">${options}</select></label>
    <label>${esc(loc("category"))}
      <select name="category">
        <option value="error" ${category === "error" ? "selected" : ""}>${esc(loc("error"))}</option>
        <option value="unclear" ${category === "unclear" ? "selected" : ""}>${esc(loc("unclear"))}</option>
      </select>
    </label>
    <label>${esc(loc("comment"))}</label>
    <textarea name="comment" rows="5" maxlength="1000" placeholder="${esc(loc("placeholder"))}"></textarea>
    <p class="hint">${esc(loc("disclaimer"))}</p>`;
  const result = await DialogV2.prompt({
    window: { title: loc("reportTitle"), icon: "fa-solid fa-flag" },
    classes: ["usedtp-logger-report"],
    content,
    ok: {
      label: loc("send"),
      callback: (event, button) => {
        const f = button.form.elements;
        return { module: f.module.value, category: f.category.value, comment: f.comment.value };
      }
    },
    rejectClose: false
  });
  if (!result) return null;
  const outcome = await get(result.module).report(result.category, { comment: result.comment, context });
  ui.notifications?.info(loc(`outcome_${outcome}`));
  return outcome;
}

/* ---------- Reading logs (GM only) ---------- */

async function browse(path) {
  try { return await FP().browse("data", path); } catch (err) { return { files: [], dirs: [] }; }
}

async function readJSON(path) {
  try {
    const res = await fetch(`${foundry.utils.getRoute(path)}?t=${Date.now()}`, { cache: "no-store" });
    return res.ok ? await res.json() : null;
  } catch (err) { return null; }
}

export const READ_CONCURRENCY = 16;

/** Run fn over items, at most `limit` at a time. Results keep the order of items. */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const DAY = /(\d{4}-\d{2}-\d{2})\/?$/;

/**
 * Every log file in a day folder (usedtp-logs/<module>/<YYYY-MM-DD>/). With `since` (YYYY-MM-DD), day folders
 * before it are not listed; `older` says whether any were skipped.
 */
async function scanLogFiles({ since = null } = {}) {
  const root = await browse(LOG_DIR);
  let older = false;
  const perModule = await mapLimit(root.dirs ?? [], READ_CONCURRENCY, async modDir => {
    const mod = await browse(modDir);
    const days = (mod.dirs ?? []).filter(d => {
      const day = DAY.exec(d)?.[1];
      if (since && day && day < since) { older = true; return false; }
      return true;
    });
    const perDay = await mapLimit(days, READ_CONCURRENCY, dayDir => browse(dayDir));
    return perDay.flatMap(day => (day.files ?? []).filter(f => f.endsWith(".json")));
  });
  return { files: perModule.flat().sort(), older };
}

export async function listLogFiles() {
  return (await scanLogFiles()).files;
}

export async function readAll() {
  return readFiles(await listLogFiles());
}

/** Entries from the last `days` days (null: every day), and whether older day folders exist. */
export async function readRecent({ days = RECENT_DAYS } = {}) {
  const since = days ? new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10) : null;
  const { files, older } = await scanLogFiles({ since });
  return { entries: await readFiles(files), older };
}

async function readFiles(paths) {
  const lists = await mapLimit(paths, READ_CONCURRENCY, path => readJSON(path));
  const out = [];
  const ids = new Set();
  lists.forEach((list, i) => {
    if (!Array.isArray(list)) return;
    for (const e of list) {
      if (e?.id && ids.has(e.id)) continue;
      if (e?.id) ids.add(e.id);
      out.push({ ...e, _file: paths[i] });
    }
  });
  return out;
}

/** Plain text for pasting: one block per entry, blank line between. */
export function entriesToText(entries, status = {}) {
  return entries.map(e => {
    const tag = e.level === "report" ? `REPORT: ${e.category}` : e.category === "unclear-auto" ? "UNCLEAR (AUTO)" : String(e.level).toUpperCase();
    const st = status[e.id];
    const lines = [`${tag}  ${e.t}  ${e.moduleTitle ?? e.module}  ${e.user ?? "?"}${st ? `  [${st.s === "fixed" ? `fixed${st.v ? ` ${st.v}` : ""}` : "won't fix"}]` : ""}`, String(e.msg ?? "")];
    if (e.comment) lines.push(`Comment: ${e.comment}`);
    if (e.data !== undefined || e.versions || e.scene) lines.push(JSON.stringify({ data: e.data, versions: e.versions, scene: e.scene }, null, 2));
    return lines.join("\n");
  }).join("\n\n");
}

/** Status of every marked entry: the old shared file (read only), then one file per entry over it. */
export async function readStatus() {
  const all = { ...((await readJSON(`${LOG_DIR}/${STATUS_FILE}`)) ?? {}) };
  const files = ((await browse(STATUS_DIR)).files ?? []).filter(f => f.endsWith(".json"));
  const recs = await mapLimit(files, READ_CONCURRENCY, path => readJSON(path));
  for (const r of recs) {
    if (!r || typeof r.id !== "string") continue;
    if (r.s) all[r.id] = { s: r.s, ...(r.v ? { v: r.v } : {}), at: r.at };
    else delete all[r.id];
  }
  return all;
}

const ENTRY_ID = /^[\w-]{1,64}$/;

/** Mark entries Fixed / Won't fix (status { s, v }) or reopen them (null). Writes one file per entry. */
export async function setStatus(ids, status) {
  const list = [].concat(ids);
  for (const id of list) if (typeof id !== "string" || !ENTRY_ID.test(id)) throw new Error(`not an entry id: ${id}`);
  const at = new Date().toISOString();
  for (const id of list) await upload(STATUS_DIR, `${id}.json`, status ? { id, s: status.s, v: status.v ?? null, at } : { id, s: null, at });
  return readStatus();
}
