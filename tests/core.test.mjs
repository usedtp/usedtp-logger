import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { installFoundry } from "../test-support/foundry-mock.mjs";

// Shared Foundry mock (test-support/foundry-mock.mjs). core.mjs reads the globals only when called.
let env, uploads;
const notes = { get list() { return env.notes.map(n => n.message); } };
function setup({ meId, gms = [], players = [] }) {
  env = installFoundry({
    users: [...gms.map(id => ({ id, isGM: true })), ...players.map(id => ({ id, isGM: false }))],
    me: meId,
    settings: { "usedtp-logger.consoleLevel": "error", "usedtp-logger.persistInfo": true, "usedtp-logger.persistDebug": false },
    logger: false,
    moduleFallback: id => (["mod-a", "mod-b", "mod-c", "mod-d"].includes(id) ? { id, title: id, active: true } : undefined)
  });
  uploads = env.uploads;
  core.registerEntryRequest();
}

const core = await import("../scripts/core.mjs");

beforeEach(() => core._reset());

test("a GM that is not the first GM writes its own error at once", async () => {
  setup({ meId: "gmB", gms: ["gmA", "gmB"] });
  const log = core.register("mod-a");
  const outcome = await log.error("boom", new Error("x"));
  assert.equal(outcome, "logged");
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].body[0].msg, "boom");
  assert.equal(env.emitted.length, 0);
});

test("a player with no active GM queues locally", async () => {
  setup({ meId: "p1", gms: [], players: ["p1"] });
  const outcome = await core.register("mod-b").report("error", { comment: "c" });
  assert.equal(outcome, "queued");
  assert.equal(uploads.length, 0);
  assert.equal(JSON.parse(localStorage.getItem("usedtp-logger.pending")).length, 1);
});

/* ---------- Backlog 4 (UL-1, UL-5): player entries go to the active GM by query ---------- */

const entryQuery = "usedtp-logger.entry";
const asPlayer = (entry, from = "p1") => CONFIG.queries[entryQuery](entry, { user: game.users.get(from) });
const goodEntry = over => ({ id: "e1", module: "mod-c", level: "error", msg: "m", user: "Player", userId: "p1", gm: false, ...over });

test("a player's entry reaches the active GM by query and is written with the sender Foundry names", async () => {
  setup({ meId: "p1", gms: ["gmA"], players: ["p1"] });
  const outcome = await core.register("mod-c").error("boom", new Error("x"));
  assert.equal(outcome, "sent");
  assert.equal(uploads.length, 1);
  const e = uploads[0].body[0];
  assert.equal(e.msg, "boom");
  assert.equal(e.userId, "p1");
  assert.equal(e.user, "p1");
  assert.equal(e.gm, false);
  assert.equal(env.emitted.length, 0, "nothing goes over the socket");
});

test("only the active GM writes a player's entry", async () => {
  setup({ meId: "gmZ", gms: ["gmA", "gmZ"], players: ["p1"] });
  assert.deepEqual(await asPlayer(goodEntry()), { ok: true, value: true }, "a GM that is asked writes it");
  assert.equal(uploads.length, 1);
  setup({ meId: "p1", gms: ["gmA", "gmZ"], players: ["p1"] });
  let asked;
  env.query = async (name, data, toId) => { asked = toId; return { ok: true, value: true }; };
  await core.register("mod-c").error("x");
  assert.equal(asked, "gmA", "the request goes to game.users.activeGM");
});

test("forged user fields are replaced by the real sender", async () => {
  setup({ meId: "gmA", gms: ["gmA"], players: ["p1"] });
  await asPlayer(goodEntry({ user: "GM", userId: "gmA", gm: true }));
  const e = uploads[0].body[0];
  assert.deepEqual([e.user, e.userId, e.gm], ["p1", "p1", false]);
});

