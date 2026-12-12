import { MODULE_ID, get, readRecent, readStatus, setStatus } from "./core.mjs";
import { esc } from "./util.mjs";

/*
 * Session digest: one GM card with a session's errors, warnings, reports and unclear entries, per module,
 * with Mark fixed and Won't fix for each module.
 *
 * A browser cannot post a chat card while the page closes, so the card for a finished session is posted when a GM
 * next opens the world after a break of SESSION_GAP_MS or more. The Session digest button in usedtp Logs, and
 * UsedtpLogger.digest(), post one for the session so far at any time.
 *
 * A session is kept per GM browser in localStorage: { start, seen } in ms. seen moves every HEARTBEAT_MS and when the
 * page closes. A load less than SESSION_GAP_MS after seen carries on the same session (a reload mid-game).
 */

export const SESSION_KEY = `${MODULE_ID}.session`;
export const SESSION_GAP_MS = 2 * 3600000;
export const HEARTBEAT_MS = 60000;
/** Distinct messages listed per module; the rest are counted. */
export const TOP = 3;
/** Entry ids kept per module on the card, for the mark buttons. */
export const IDS_MAX = 500;
const KINDS = ["error", "report", "unclear", "warn"];
const REPEATED = / \(repeated (\d+) more times\)$/;

const loc = key => game.i18n.localize(`USEDTPLOG.digest.${key}`);
const fmt = (key, data) => game.i18n.format(`USEDTPLOG.digest.${key}`, data);

/** What the digest counts an entry as, or null when it is not a problem (info, debug). */
export function kindOf(e) {
  if (e?.level === "report") return "report";
  if (e?.category === "unclear-auto") return "unclear";
  if (e?.level === "error" || e?.level === "warn") return e.level;
  return null;
}

/**
 * The session to keep after a load at `now`, and the one that ended (if the last one is over).
 * stored: what localStorage held ({ start, seen } in ms), or anything else when there was none.
 */
export function nextSession(stored, now, gap = SESSION_GAP_MS) {
  const ok = !!stored && Number.isFinite(stored.start) && Number.isFinite(stored.seen) && stored.seen >= stored.start && stored.seen <= now;
  if (ok && now - stored.seen < gap) return { session: { start: stored.start, seen: now }, ended: null };
  return { session: { start: now, seen: now }, ended: ok ? { since: stored.start, until: stored.seen } : null };
}

/**
 * Problems between since and until (ms, inclusive), grouped by module, marked ones left out.
 * Returns [{ module, title, counts: { error, report, unclear, warn }, total, top: [{ kind, msg, n }], more, ids }],
 * most errors and reports first. ids: { [module version]: [entry ids] }, for Mark fixed.
 */
export function summarize(entries, { since = 0, until = Infinity, status = {} } = {}) {
  const groups = new Map();
  for (const e of entries ?? []) {
    const kind = kindOf(e);
    if (!kind || !e.module) continue;
    const t = Date.parse(e.t);
    if (!(t >= since && t <= until)) continue;
    if (e.id && status[e.id]) continue;
    let g = groups.get(e.module);
    if (!g) {
      g = { module: e.module, title: e.moduleTitle ?? e.module, counts: Object.fromEntries(KINDS.map(k => [k, 0])), msgs: new Map(), ids: {}, nIds: 0 };
      groups.set(e.module, g);
    }
    const raw = String(kind === "report" ? (e.comment || e.msg) : e.msg ?? "");
    const rep = REPEATED.exec(raw);
    const n = 1 + (Number(e.repeated) || Number(rep?.[1]) || 0);
    const msg = raw.replace(REPEATED, "").slice(0, 160);
    g.counts[kind] += n;
    const key = `${kind}|${msg}`;
    const m = g.msgs.get(key) ?? { kind, msg, n: 0 };
    m.n += n;
    g.msgs.set(key, m);
    if (e.id && g.nIds < IDS_MAX) {
      const v = String(e.versions?.module ?? "");
      (g.ids[v] ??= []).push(e.id);
      g.nIds++;
    }
  }
  const weight = g => (g.counts.error + g.counts.report) * 1000 + g.counts.unclear * 10 + g.counts.warn;
  const rank = { error: 0, report: 1, unclear: 2, warn: 3 };
  return [...groups.values()].map(g => {
    const msgs = [...g.msgs.values()].sort((a, b) => rank[a.kind] - rank[b.kind] || b.n - a.n);
    const total = KINDS.reduce((s, k) => s + g.counts[k], 0);
    return { module: g.module, title: g.title, counts: g.counts, total, top: msgs.slice(0, TOP), more: Math.max(0, msgs.length - TOP), ids: g.ids };
  }).sort((a, b) => weight(b) - weight(a) || a.title.localeCompare(b.title));
}

const when = ms => new Date(ms).toLocaleString();

