import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../styles/usedtp-logger.css", import.meta.url), "utf8");
const src = readFileSync(new URL("../scripts/reports-app.mjs", import.meta.url), "utf8");
const lang = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));

function rule(selector) {
  const m = css.match(new RegExp(`${selector.replace(/[.\s]/g, c => `\\${c === " " ? "s+" : c}`)}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : "";
}

test("B29: the viewer's window content scrolls", () => {
  assert.match(rule(".usedtp-logger-viewer .window-content"), /overflow-y:\s*auto/);
});

test("B29: the bar has Export JSON then Export text, and the text file is saved as text/plain", () => {
  assert.ok(lang.USEDTPLOG.viewer.exportText, "lang key viewer.exportText");
  const a = src.indexOf('button(loc("export"), () => this.export())');
  const b = src.indexOf('button(loc("exportText"), () => this.exportText())');
  assert.ok(a > 0 && b > a, `both buttons, JSON first (${a}, ${b})`);
  assert.match(src, /saveDataToFile\(entriesToText\([^)]*\)[^;]*"text\/plain"/);
});

test("B29: opening the viewer draws the loading line and does not wait for the files", async () => {
  assert.ok(lang.USEDTPLOG.viewer.loading, "lang key viewer.loading");
  const node = () => ({ children: [], className: "", textContent: "", append(...c) { this.children.push(...c); }, addEventListener() {} });
  globalThis.document = { createElement: node, createTextNode: t => ({ textContent: t }) };
  globalThis.foundry = { applications: { api: { ApplicationV2: class {} } }, utils: {} };
  globalThis.game = { i18n: { localize: k => k } };
  const { LogViewer } = await import("../scripts/reports-app.mjs");
  const view = new LogViewer();
  view.entries = null;
  const root = await view._renderHTML();
  const texts = [];
  const walk = n => { if (n.textContent) texts.push(n.textContent); (n.children ?? []).forEach(walk); };
  walk(root);
  assert.ok(texts.includes("USEDTPLOG.viewer.loading"), `loading line in ${JSON.stringify(texts)}`);
  const body = src.slice(src.indexOf("_prepareContext()"), src.indexOf("filtered()"));
  assert.doesNotMatch(body, /await\s+this\.load/, "_prepareContext must not wait for the files");
});
