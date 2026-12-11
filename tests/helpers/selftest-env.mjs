// Shared setup for the self-test runner tests (one copy per test file, so files run in parallel).
import { after } from "node:test";
import assert from "node:assert/strict";

import { installFoundry } from "../../test-support/foundry-mock.mjs";

// Shared Foundry mock (test-support/foundry-mock.mjs) plus what the self-test runner needs.
export const env = installFoundry({
  users: [{ id: "gm1", name: "GM", isGM: true, isActiveGM: true }],
  settings: { "usedtp-logger.consoleLevel": "error", "usedtp-logger.persistInfo": true, "usedtp-logger.persistDebug": false },
  moduleFallback: id => ({ version: id === "mod-a" ? "2.0.0" : "1.0.0", title: id }),
  logger: false
});
export const { uploads, store } = env;
export const whispers = []; export const deleted = [];
export const notes = { get length() { return env.notes.length; }, slice: i => env.notes.slice(i).map(n => n.message) };
export const gm = game.user;
game.settings.settings = new Map();
game.messages = { get: id => ({ delete: async () => deleted.push(`msg:${id}`) }) };
localStorage.getItem = () => null; localStorage.setItem = () => {};
globalThis.Folder = { create: async d => ({ id: "folder1", ...d, delete: async () => {} }) };
export let actorCount = 0;
globalThis.Actor = { create: async d => ({ id: `actor${++actorCount}`, ...d, delete: async () => {} }) };
globalThis.ChatMessage = { implementation: { create: async d => { whispers.push(d); return d; } } };

export const { flush } = await import("../../scripts/core.mjs");
export const selfTest = await import("../../scripts/selftest.mjs");
selfTest.registerSettings();
export const logged = () => uploads.flatMap(u => u.body);

export const kit = () => new selfTest.TestContext("kit");

export const failsWith = async (promise, pattern) => {
  let error = null;
  try { await promise; } catch (err) { error = err; }
  assert.ok(error, "expected a failure");
  assert.match(error.message, pattern);
};

export function mockActor(effects = []) {
  const map = new Map(effects.map(e => [e.id, e]));
  map[Symbol.iterator] = () => Map.prototype.values.call(map);
  let n = 0;
  const actor = {
    effects: map,
    createEmbeddedDocuments: async (type, data) => data.map(d => { const e = { id: `new${++n}`, ...d }; map.set(e.id, e); return e; }),
    deleteEmbeddedDocuments: async (type, ids) => { for (const id of ids) { if (!map.has(id)) throw new Error(`${id} does not exist`); map.delete(id); } }
  };
  return actor;
}

export function mockItem(name, activities) {
  const list = activities.map(a => ({ ...a, used: null, use(usage, dialog, message) { this.used = { usage, dialog, message }; return { message: { id: `card-${a.id}` } }; } }));
  return { name, list, system: { activities: { get: id => list.find(a => a.id === id), [Symbol.iterator]: () => list.values() } } };
}

export function mockButton({ hidden = false, disabled = false } = {}) {
  return { offsetParent: hidden ? null : {}, disabled, clicks: 0, click() { this.clicks++; } };
}

export const SHA = "0123456789abcdef0123456789abcdef01234567";

export const BASE = repo => `https://cdn.jsdelivr.net/gh/usedtp/${repo}@${SHA}/`;

/** Serve branch files by the end of the URL; anything else is a 404. Returns the list of URLs asked for. */

export function fakeBranch(files) {
  const asked = [];
  selfTest.dryRunDeps.fetch = async url => {
    asked.push(String(url));
    const key = Object.keys(files).find(k => String(url).endsWith(k));
    if (!key) return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    const v = files[key];
    return { ok: true, status: 200, json: async () => structuredClone(v), text: async () => String(v) };
  };
  return asked;
}

export function featureSuite(moduleId) {
  selfTest.register(moduleId, async t => {
    await t.step("s0", async () => t.ok(true));
    await t.feature("a", async () => {
      await t.step("a1", async () => t.ok(true));
      await t.step("a2", async () => t.ok(true));
    });
    await t.feature("b", async () => {
      await t.step("b1", async () => t.ok(true));
    });
  });
}

export const names = r => r.steps.map(s => s.name);

export function serveParts(file) {
  const real = globalThis.fetch;
  globalThis.fetch = async url => (file && String(url).includes(`${file.moduleId}-parts.json`))
    ? { ok: true, json: async () => structuredClone(file) } : { ok: false, status: 404 };
  return () => { globalThis.fetch = real; };
}

export const lastParts = (id, from = 0) => uploads.slice(from).filter(u => u.name === `${id}-parts.json`).at(-1)?.body;

export const donePart = (over = {}) => ({ passed: 1, failed: 0, notRun: 0, ms: 5, at: "2026-12-03T00:00:00.000Z", ...over });

export const partsFile = (moduleId, parts, over = {}) => ({ moduleId, runId: "old", version: "1.0.0", sha: null, kind: "installed", tag: null, parts, ...over });

export function abSuite(id) {
  selfTest.register(id, async t => {
    await t.step("s0", async () => t.ok(true));
    await t.feature("a", async () => { await t.step("a1", async () => t.ok(true)); });
    await t.feature("b", async () => { await t.step("b1", async () => t.ok(true)); });
  });
}

export function stepsSuite(id, features = { a: ["a1", "a2", "a3"] }) {
  selfTest.register(id, async t => {
    await t.step("s0", async () => t.ok(true));
    for (const [f, list] of Object.entries(features)) {
      await t.feature(f, async () => { for (const n of list) await t.step(n, async () => t.ok(true)); });
    }
  });
}

// UL-2: step and afterFeature timeouts must not leave timers behind.

export const timers = () => process.getActiveResourcesInfo().filter(r => r === "Timeout").length;

// UL-6: after the split, a logger dry run must still share the installed core.

// The logger batches info entries behind a 30 s flush timer. Flush at the end so Node can exit.
after(async () => { await flush(); });