/** The card's HTML from its flag data: { since, until, groups: [summary group + marked] }. */
export function cardHTML(d) {
  const parts = [`<div class="usedtp-digest"><h3>${esc(loc("title"))}</h3>`,
    `<p class="ul-dg-range">${esc(fmt("range", { since: when(d.since), until: when(d.until) }))}</p>`];
  for (const g of d.groups) {
    const counts = KINDS.filter(k => g.counts[k]).map(k => fmt(`count_${k}`, { n: g.counts[k] })).join(", ");
    parts.push(`<section class="ul-dg-module" data-module="${esc(g.module)}"><h4>${esc(g.title)}</h4><p>${esc(counts)}</p><ul>`);
    for (const m of g.top) parts.push(`<li class="ul-dg-${m.kind}">${esc(m.msg)}${m.n > 1 ? ` <span class="ul-dg-n">x${m.n}</span>` : ""}</li>`);
    parts.push("</ul>");
    if (g.more) parts.push(`<p class="ul-dg-more">${esc(fmt("more", { n: g.more }))}</p>`);
    if (g.marked) parts.push(`<p class="ul-dg-marked">${esc(loc(g.marked === "fixed" ? "markedFixed" : "markedWontfix"))}</p>`);
    else {
      parts.push(`<div class="ul-dg-actions"><button type="button" data-ul-digest="fixed" data-module="${esc(g.module)}">${esc(loc("markFixed"))}</button>`,
        `<button type="button" data-ul-digest="wontfix" data-module="${esc(g.module)}">${esc(loc("markWontfix"))}</button></div>`);
    }
    parts.push("</section>");
  }
  parts.push(`<button type="button" data-ul-digest="open">${esc(loc("openLog"))}</button></div>`);
  return parts.join("");
}

/* ---------- session (GM browser) ---------- */

function readSession() {
  try { return JSON.parse(globalThis.localStorage?.getItem(SESSION_KEY) ?? "null"); } catch (err) { return null; }
}

function saveSession(s) {
  try { globalThis.localStorage?.setItem(SESSION_KEY, JSON.stringify(s)); } catch (err) { /* storage blocked */ }
}

/** Marks this browser's session as seen now. Called every HEARTBEAT_MS and when the page closes. */
export function touchSession(now = Date.now()) {
  const s = readSession();
  if (s && Number.isFinite(s.start)) saveSession({ start: s.start, seen: now });
}

let heartbeat = null;

/**
 * On a GM's world load: carry on or start this browser's session, and post the digest of the one that ended when the
 * setting is on. Returns the posted message, or null.
 */
export async function startSession({ now = Date.now(), auto = true } = {}) {
  if (!game.user?.isGM) return null;
  const { session, ended } = nextSession(readSession(), now);
  saveSession(session);
  clearInterval(heartbeat);
  heartbeat = setInterval(() => touchSession(), HEARTBEAT_MS);
  if (!ended || !auto) return null;
  return postDigest({ since: ended.since, until: ended.until, auto: true });
}

/** Test hook: stop the heartbeat. */
export function _stop() { clearInterval(heartbeat); heartbeat = null; }

/** Start of this browser's session, or 12 hours ago when there is none. */
export function sessionStart(now = Date.now()) {
  const s = readSession();
  return s && Number.isFinite(s.start) && s.start <= now ? s.start : now - 12 * 3600000;
}

/* ---------- the card ---------- */

/**
 * Whispers the digest card to the GMs. since/until in ms; default: this browser's session so far.
 * auto: true posts nothing when there is nothing to show; otherwise a notice says so.
 */
export async function postDigest({ since, until, auto = false } = {}) {
  if (!game.user?.isGM) return null;
  const now = Date.now();
  since ??= sessionStart(now);
  until ??= now;
  const days = Math.ceil((now - since) / 86400000) + 1;
  const [{ entries }, status] = await Promise.all([readRecent({ days }), readStatus()]);
  const groups = summarize(entries, { since, until, status });
  if (!groups.length) {
    if (!auto) ui.notifications?.info(loc("nothing"));
    return null;
  }
  const d = { since, until, groups: groups.map(g => ({ ...g, marked: null })) };
  return ChatMessage.create({
    content: cardHTML(d),
    speaker: { alias: game.modules?.get(MODULE_ID)?.title ?? "usedtp Logger" },
    whisper: game.users.filter(u => u.isGM).map(u => u.id),
    flags: { [MODULE_ID]: { digest: d } }
  });
}

/** Mark fixed / Won't fix for one module on a digest card; the card then shows the mark. */
export async function markGroup(message, action, module) {
  if (!game.user?.isGM) return null;
  const d = foundry.utils.deepClone(message?.getFlag?.(MODULE_ID, "digest"));
  const g = d?.groups?.find(x => x.module === module);
  if (!g || g.marked || !["fixed", "wontfix"].includes(action)) return null;
  for (const [v, ids] of Object.entries(g.ids ?? {})) {
    if (ids.length) await setStatus(ids, action === "fixed" ? { s: "fixed", v: v || null } : { s: "wontfix" });
  }
  g.marked = action;
  await message.update({ content: cardHTML(d), [`flags.${MODULE_ID}.digest`]: d });
  return d;
}

/** renderChatMessageHTML: wires a digest card's buttons for a GM; players never get the card, but hide them anyway. */
export function bindCard(message, html) {
  if (!message?.getFlag?.(MODULE_ID, "digest") || !html?.querySelectorAll) return;
  for (const b of html.querySelectorAll("[data-ul-digest]")) {
    if (!game.user?.isGM) { b.hidden = true; continue; }
    b.addEventListener("click", ev => {
      ev?.preventDefault?.();
      const action = b.dataset.ulDigest;
      if (action === "open") return get(MODULE_ID).guard("digest open log", async () => {
        const { LogViewer } = await import("./reports-app.mjs");
        new LogViewer().render(true);
      });
      b.disabled = true;
      return get(MODULE_ID).guard("digest mark", () => markGroup(message, action, b.dataset.module)).finally(() => { b.disabled = false; });
    });
  }
}
