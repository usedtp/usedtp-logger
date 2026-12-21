// Shared Foundry v14 mock for Node tests of usedtp modules. Not shipped in module.zip.
// Use from another repo: devDependency "usedtp-logger": "github:usedtp/usedtp-logger#<commit sha>",
// then: import { installFoundry } from "usedtp-logger/test-kit";
//
// installFoundry() replaces the Foundry globals (game, ui, foundry, Hooks, CONST, CONFIG, localStorage)
// with a clean world and returns handles to what the code under test did.

import { getProperty, setProperty } from "./utils.mjs";

export const OWNERSHIP = { INHERIT: -1, NONE: 0, LIMITED: 1, OBSERVER: 2, OWNER: 3 };

const HTML = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" };
/** Same output as foundry.utils.escapeHTML. */
export function escapeHTML(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => HTML[c]);
}

const level = l => (typeof l === "string" ? OWNERSHIP[l] : l);

/**
 * @param {object} [o]
 * @param {Array<{id,name?,isGM?,active?}>} [o.users] default: gm1 (GM) and p1 (Player)
 * @param {string} [o.me] id of game.user, default the first user
 * @param {Record<string, any>} [o.settings] preset values, keyed "module.key"
 * @param {Record<string, object>} [o.modules] extra module entries for game.modules.get
 * @param {(id: string) => object} [o.moduleFallback] answers game.modules.get for ids not in o.modules
 * @param {boolean} [o.logger] install the usedtp Logger stub (default true)
 */
/** Every value the real Logger's report() can answer. Only the first three mean the report was saved. */
export const REPORT_OUTCOMES = ["logged", "sent", "queued", "rejected"];

