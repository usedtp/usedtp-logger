import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

// Mocked Foundry globals. core.mjs reads them only when called.
let sent, uploads, notes, me, users;
function setup({ meId, gms = [], players = [] }) {
  sent = []; uploads = []; notes = [];
  users = new Map();
  for (const id of gms) users.set(id, { id, isGM: true, active: true, name: id });
  for (const id of players) users.set(id, { id, isGM: false, active: true, name: id });
  me = users.get(meId);
  globalThis.game = {
    ready: true,
    version: "14.370",
    system: { id: "dnd5e", version: "6.0.6" },
    user: me,
    users: { get: id => users.get(id) },
    modules: { get: () => ({ version: "test", title: "Test" }) },
    settings: { get: (m, k) => ({ consoleLevel: "error", persistInfo: true, persistDebug: false })[k] },
    socket: { emit: (ch, data) => sent.push(data) },
    i18n: { format: (k) => k, localize: k => k },
    scenes: { viewed: null }
  };
  globalThis.ui = { notifications: { error: m => notes.push(m), info: m => notes.push(m), warn: m => notes.push(m) } };
  let n = 0;
  globalThis.foundry = {
    utils: { randomID: () => `id${n++}` },
    applications: { apps: { FilePicker: { implementation: {
      browse: async () => ({ files: [], dirs: [] }),
      createDirectory: async () => ({}),
      upload: async (src, dir, file) => { uploads.push({ dir, name: file.name, body: JSON.parse(await file.text()) }); return {}; }
    } } } }
  };
  const store = new Map();
  globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
}

const core = await import("../scripts/core.mjs");

beforeEach(() => core._resetPresence());

test("a GM that is not the first GM writes its own error at once", async () => {
  setup({ meId: "gmB", gms: ["gmA", "gmB"] });
  const log = core.register("mod-a");
  const outcome = await log.error("boom", new Error("x"));
  assert.equal(outcome, "logged");
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].body[0].msg, "boom");
  assert.equal(sent.filter(d => d.action === "entry").length, 0);
});

test("a player with no GM running the logger queues locally", async () => {
  setup({ meId: "p1", gms: ["gmA"], players: ["p1"] });
  const outcome = await core.register("mod-b").report("error", { comment: "c" });
  assert.equal(outcome, "queued");
  assert.equal(uploads.length, 0);
});

test("writer is the lowest id among GMs that announced, not a stale GM", () => {
  setup({ meId: "p1", gms: ["gmA", "gmZ"], players: ["p1"] });
  assert.equal(core.writerId(), null);
  core.onSocket({ action: "hello", from: "gmZ" });
  assert.equal(core.writerId(), "gmZ"); // gmA never announced: its logger is off
  core.onSocket({ action: "here", from: "gmA", to: "p1" });
  assert.equal(core.writerId(), "gmA");
  core.onUserConnected({ id: "gmA" }, false);
  assert.equal(core.writerId(), "gmZ");
});

test("only the chosen GM writes a player's entry and acks it", async () => {
  setup({ meId: "gmZ", gms: ["gmA", "gmZ"], players: ["p1"] });
  core.announce();
  core.onSocket({ action: "hello", from: "gmA" });
  const entry = { id: "e1", module: "mod-c", level: "error", msg: "m", userId: "p1" };
  core.onSocket({ action: "entry", entry, from: "p1" }); // gmA is the writer
  await new Promise(r => setTimeout(r, 10));
  assert.equal(uploads.length, 0);
  core.onUserConnected({ id: "gmA" }, false);
  core.onSocket({ action: "entry", entry, from: "p1" }); // now gmZ is the writer
  await new Promise(r => setTimeout(r, 10));
  assert.equal(uploads.length, 1);
  assert.ok(sent.some(d => d.action === "ack" && d.id === "e1" && d.to === "p1"));
});

test("a GM answers hello with here", () => {
  setup({ meId: "gmA", gms: ["gmA"], players: ["p1"] });
  core.onSocket({ action: "hello", from: "p1" });
  assert.ok(sent.some(d => d.action === "here" && d.from === "gmA" && d.to === "p1"));
});

test("guard reports the real outcome and still returns at once", async () => {
  setup({ meId: "gmA", gms: ["gmA"] });
  const log = core.register("mod-d");
  const r = await log.guard("act", () => { throw new Error("bad"); });
  assert.equal(r, undefined);
  await new Promise(res => setTimeout(res, 10));
  assert.deepEqual(notes, ["USEDTPLOG.failed_logged"]);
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
