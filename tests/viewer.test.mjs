// The log viewer, tested by what it draws and does (UL-13), not by its source text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../styles/usedtp-logger.css", import.meta.url), "utf8");
const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));

function rule(selector) {
  const m = css.match(new RegExp(`${selector.replace(/[.\s]/g, c => `\\${c === " " ? "s+" : c}`)}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : "";
}

// A small DOM: enough for the viewer's el(), button() and checkbox.
const node = tag => ({
  tag, children: [], className: "", textContent: "", listeners: {}, type: "", disabled: false, value: "", checked: false, selected: false,
  append(...c) { this.children.push(...c); }, addEventListener(ev, fn) { this.listeners[ev] = fn; }
});
globalThis.document = { createElement: node, createTextNode: t => ({ textContent: t }) };
const saved = [];
globalThis.foundry = { applications: { api: { ApplicationV2: class { render() { this.rendered = (this.rendered ?? 0) + 1; } } } }, utils: { saveDataToFile: (...a) => saved.push(a) } };
const copied = [], notices = [];
globalThis.game = { i18n: { localize: k => k, format: k => k }, messages: { get: () => null }, clipboard: { copyPlainText: async t => { copied.push(t); } } };
globalThis.ui = { notifications: { info: m => notices.push(m), error: m => notices.push(m) } };
const { LogViewer } = await import("../scripts/reports-app.mjs");

const all = (n, out = []) => { out.push(n); (n.children ?? []).forEach(c => all(c, out)); return out; };
const texts = root => all(root).map(n => n.textContent).filter(Boolean);
const buttons = root => all(root).filter(n => n.tag === "button");
const entry = (i, over = {}) => ({ id: `e${i}`, t: `2026-12-11T00:00:${String(i % 60).padStart(2, "0")}Z`, level: "error", module: "mod-a", msg: `m${i}`, ...over });

test("the window content scrolls", () => {
  assert.match(rule(".usedtp-logger-viewer .window-content"), /overflow-y:\s*auto/);
});

test("opening the viewer draws the loading line before any file is read", async () => {
  const view = new LogViewer();
  let reads = 0;
  view.load = () => { reads++; return new Promise(() => {}); };
  await view._prepareContext();
  const root = await view._renderHTML();
  assert.ok(texts(root).includes("USEDTPLOG.viewer.loading"));
  assert.equal(reads, 1, "loading started, not awaited");
});

test("the bar has Refresh, Export JSON, Export text then Session digest; Export text saves plain text of the shown entries", async () => {
  for (const k of ["export", "exportText", "loading", "loadOlder", "showing"]) assert.ok(lang.USEDTPLOG.viewer[k], `lang key viewer.${k}`);
  const view = new LogViewer();
  view.entries = [entry(1), entry(2, { level: "info" })];
  const root = await view._renderHTML();
  const labels = buttons(root.children[0]).map(b => b.textContent);
  assert.deepEqual(labels, ["USEDTPLOG.viewer.refresh", "USEDTPLOG.viewer.export", "USEDTPLOG.viewer.exportText", "USEDTPLOG.viewer.digest"]);
  buttons(root.children[0])[2].listeners.click();
  const [text, type] = saved.at(-1);
  assert.equal(type, "text/plain");
  assert.match(text, /m1/);
  assert.doesNotMatch(text, /m2/, "only the shown entries (problems hides info)");
});

test("more than 300 entries: the viewer says how many it shows; older days get a Load older button", async () => {
  const view = new LogViewer();
  view.entries = Array.from({ length: 320 }, (_, i) => entry(i));
  view.older = true;
  const root = await view._renderHTML();
  assert.equal(all(root).filter(n => /ul-card/.test(n.className)).length, 300);
  assert.ok(texts(root).includes("USEDTPLOG.viewer.showing"), texts(root).slice(-3).join(" | "));
  const older = buttons(root).find(b => b.textContent === "USEDTPLOG.viewer.loadOlder");
  assert.ok(older, "Load older shown");
  view.days = 7;
  await older.listeners.click();
  assert.equal(view.days, null, "Load older reads every day");
  assert.equal(view.entries, null, "and reloads");
  view.older = false;
  view.entries = [entry(1)];
  assert.ok(!buttons(await view._renderHTML()).some(b => b.textContent === "USEDTPLOG.viewer.loadOlder"), "no older days: no button");
});

test("every card has Copy as bug ticket; it copies the entry as a ticket and says so", async () => {
  for (const k of ["copyTicket", "ticketCopied", "ticketFailed", "digest"]) assert.ok(lang.USEDTPLOG.viewer[k], `lang key viewer.${k}`);
  const view = new LogViewer();
  view.entries = [entry(1, { versions: { module: "2.0.0", foundry: "14.370" } })];
  const root = await view._renderHTML();
  const copy = buttons(root).filter(b => b.textContent === "USEDTPLOG.viewer.copyTicket");
  assert.equal(copy.length, 1);
  await copy[0].listeners.click();
  assert.match(copied.at(-1), /^## mod-a 2\.0\.0: m1/);
  assert.match(copied.at(-1), /Foundry: 14\.370/);
  assert.equal(notices.at(-1), "USEDTPLOG.viewer.ticketCopied");
});
