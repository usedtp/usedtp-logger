// Session digest (feature list #4): the card, its marks and the session it covers.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { installWorld } from "../test-support/world.mjs";
import { dataFolder } from "./helpers/data-folder.mjs";

const MODS = { "mod-a": { id: "mod-a", title: "Mod A", version: "1.2.0", active: true }, "mod-b": { id: "mod-b", title: "Mod B", version: "0.3.0", active: true } };
let env, data;
function setup(me = "gm1") {
  env = installWorld({ me, modules: MODS, settings: { "usedtp-logger.consoleLevel": "error", "usedtp-logger.persistInfo": false } });
  data = dataFolder();
}

const core = await import("../scripts/core.mjs");
const digest = await import("../scripts/digest.mjs");

beforeEach(() => { core._reset(); setup(); });
afterEach(() => digest._stop());

const H = 3600000;
const at = ms => new Date(ms).toISOString();
const e = (over = {}) => ({ id: `e${Math.random().toString(36).slice(2, 10)}`, t: at(Date.now()), level: "error", module: "mod-a", moduleTitle: "Mod A", msg: "boom", versions: { module: "1.2.0" }, ...over });
/** Writes entries into the Data folder as one log file per module and day, as the logger lays them out. */
function seed(entries) {
  const byFile = new Map();
  for (const x of entries) {
    const path = `usedtp-logs/${x.module}/${x.t.slice(0, 10)}/000000-000-seed.json`;
    byFile.set(path, [...(byFile.get(path) ?? []), x]);
  }
  for (const [p, list] of byFile) data.put(p, list);
}
const digestCards = () => game.messages.contents.filter(m => m.getFlag("usedtp-logger", "digest"));

/* ---------- session ---------- */

test("a reload less than 2 hours after the last heartbeat carries on the same session", () => {
  const r = digest.nextSession({ start: 1000, seen: 5000 }, 5000 + H);
  assert.deepEqual(r, { session: { start: 1000, seen: 5000 + H }, ended: null });
});

test("a load 2 hours or more after the last heartbeat ends that session and starts a new one", () => {
  const r = digest.nextSession({ start: 1000, seen: 5000 }, 5000 + 2 * H);
  assert.deepEqual(r.ended, { since: 1000, until: 5000 });
  assert.deepEqual(r.session, { start: 5000 + 2 * H, seen: 5000 + 2 * H });
});

test("no stored session, or a broken one, starts fresh and ends nothing", () => {
  for (const stored of [null, "x", { start: 9, seen: 1 }, { start: 1 }, { start: 1, seen: 10 * H }]) {
    assert.equal(digest.nextSession(stored, 5 * H).ended, null, JSON.stringify(stored));
  }
});

/* ---------- summary ---------- */

test("summarize groups problems per module, counts each kind, and leaves out info, marked and out-of-window entries", () => {
  const now = Date.now();
  const list = [
    e({ id: "a1" }), e({ id: "a2" }), e({ id: "a3", msg: "other" }),
    e({ id: "a4", level: "warn", msg: "slow" }),
    e({ id: "a5", level: "report", category: "error", msg: "Error report", comment: "the torch went out" }),
    e({ id: "a6", level: "warn", category: "unclear-auto", msg: "odd" }),
    e({ id: "a7", level: "info", msg: "ready" }),
    e({ id: "a8", msg: "marked" }),
    e({ id: "a9", msg: "old", t: at(now - 10 * H) }),
    e({ id: "b1", module: "mod-b", moduleTitle: "Mod B", level: "warn", msg: "late" })
  ];
  const groups = digest.summarize(list, { since: now - H, until: now + H, status: { a8: { s: "fixed" } } });
  assert.deepEqual(groups.map(g => g.module), ["mod-a", "mod-b"], "errors first");
  const a = groups[0];
  assert.deepEqual(a.counts, { error: 3, report: 1, unclear: 1, warn: 1 });
  assert.deepEqual(a.top[0], { kind: "error", msg: "boom", n: 2 });
  assert.equal(a.top.length, 3);
  assert.equal(a.more, 2, "5 different messages, 3 shown");
  assert.ok(a.top.some(m => m.msg === "the torch went out"), "a report shows its comment");
  assert.deepEqual(a.ids["1.2.0"].sort(), ["a1", "a2", "a3", "a4", "a5", "a6"]);
});

test("a rate-limited 'repeated N more times' entry counts N + 1 and joins the same message", () => {
  const g = digest.summarize([e(), e({ msg: "boom (repeated 7 more times)", repeated: 7 })])[0];
  assert.equal(g.counts.error, 9);
  assert.deepEqual(g.top, [{ kind: "error", msg: "boom", n: 9 }]);
});

/* ---------- the card ---------- */

test("postDigest whispers one card to the GMs with each module's counts and buttons", async () => {
  seed([e(), e({ level: "warn", msg: "slow" }), e({ module: "mod-b", moduleTitle: "Mod B", msg: "bad <b>" })]);
  const msg = await digest.postDigest({ since: Date.now() - H });
  assert.ok(msg, "a card was posted");
  assert.deepEqual(msg.whisper, ["gm1"]);
  assert.match(msg.content, /Mod A/);
  assert.match(msg.content, /Mod B/);
  assert.match(msg.content, /bad &lt;b&gt;/, "messages are escaped");
  assert.equal((msg.content.match(/data-ul-digest="fixed"/g) ?? []).length, 2);
  assert.equal(msg.getFlag("usedtp-logger", "digest").groups.length, 2);
});

