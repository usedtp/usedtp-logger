// Item 8 (backlog 12; UL-11, UL-14): logger API for modules.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { installFoundry } from "../test-support/foundry-mock.mjs";
import { checkModule } from "../ci/check-module.mjs";

let env;
function setup() {
  env = installFoundry({
    users: [{ id: "gmA", isGM: true }],
    settings: { "usedtp-logger.consoleLevel": "error", "usedtp-logger.persistInfo": false, "usedtp-logger.persistDebug": false },
    logger: false,
    moduleFallback: id => (id.startsWith("mod-") ? { id, title: id, active: true } : undefined)
  });
  core.registerEntryRequest();
}
const core = await import("../scripts/core.mjs");
const entries = () => env.uploads.flatMap(u => u.body);
const settle = () => new Promise(r => setTimeout(r, 5));
let clock = 1_000_000;
const realNow = Date.now;
Date.now = () => clock;
after(async () => { Date.now = realNow; await core.flush(); });
beforeEach(() => { core._reset(); setup(); });

/* ---- guard options (UL-11) ---- */

test("guard: fallback, notify and rethrow options; the old data argument still works", async () => {
  const log = core.register("mod-guard");
  assert.equal(await log.guard("ok", () => 7), 7);
  assert.equal(await log.guard("fb", () => { throw new Error("x"); }, { fallback: [] }).then(v => Array.isArray(v)), true);
  await log.guard("quiet", () => { throw new Error("x"); }, { notify: false });
  await assert.rejects(log.guard("loud", () => { throw new Error("boom"); }, { rethrow: true, notify: false }), /boom/);
  await log.guard("old", () => { throw new Error("x"); }, { tokenId: "t1" });
  await settle();
  const msgs = entries().map(e => e.msg);
  for (const label of ["fb", "quiet", "loud", "old"]) assert.ok(msgs.includes(`${label} failed`), label);
  assert.equal(entries().find(e => e.msg === "old failed").data.tokenId, "t1", "old 3rd-arg data kept");
  assert.equal(env.notes.length, 2, "toasts only for fb and old");
  const withData = await log.guard("d", () => { throw new Error("x"); }, { data: { a: 1 }, notify: false });
  assert.equal(withData, undefined);
  await settle();
  assert.equal(entries().find(e => e.msg === "d failed").data.a, 1);
});

/* ---- rate limit ---- */

test("the same message more than 10 times a minute collapses into one entry with a count", async () => {
  const log = core.register("mod-rate");
  for (let i = 0; i < 15; i++) await log.warn("hot path", { i });
  await core.flush();
  assert.equal(entries().filter(e => e.msg === "hot path").length, 10);
  assert.equal(await log.warn("hot path"), "limited");
  clock += 61_000;
  await log.warn("other");
  await core.flush();
  const summary = entries().find(e => e.repeated);
  assert.ok(summary, "summary written once the minute is over");
  assert.equal(summary.repeated, 6);
  assert.match(summary.msg, /hot path/);
  assert.equal(summary.level, "warn");
  await log.warn("hot path");
  await core.flush();
  assert.equal(entries().filter(e => e.msg === "hot path").length, 11, "a new minute starts fresh");
});

test("reports are never rate limited", async () => {
  const log = core.register("mod-rep");
  for (let i = 0; i < 12; i++) assert.notEqual(await log.report("error", { comment: String(i) }), "limited");
});

/* ---- trace ring ---- */

test("trace keeps recent calls of every level; reports carry 30, errors 10", async () => {
  const log = core.register("mod-trace");
  for (let i = 0; i < 70; i++) await log.debug(`step ${i} ${"x".repeat(300)}`);
  const trace = log.trace();
  assert.equal(trace.length, 50);
  assert.match(trace.at(-1).msg, /^step 69/);
  assert.ok(trace.every(t => t.msg.length <= 160 && t.level === "debug" && t.t));
  await log.error("broke", new Error("x"));
  await log.report("error", { comment: "c" });
  const err = entries().find(e => e.msg === "broke");
  const rep = entries().find(e => e.level === "report");
  assert.equal(err.trace.length, 10);
  assert.equal(rep.trace.length, 30);
  assert.equal(rep.trace.at(-1).msg, "broke", "the error itself is the last traced call");
});

/* ---- forModule and the shipped adapter ---- */

test("forModule registers once and returns the same logger", () => {
  const a = core.forModule("mod-fm", { title: "Mod FM" });
  assert.equal(core.forModule("mod-fm"), a);
  assert.equal(a.title, "Mod FM");
});

test("the adapter template uses the logger when present and falls back honestly when not", async () => {
  const src = readFileSync(new URL("../templates/diag.mjs", import.meta.url), "utf8");
  const dir = mkdtempSync(join(tmpdir(), "diag-"));
  const file = join(dir, "diag.mjs");
  writeFileSync(file, src.replace('"<module-id>"', '"mod-x"'));
  const { log } = await import(pathToFileURL(file).href);
  const real = globalThis.UsedtpLogger;
  try {
    delete globalThis.UsedtpLogger;
    const fb = log();
    assert.equal(await fb.report("error", {}), "not-saved");
    assert.equal(await fb.guard("x", () => { throw new Error("e"); }, { fallback: 3 }), 3);
    assert.deepEqual(fb.trace(), []);
    globalThis.UsedtpLogger = { forModule: core.forModule };
    assert.equal(log(), core.forModule("mod-x"));
  } finally { globalThis.UsedtpLogger = real; }
});

function adopter({ minimum, diag }) {
  const dir = mkdtempSync(join(tmpdir(), "adopt-"));
  mkdirSync(join(dir, "scripts"));
  writeFileSync(join(dir, "scripts/main.mjs"), "");
  if (diag !== undefined) writeFileSync(join(dir, "scripts/diag.mjs"), diag);
  writeFileSync(join(dir, "CHANGELOG.md"), "## 1.0.0\n");
  writeFileSync(join(dir, "module.json"), JSON.stringify({
    id: "my-mod", title: "My Mod", version: "1.0.0", compatibility: { minimum: "14", verified: "14.370" }, esmodules: ["scripts/main.mjs"],
    relationships: { requires: [{ id: "usedtp-logger", type: "module", manifest: "https://x/module.json", compatibility: { minimum } }] }
  }));
  return dir;
}

test("check-module: from logger 1.9.0, scripts/diag.mjs must be the template with only its id and title changed", () => {
  const template = readFileSync(new URL("../templates/diag.mjs", import.meta.url), "utf8");
  const mine = template.replace('"<module-id>"', '"my-mod"').replace('"<Module Title>"', '"My Mod"');
  assert.deepEqual(checkModule(adopter({ minimum: "1.9.0", diag: mine }), { tags: [] }), []);
  const errs = checkModule(adopter({ minimum: "1.9.0", diag: `${mine}\nconst ring = [];\n` }), { tags: [] });
  assert.ok(errs.some(e => /diag\.mjs/.test(e)), errs.join("; "));
  assert.deepEqual(checkModule(adopter({ minimum: "1.6.0", diag: "old adapter" }), { tags: [] }), [], "older adopters are not checked yet");
});
