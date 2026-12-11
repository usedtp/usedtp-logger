/*
 * GM requests: a player asks the active GM to do something only a GM may do.
 *
 * Foundry v14 facts this rests on (foundry-vtt-types 14.370, client/config.d.mts and documents/user.d.mts):
 *  - A module socket listener gets only the payload. It cannot tell who sent it, so a socket must never
 *    carry a request the GM acts on.
 *  - CONFIG.queries handlers are called as (data, { user, timeout }), user being the User who sent it.
 *    User#query(name, data, { timeout }) sends one to that user. Names are prefixed with the module id.
 *
 * Rules: the handler runs only on a GM, for a sender that is a user of this world, with data under the size
 * cap and under the per-sender rate limit, and only when validate returns exactly true. Every answer is
 * { ok: true, value } or { ok: false, reason }. Nothing throws to the caller.
 *
 * Reasons: no-gm, timeout, unreachable, not-gm, no-sender, too-big, rate, invalid, unknown, error.
 */

export const MODULE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
export const DEFAULTS = Object.freeze({ maxBytes: 16384, limit: 30, perMs: 10000, timeout: 5000 });

const specs = new Map();
const hits = new Map();
let logError = () => {};

/** core.mjs sets how a handler error is logged on the GM. */
export function configure({ logError: fn } = {}) {
  if (typeof fn === "function") logError = fn;
}

/** Test hook: forget registrations and rate counts. */
export function _reset() {
  for (const name of specs.keys()) delete globalThis.CONFIG?.queries?.[name];
  specs.clear();
  hits.clear();
}

const fail = reason => ({ ok: false, reason });

function jsonSize(data) {
  try {
    const text = JSON.stringify(data);
    return text === undefined ? 0 : text.length;
  } catch (err) {
    return Infinity;
  }
}

function overLimit(spec, userId, now = Date.now()) {
  const key = `${spec.query}|${userId}`;
  const recent = (hits.get(key) ?? []).filter(t => now - t < spec.perMs);
  const over = recent.length >= spec.limit;
  if (!over) recent.push(now);
  hits.set(key, recent);
  return over;
}

/**
 * Registers a request the active GM answers.
 * @param {string} moduleId
 * @param {string} name                    letters, digits, - and _
 * @param {object} o
 * @param {(data, sender) => boolean|Promise<boolean>} o.validate  must return exactly true to accept
 * @param {(data, sender) => any} o.handler   runs on the GM; its return value goes back to the caller
 * @param {number} [o.maxBytes=16384]      JSON size cap
 * @param {number} [o.limit=30]            requests per sender per window
 * @param {number} [o.perMs=10000]         rate window in ms
 * @returns {string} the query name, "<moduleId>.<name>"
 */
export function registerGMRequest(moduleId, name, { validate, handler, maxBytes, limit, perMs } = {}) {
  if (typeof moduleId !== "string" || !MODULE_ID_PATTERN.test(moduleId)) throw new Error(`usedtp gm request: bad module id "${moduleId}"`);
  if (typeof name !== "string" || !NAME_PATTERN.test(name)) throw new Error(`usedtp gm request: bad name "${name}"`);
  if (typeof validate !== "function") throw new Error("usedtp gm request: validate is required");
  if (typeof handler !== "function") throw new Error("usedtp gm request: handler is required");
  const query = `${moduleId}.${name}`;
  const spec = {
    moduleId, name, query, validate, handler,
    maxBytes: maxBytes ?? DEFAULTS.maxBytes, limit: limit ?? DEFAULTS.limit, perMs: perMs ?? DEFAULTS.perMs
  };
  specs.set(query, spec);
  globalThis.CONFIG.queries[query] = (data, context) => handle(spec, data, context);
  return query;
}

/**
 * Saves one module's GM requests. The returned function puts exactly those back and drops any the module
 * registered since. A dry run loads a second copy of a module whose registrations replace the installed
 * copy's (one handler per query name): without this the branch copy kept answering players until a reload.
 */
export function keepRegistrations(moduleId) {
  const saved = [...specs.values()].filter(s => s.moduleId === moduleId);
  return () => {
    for (const [query, spec] of [...specs]) {
      if (spec.moduleId !== moduleId) continue;
      specs.delete(query);
      delete globalThis.CONFIG?.queries?.[query];
    }
    for (const spec of saved) {
      specs.set(spec.query, spec);
      globalThis.CONFIG.queries[spec.query] = (data, context) => handle(spec, data, context);
    }
  };
}

async function handle(spec, data, context) {
  if (!globalThis.game?.user?.isGM) return fail("not-gm");
  const id = context?.user?.id;
  const sender = typeof id === "string" ? globalThis.game.users?.get(id) : null;
  if (!sender) return fail("no-sender");
  if (jsonSize(data) > spec.maxBytes) return fail("too-big");
  if (overLimit(spec, sender.id)) return fail("rate");
  let accepted = false;
  try { accepted = (await spec.validate(data, sender)) === true; } catch (err) { accepted = false; }
  if (!accepted) return fail("invalid");
  try {
    return { ok: true, value: await spec.handler(data, sender) };
  } catch (err) {
    try { logError(spec.moduleId, `GM request ${spec.name} failed`, err, { sender: sender.id }); } catch (e) { /* logging must not break the answer */ }
    return fail("error");
  }
}

/**
 * Asks the active GM. On the active GM itself it runs locally.
 * @returns {Promise<{ok: true, value: any} | {ok: false, reason: string}>}
 */
export async function requestGM(moduleId, name, data, { timeout } = {}) {
  const query = `${moduleId}.${name}`;
  let copy;
  try {
    if (jsonSize(data) === Infinity) return fail("invalid");
    copy = data === undefined ? undefined : JSON.parse(JSON.stringify(data));
    if (JSON.stringify(copy) !== JSON.stringify(data) || hasFunction(data)) return fail("invalid");
  } catch (err) {
    return fail("invalid");
  }
  const gm = globalThis.game?.users?.activeGM;
  if (!gm) return fail("no-gm");
  if (gm.id === globalThis.game.user?.id) {
    const spec = specs.get(query);
    if (!spec) return fail("unknown");
    return handle(spec, copy, { user: globalThis.game.user, timeout });
  }
  let reply;
  try {
    reply = await gm.query(query, copy, { timeout: timeout ?? DEFAULTS.timeout });
  } catch (err) {
    return fail(/time/i.test(String(err?.message ?? err)) ? "timeout" : "unreachable");
  }
  if (reply && typeof reply === "object" && reply.ok === true && "value" in reply) return { ok: true, value: reply.value };
  if (reply && typeof reply === "object" && reply.ok === false && typeof reply.reason === "string") return fail(reply.reason);
  return fail("error");
}

function hasFunction(value, seen = new Set()) {
  if (typeof value === "function") return true;
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  return Object.values(value).some(v => hasFunction(v, seen));
}
