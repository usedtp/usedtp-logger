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

test("B29: the viewer has a text export button with its own label, next to Export JSON", () => {
  assert.ok(lang.USEDTPLOG.viewer.exportText, "lang key viewer.exportText");
  assert.match(src, /loc\("exportText"\)/);
  assert.match(src, /exportText\(\)/);
  assert.match(src, /text\/plain/);
});

test("B29: the viewer shows a loading line at once instead of a blank window while it reads files", () => {
  assert.ok(lang.USEDTPLOG.viewer.loading, "lang key viewer.loading");
  assert.match(src, /loc\("loading"\)/);
  assert.doesNotMatch(src, /async _prepareContext\(\) \{\s*if \(!this\.entries\) await this\.load\(\)/, "render must not wait for the load");
});