test("nothing to show: the automatic digest posts nothing, the button says so", async () => {
  seed([e({ level: "info" })]);
  assert.equal(await digest.postDigest({ since: Date.now() - H, auto: true }), null);
  assert.equal(digestCards().length, 0);
  const before = env.notes.length;
  assert.equal(await digest.postDigest({ since: Date.now() - H }), null);
  assert.equal(env.notes.length, before + 1, "a notice instead of an empty card");
});

test("a player gets no digest", async () => {
  setup("p1");
  seed([e()]);
  assert.equal(await digest.postDigest({ since: Date.now() - H }), null);
  assert.equal(digestCards().length, 0);
});

test("Mark fixed writes a fixed status with each entry's module version and the card then shows the mark", async () => {
  seed([e({ id: "x1" }), e({ id: "x2", versions: { module: "1.1.0" } }), e({ id: "y1", module: "mod-b", moduleTitle: "Mod B" })]);
  const msg = await digest.postDigest({ since: Date.now() - H });
  await digest.markGroup(msg, "fixed", "mod-a");
  const status = await core.readStatus();
  assert.deepEqual({ x1: status.x1?.s, x1v: status.x1?.v, x2v: status.x2?.v, y1: status.y1 }, { x1: "fixed", x1v: "1.2.0", x2v: "1.1.0", y1: undefined });
  const d = msg.getFlag("usedtp-logger", "digest");
  assert.equal(d.groups.find(g => g.module === "mod-a").marked, "fixed");
  assert.match(msg.content, /markedFixed/);
  assert.equal((msg.content.match(/data-ul-digest="fixed"/g) ?? []).length, 1, "only Mod B still has its buttons");
  assert.equal(await digest.markGroup(msg, "wontfix", "mod-a"), null, "a marked module is not marked again");
});

test("Won't fix marks the module's entries won't fix; the next digest leaves them out", async () => {
  seed([e({ id: "w1" })]);
  const msg = await digest.postDigest({ since: Date.now() - H });
  await digest.markGroup(msg, "wontfix", "mod-a");
  assert.equal((await core.readStatus()).w1.s, "wontfix");
  assert.equal(await digest.postDigest({ since: Date.now() - H, auto: true }), null);
});

test("a card's buttons work for a GM and are hidden for anyone else", async () => {
  seed([e({ id: "z1" })]);
  const msg = await digest.postDigest({ since: Date.now() - H });
  const btn = (action, module) => ({ dataset: { ulDigest: action, module }, hidden: false, disabled: false, listeners: {}, addEventListener(ev, fn) { this.listeners[ev] = fn; } });
  const fixed = btn("fixed", "mod-a");
  const html = { querySelectorAll: () => [fixed] };
  digest.bindCard(msg, html);
  await fixed.listeners.click({ preventDefault() {} });
  assert.equal((await core.readStatus()).z1?.s, "fixed");

  env.setUser("p1");
  const other = btn("wontfix", "mod-a");
  digest.bindCard(msg, { querySelectorAll: () => [other] });
  assert.equal(other.hidden, true);
  assert.equal(other.listeners.click, undefined);
});

test("startSession: the first load posts nothing; a load after a 3 hour break posts the last session's digest once", async () => {
  const t0 = Date.now() - 6 * H;
  assert.equal(await digest.startSession({ now: t0 }), null, "first load");
  digest.touchSession(t0 + H);
  seed([e({ t: at(t0 + 30 * 60000), msg: "during" }), e({ t: at(t0 + 2 * H), msg: "after the session" })]);
  const msg = await digest.startSession({ now: t0 + 4 * H });
  assert.ok(msg, "digest posted");
  const d = msg.getFlag("usedtp-logger", "digest");
  assert.deepEqual([d.since, d.until], [t0, t0 + H]);
  assert.deepEqual(d.groups[0].top.map(m => m.msg), ["during"]);
  assert.equal(await digest.startSession({ now: t0 + 4 * H + 60000 }), null, "a reload right after posts nothing more");
});

test("startSession with the setting off keeps the session but posts nothing", async () => {
  const t0 = Date.now() - 6 * H;
  await digest.startSession({ now: t0 });
  seed([e({ t: at(t0 + 1000) })]);
  digest.touchSession(t0 + 2000);
  assert.equal(await digest.startSession({ now: t0 + 4 * H, auto: false }), null);
  assert.equal(digestCards().length, 0);
  assert.equal(digest.sessionStart(t0 + 4 * H), t0 + 4 * H, "a new session started");
});

test("entries the logger itself wrote reach the digest (write, then read back)", async () => {
  await core.register("mod-a").error("written for real", new Error("x"));
  const msg = await digest.postDigest({ since: Date.now() - 60000 });
  assert.ok(msg);
  assert.deepEqual(msg.getFlag("usedtp-logger", "digest").groups[0].top.map(m => m.msg), ["written for real"]);
});
