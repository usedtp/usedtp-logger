import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkModule } from "../ci/check-module.mjs";

function repo({ manifest = {}, changelog = "# Changelog\n\n## 1.2.0\n- x\n", files = ["scripts/main.mjs", "lang/en.json", "styles/a.css"] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cm-"));
  for (const f of files) { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), ""); }
  const base = {
    id: "my-mod", title: "My Mod", version: "1.2.0",
    compatibility: { minimum: "14", verified: "14.370" },
    esmodules: ["scripts/main.mjs"], styles: ["styles/a.css"],
    languages: [{ lang: "en", name: "English", path: "lang/en.json" }],
    relationships: { requires: [{ id: "usedtp-logger", type: "module", manifest: "https://x/module.json", compatibility: { minimum: "1.6.0" } }] }
  };
  writeFileSync(join(dir, "module.json"), JSON.stringify({ ...base, ...manifest }));
  if (changelog !== null) writeFileSync(join(dir, "CHANGELOG.md"), changelog);
  return dir;
}

test("a correct module passes", () => {
  assert.deepEqual(checkModule(repo(), { tags: ["1.1.0", "1.0.0"] }), []);
});

test("bad id, version and missing compatibility are reported", () => {
  const errs = checkModule(repo({ manifest: { id: "My Mod", version: "1.2", compatibility: {} } }), { tags: [] });
  assert.ok(errs.some(e => /id/.test(e)), errs.join("; "));
  assert.ok(errs.some(e => /version/.test(e)), errs.join("; "));
  assert.ok(errs.some(e => /compatibility.minimum/.test(e)), errs.join("; "));
  assert.ok(errs.some(e => /compatibility.verified/.test(e)), errs.join("; "));
});

test("a listed file that does not exist is reported", () => {
  const errs = checkModule(repo({ files: ["scripts/main.mjs"] }), { tags: [] });
  assert.ok(errs.some(e => /styles\/a.css/.test(e)), errs.join("; "));
  assert.ok(errs.some(e => /lang\/en.json/.test(e)), errs.join("; "));
});

test("a required module needs an id and a manifest", () => {
  const errs = checkModule(repo({ manifest: { relationships: { requires: [{ type: "module" }] } } }), { tags: [] });
  assert.ok(errs.some(e => /requires\[0\]\.id/.test(e)), errs.join("; "));
  assert.ok(errs.some(e => /requires\[0\]\.manifest/.test(e)), errs.join("; "));
});

test("the version needs a CHANGELOG heading", () => {
  const errs = checkModule(repo({ changelog: "# Changelog\n\n## 1.1.0\n- old\n" }), { tags: [] });
  assert.ok(errs.some(e => /CHANGELOG.md has no "## 1.2.0"/.test(e)), errs.join("; "));
  assert.ok(checkModule(repo({ changelog: null }), { tags: [] }).some(e => /CHANGELOG.md/.test(e)));
});

test("the version may not be below the newest tag", () => {
  const errs = checkModule(repo(), { tags: ["1.10.0", "1.2.0"] });
  assert.ok(errs.some(e => /below the newest release 1.10.0/.test(e)), errs.join("; "));
  assert.deepEqual(checkModule(repo(), { tags: ["1.2.0"] }), [], "equal to the newest tag is fine (no release)");
});

test("a Keep a Changelog heading counts", () => {
  assert.deepEqual(checkModule(repo({ changelog: "# Changelog\n\n## [1.2.0] - 2026-11-29\n### Fixed\n" }), { tags: [] }), []);
});

// Item 9 (UL-12): the logger minimum must cover every logger API the module calls.
function withScript(code, minimum) {
  const dir = repo({ manifest: { relationships: { requires: [{ id: "usedtp-logger", type: "module", manifest: "https://x/module.json", compatibility: { minimum } }] } } });
  mkdirSync(join(dir, "scripts/sub"), { recursive: true });
  writeFileSync(join(dir, "scripts/sub/selftest.mjs"), code);
  return dir;
}

test("a logger API newer than the required minimum fails, naming the minimum to set", () => {
  const errs = checkModule(withScript("export function dryRunSetup() {}\nawait t.feature(\"a\", f);\nt.notRun('x');\nUsedtpLogger.gm.request(id, 'n', d);", "1.0.0"), { tags: [] });
  assert.equal(errs.length, 1, errs.join("; "));
  assert.match(errs[0], /minimum to 1\.8\.0/);
  assert.match(errs[0], /UsedtpLogger\.gm\.register\/request \(1\.8\.0\)/);
  assert.deepEqual(checkModule(withScript("UsedtpLogger.gm.request(id, 'n', d);", "1.8.0"), { tags: [] }), []);
  assert.match(checkModule(withScript("if (UsedtpLogger.selfTest.isSandbox(scene)) return;", "1.8.0"), { tags: [] })[0], /1\.8\.1/);
  assert.match(checkModule(withScript("await log().guard('x', fn, { fallback: [] });", "1.8.1"), { tags: [] })[0], /1\.9\.0/);
});

test("a module that does not require the logger is not checked for logger APIs", () => {
  const dir = repo({ manifest: { relationships: {} } });
  writeFileSync(join(dir, "scripts/main.mjs"), "UsedtpLogger.forModule('x');");
  assert.deepEqual(checkModule(dir, { tags: [] }), []);
});