test("an entry with a path, an unknown module, an unknown level or no message is refused and nothing is written", async () => {
  setup({ meId: "gmA", gms: ["gmA"], players: ["p1"] });
  for (const bad of [
    goodEntry({ module: "../modules/x" }), goodEntry({ module: "not-installed" }), goodEntry({ module: "Mod-C" }),
    goodEntry({ level: "fatal" }), goodEntry({ msg: undefined }), goodEntry({ id: 5 }), [goodEntry()], "text", null
  ]) {
    assert.deepEqual(await asPlayer(bad), { ok: false, reason: "invalid" }, JSON.stringify(bad));
  }
  assert.equal(uploads.length, 0);
});

test("an oversized entry is refused", async () => {
  setup({ meId: "gmA", gms: ["gmA"], players: ["p1"] });
  assert.deepEqual(await asPlayer(goodEntry({ msg: "x".repeat(20000) })), { ok: false, reason: "too-big" });
  assert.equal(uploads.length, 0);
});

test("report text in the GM notice is escaped", async () => {
  setup({ meId: "gmA", gms: ["gmA"], players: ["p1"] });
  game.i18n.format = (k, d) => `${k} ${d.user} ${d.module} ${d.category}`;
  await asPlayer(goodEntry({ level: "report", moduleTitle: "<img src=x onerror=alert(1)>", category: "<b>" }));
  assert.equal(notes.list.length, 1);
  assert.doesNotMatch(notes.list[0], /<img|<b>/);
  assert.match(notes.list[0], /&lt;img/);
});

test("a send the GM could not take stays queued; a refused one is dropped and logged to the console", async () => {
  setup({ meId: "p1", gms: ["gmA"], players: ["p1"] });
  env.query = async () => { throw new Error("The query timed out"); };
  assert.equal(await core.register("mod-c").error("x"), "queued");
  assert.equal(JSON.parse(localStorage.getItem("usedtp-logger.pending")).length, 1);
  core._reset();
  localStorage.clear();
  env.query = async () => ({ ok: false, reason: "invalid" });
  const errs = [];
  const orig = console.error;
  console.error = (...a) => errs.push(a.join(" "));
  try { assert.equal(await core.register("mod-c").error("y"), "rejected"); } finally { console.error = orig; }
  assert.equal(localStorage.getItem("usedtp-logger.pending"), null);
  assert.ok(errs.some(t => /invalid/.test(t)), errs.join("|"));
});

test("queued entries are sent once a GM is there", async () => {
  setup({ meId: "p1", gms: [], players: ["p1"] });
  await core.register("mod-c").error("x");
  assert.equal(uploads.length, 0);
  setup({ meId: "p1", gms: ["gmA"], players: ["p1"] });
  localStorage.setItem("usedtp-logger.pending", JSON.stringify([goodEntry({ id: "q1" })]));
  assert.equal(await core.resendQueued(), 1);
  assert.equal(uploads.length, 1);
  assert.equal(localStorage.getItem("usedtp-logger.pending"), null);
});