export function installFoundry(o = {}) {
  const env = { uploads: [], dirs: [], notes: [], emitted: [], logged: [], updates: [], deleted: [], created: [], copied: [] };
  const userList = (o.users ?? [{ id: "gm1", name: "GM", isGM: true }, { id: "p1", name: "Player", isGM: false }])
    .map(u => ({ active: true, isGM: false, name: u.id, ...u }));
  const users = new Map(userList.map(u => [u.id, u]));
  // User#query(name, data, { timeout }), sent from game.user to u.
  for (const u of userList) u.query = (name, data, opts) => env.query(name, data, u.id, globalThis.game.user.id, opts);

  let id = 0;
  const randomID = () => `id${(id++).toString().padStart(4, "0")}`;

  const store = new Map(Object.entries(o.settings ?? {}));
  const socketListeners = new Map();
  const hooks = new Map();
  let hookId = 0;
  const ls = new Map();

  // Same methods as the real Logger (core.mjs). report() answers env.reportOutcome: set it with env.setReportOutcome.
  env.reportOutcome = "logged";
  env.setReportOutcome = outcome => {
    if (!REPORT_OUTCOMES.includes(outcome)) throw new Error(`report outcome must be one of ${REPORT_OUTCOMES.join(", ")}`);
    env.reportOutcome = outcome;
  };
  const loggers = new Map();
  const loggerFor = (module, { title } = {}) => {
    if (loggers.has(module)) return loggers.get(module);
    const recent = [];
    const rec = lvl => (msg, err, data) => {
      recent.push({ t: new Date().toISOString(), level: lvl, msg: String(msg ?? "") });
      // warn, info and debug take (msg, data) in the real Logger: data holds that second argument too ("err" stays for old tests).
      if (lvl !== "error" && data === undefined && !(err instanceof Error)) data = err;
      env.logged.push({ module, level: lvl, msg, err, data });
      return Promise.resolve("logged");
    };
    const seen = new Set();
    const log = {
      moduleId: module, title: title ?? module,
      debug: rec("debug"), info: rec("info"), warn: rec("warn"), error: rec("error"),
      unclear(key, msg, data) {
        if (seen.has(key)) return Promise.resolve(null);
        seen.add(key);
        env.logged.push({ module, level: "warn", msg, data, key, category: "unclear-auto" });
        return Promise.resolve("logged");
      },
      trace: () => recent.map(r => ({ ...r })),
      // Options as the real guard: { data, fallback, notify = true, rethrow = false }.
      async guard(label, fn, options) {
        const o = options && ["data", "fallback", "notify", "rethrow"].some(k => k in options) ? options : { data: options };
        try { return await fn(); } catch (err) {
          // v1 logs the bare label and shows no notice; the real Logger (and installWorld) log "<label> failed" and notify.
          env.logged.push({ module, level: "error", msg: env.realGuard ? `${label} failed` : label, err, data: o.data });
          if (env.realGuard && o.notify !== false) globalThis.ui?.notifications?.error(`${title ?? module}: ${label} failed`);
          if (o.rethrow) throw err;
          return o.fallback;
        }
      },
      async report(category, data) { env.logged.push({ module, level: "report", msg: category, data }); return env.reportOutcome; },
      openReport(category, context) { env.logged.push({ module, level: "report", msg: category, data: context }); }
    };
    loggers.set(module, log);
    return log;
  };
  env.loggerFor = loggerFor;
  const modules = new Map(Object.entries(o.modules ?? {}));
  if (o.logger !== false && !modules.has("usedtp-logger")) {
    modules.set("usedtp-logger", { id: "usedtp-logger", active: true, version: "test", title: "usedtp Logger", api: { register: loggerFor, get: loggerFor, forModule: loggerFor } });
  }

  /** A document whose ownership and permission checks follow game.user. */
  env.doc = (data = {}, { ownership = { default: OWNERSHIP.NONE }, author = null } = {}) => {
    // id goes after the copy: data with id: undefined must still get a fresh id (two docs never share one).
    const d = {
      ...structuredClone(data), id: data.id ?? randomID(), ownership: { ...ownership }, author, deleted: false,
      getUserLevel(user) {
        if (user?.isGM) return OWNERSHIP.OWNER;
        return this.ownership[user?.id] ?? this.ownership.default ?? OWNERSHIP.NONE;
      },
      testUserPermission(user, l, { exact = false } = {}) {
        const have = this.getUserLevel(user);
        return exact ? have === level(l) : have >= level(l);
      },
      get isOwner() { return this.testUserPermission(globalThis.game.user, "OWNER"); },
      canUserModify(user) { return this.testUserPermission(user, "OWNER"); },
      getFlag(scope, key) { return getProperty(this.flags ?? {}, `${scope}.${key}`); },
      async setFlag(scope, key, v) { return this.update({ [`flags.${scope}.${key}`]: v }); },
      async update(changes) {
        env.updates.push({ id: this.id, changes: structuredClone(changes) });
        for (const [k, v] of Object.entries(changes)) setProperty(this, k, v);
        return this;
      },
      async delete() { this.deleted = true; env.deleted.push(this.id); return this; }
    };
    return d;
  };

  /**
   * Hand a socket payload to listeners. As in Foundry v14, a module socket listener gets the payload only:
   * nothing says who sent it. Code that needs the sender must use CONFIG.queries (see env.query).
   */
  env.deliver = (channel, data) => {
    for (const fn of socketListeners.get(channel) ?? []) fn(structuredClone(data));
  };
  /**
   * Run a CONFIG.queries handler on toId as if fromId asked it. As in Foundry v14 the handler gets
   * (data, { user, timeout }), with user the sending User. Replace env.query to change the transport.
   */
  env.query = async (name, data, toId, fromId = globalThis.game.user.id, opts = {}) => {
    const fn = globalThis.CONFIG.queries[name];
    if (!fn) throw new Error(`no query handler "${name}"`);
    // The handler runs on the receiving client, so game.user is toId while it runs.
    const caller = globalThis.game.user;
    globalThis.game.user = users.get(toId) ?? caller;
    try {
      return await fn(structuredClone(data), { user: users.get(fromId), timeout: opts?.timeout });
    } finally {
      globalThis.game.user = caller;
    }
  };
  env.setUser = uid => { globalThis.game.user = users.get(uid); return globalThis.game.user; };
  env.store = store;
  env.hooks = hooks;

  globalThis.CONST = { DOCUMENT_OWNERSHIP_LEVELS: { ...OWNERSHIP } };
  globalThis.CONFIG = { queries: {} };
  globalThis.game = {
    ready: true, version: "14.370", system: { id: "dnd5e", version: "6.0.6" },
    user: users.get(o.me ?? userList[0].id),
    users: {
      get: uid => users.get(uid) ?? null,
      filter: fn => userList.filter(fn),
      find: fn => userList.find(fn),
      get contents() { return userList; },
      get activeGM() { return userList.filter(u => u.isGM && u.active).sort((a, b) => a.id.localeCompare(b.id))[0] ?? null; }
    },
    modules: { get: mid => modules.get(mid) ?? (typeof o.moduleFallback === "function" ? o.moduleFallback(mid) : undefined) },
    settings: {
      get: (m, k) => store.get(`${m}.${k}`),
      set: async (m, k, v) => { store.set(`${m}.${k}`, structuredClone(v)); return v; },
      register: (m, k, opt = {}) => { if (!store.has(`${m}.${k}`)) store.set(`${m}.${k}`, opt.default); }
    },
    socket: {
      emit: (channel, data) => { env.emitted.push({ channel, data: structuredClone(data) }); },
      on: (channel, fn) => { if (!socketListeners.has(channel)) socketListeners.set(channel, []); socketListeners.get(channel).push(fn); },
      off: channel => socketListeners.delete(channel)
    },
    i18n: { localize: k => k, format: k => k, has: () => false },
    // game.clipboard (ClipboardHelper in v14): copied text lands in env.copied.
    clipboard: { copyPlainText: async text => { env.copied.push(String(text)); } },
    scenes: { viewed: null },
    messages: { contents: [], get: () => null },
    folders: { find: () => null }
  };
  // As in Foundry, info, warn and error go through notify, so code that wraps notify sees them.
  globalThis.ui = { notifications: {
    notify(message, type = "info") { env.notes.push({ type, message }); return { message, type }; },
    info(m, opt) { return this.notify(m, "info", opt); }, warn(m, opt) { return this.notify(m, "warning", opt); }, error(m, opt) { return this.notify(m, "error", opt); }
  } };
  globalThis.foundry = {
    utils: {
      randomID, escapeHTML, getProperty, setProperty,
      deepClone: v => structuredClone(v),
      mergeObject: (a, b) => Object.assign(a, structuredClone(b))
    },
    applications: { apps: { FilePicker: { implementation: {
      // Folders under Data: browse fails on a missing one and createDirectory on one that is there, as in Foundry
      // (FilePicker page: "The requested subdirectory path must not already exist."). env.dirs lists those made.
      browse: async (src, path) => {
        if (!env.dirs.includes(String(path))) throw new Error(`Directory ${path} does not exist`);
        return { files: [], dirs: [] };
      },
      createDirectory: async (src, path) => {
        if (env.dirs.includes(String(path))) throw new Error(`The directory ${path} already exists`);
        env.dirs.push(String(path));
        return {};
      },
      upload: async (src, dir, file) => { env.uploads.push({ dir, name: file.name, body: JSON.parse(await file.text()) }); return {}; }
    } } } }
  };
  globalThis.Hooks = {
    on: (name, fn) => { const hid = ++hookId; hooks.set(hid, { name, fn }); return hid; },
    once: (name, fn) => { const hid = ++hookId; hooks.set(hid, { name, fn: (...a) => { hooks.delete(hid); return fn(...a); } }); return hid; },
    off: (name, hid) => hooks.delete(hid),
    call: (name, ...a) => { for (const h of [...hooks.values()]) if (h.name === name && h.fn(...a) === false) return false; return true; },
    callAll: (name, ...a) => { for (const h of [...hooks.values()]) if (h.name === name) h.fn(...a); return true; }
  };
  globalThis.localStorage = { getItem: k => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, String(v)), removeItem: k => ls.delete(k), clear: () => ls.clear() };
  return env;
}