test("batchPath never puts an unsafe module id in a path", () => {
  assert.match(core.batchPath("../x").dir, /^usedtp-logs\/invalid-module\//);
  assert.match(core.batchPath("mod-a").dir, /^usedtp-logs\/mod-a\//);
});

test("the logger no longer uses the socket", async () => {
  const src = await import("node:fs").then(fs => fs.readFileSync(new URL("../scripts/core.mjs", import.meta.url), "utf8") + fs.readFileSync(new URL("../scripts/main.mjs", import.meta.url), "utf8"));
  assert.doesNotMatch(src, /socket\.(emit|on)\(/);
});

test("guard reports the real outcome and still returns at once", async () => {
  setup({ meId: "gmA", gms: ["gmA"] });
  const log = core.register("mod-d");
  const r = await log.guard("act", () => { throw new Error("bad"); });
  assert.equal(r, undefined);
  await new Promise(res => setTimeout(res, 10));
  assert.deepEqual(notes.list, ["USEDTPLOG.failed_logged"]);
  assert.equal(uploads.length, 1);
});

/* ---------- B29: reading many log files, text export ---------- */

function fakeLogFolder(days, perDay) {
  const tree = new Map([["usedtp-logs", { dirs: ["usedtp-logs/mod-a"], files: [] }]]);
  const dayDirs = [];
  for (let d = 0; d < days; d++) dayDirs.push(`usedtp-logs/mod-a/2026-12-${String(d + 1).padStart(2, "0")}`);
  tree.set("usedtp-logs/mod-a", { dirs: dayDirs, files: [] });
  const bodies = new Map();
  for (const dir of dayDirs) {
    const files = [];
    for (let i = 0; i < perDay; i++) {
      const path = `${dir}/00000${i}.json`;
      files.push(path);
      bodies.set(path, [{ id: `${path}#1`, t: `${dir}T00:00:0${i}Z`, level: "error", module: "mod-a", msg: `m ${path}` }]);
    }
    tree.set(dir, { dirs: [], files });
  }
  return { tree, bodies };
}

test("readAll reads log files several at a time, never more than the limit, and keeps every entry in file order", async () => {
  setup({ meId: "gmA", gms: ["gmA"] });
  const { tree, bodies } = fakeLogFolder(4, 10);
  foundry.applications.apps.FilePicker.implementation.browse = async (src, path) => tree.get(path) ?? { dirs: [], files: [] };
  foundry.utils.getRoute = p => p;
  let inFlight = 0, peak = 0;
  globalThis.fetch = async url => {
    const path = url.split("?")[0];
    inFlight++; peak = Math.max(peak, inFlight);
    await new Promise(r => setTimeout(r, 5));
    inFlight--;
    return { ok: true, json: async () => bodies.get(path) };
  };
  const all = await core.readAll();
  assert.equal(all.length, 40, "every entry of every file");
  assert.ok(peak > 1, `files were read one after another (peak ${peak})`);
  assert.ok(peak <= core.READ_CONCURRENCY, `peak ${peak} is over the limit ${core.READ_CONCURRENCY}`);
  assert.deepEqual(all.map(e => e._file), [...bodies.keys()].sort(), "same order as the sorted file list");
});

test("readAll still drops a repeated entry id", async () => {
  setup({ meId: "gmA", gms: ["gmA"] });
  const { tree, bodies } = fakeLogFolder(1, 2);
  const [a, b] = [...bodies.keys()];
  bodies.set(b, [{ ...bodies.get(a)[0] }]);
  foundry.applications.apps.FilePicker.implementation.browse = async (src, path) => tree.get(path) ?? { dirs: [], files: [] };
  foundry.utils.getRoute = p => p;
  globalThis.fetch = async url => ({ ok: true, json: async () => bodies.get(url.split("?")[0]) });
  assert.equal((await core.readAll()).length, 1);
});

test("entriesToText gives one readable block per entry, with the status, the message as plain text and the data as JSON", () => {
  const text = core.entriesToText([
    { id: "e1", t: "2026-12-06T10:00:00.000Z", level: "error", module: "mod-a", moduleTitle: "Mod A", user: "Gamemaster", msg: "boom happened", data: { step: 3 }, versions: { module: "1.0.0" } },
    { id: "e2", t: "2026-12-06T09:00:00.000Z", level: "report", category: "unclear", module: "mod-b", msg: "why", comment: "I did not expect this" }
  ], { e1: { s: "fixed", v: "1.0.1" } });
  const blocks = text.trim().split(/\n\s*\n/);
  assert.equal(blocks.length, 2, `two blocks:\n${text}`);
  assert.match(blocks[0], /ERROR/);
  assert.match(blocks[0], /Mod A/);
  assert.match(blocks[0], /boom happened/);
  assert.match(blocks[0], /fixed 1\.0\.1/i);
  assert.match(blocks[0], /"step": 3/);
  assert.doesNotMatch(blocks[0], /"msg"/, "the message is not a JSON key");
  assert.match(blocks[0].split("\n")[1], /^boom happened$/, "second line is the message alone");
  assert.match(blocks[1], /REPORT: unclear/i);
  assert.match(blocks[1], /I did not expect this/);
  assert.doesNotMatch(blocks[1], /fixed|wontfix/i);
  assert.equal(core.entriesToText([], {}), "");
  const wf = core.entriesToText([{ id: "e3", t: "2026-12-06T08:00:00.000Z", level: "error", module: "mod-c", msg: "x" }], { e3: { s: "wontfix" } });
  assert.match(wf.split("\n")[0], /won't fix/i);
});
