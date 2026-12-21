// ci/check.mjs: the one command that runs what CI runs. Lint needs network to install eslint, so it is not run here;
// CI runs it on every pull request through the same script.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { check, STEPS, LINT_PACKAGES } from "../ci/check.mjs";

// CI has npm; a Mac with only Foundry's own runtime does not (B118).
const NO_NPM = spawnSync("npm", ["--version"]).error ? "npm is not installed" : false;

const CHECK = fileURLToPath(new URL("../ci/check.mjs", import.meta.url));
const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

/** A small module repo: one script, a test script, module.json and CHANGELOG. */
function repo({ script = "export const a = 1;\n", testCmd = "node -e \"\"", deps } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "usedtp-check-"));
  made.push(dir);
  mkdirSync(join(dir, "scripts"));
  writeFileSync(join(dir, "scripts", "main.mjs"), script);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "m", type: "module", scripts: { test: testCmd }, ...(deps ? { devDependencies: deps } : {}) }));
  writeFileSync(join(dir, "module.json"), JSON.stringify({ id: "m", title: "M", version: "1.0.0", compatibility: { minimum: "14", verified: "14" }, esmodules: ["scripts/main.mjs"] }));
  writeFileSync(join(dir, "CHANGELOG.md"), "# Changelog\n\n## 1.0.0\n- first\n");
  return dir;
}
const NO_LINT = STEPS.filter(s => s !== "lint");

test("a clean repo passes every step but lint", { skip: NO_NPM }, () => {
  assert.deepEqual(check(repo(), NO_LINT).map(r => [r.step, r.ok]), NO_LINT.map(s => [s, true]));
});

test("a syntax error fails the syntax step and names the file", () => {
  const [r] = check(repo({ script: "export const = ;\n" }), ["syntax"]);
  assert.equal(r.ok, false);
  assert.match(r.out, /scripts\/main\.mjs/);
});

test("an import path in scripts/ that names no file fails the syntax step (logger 1.12.0 viewer bug B29)", () => {
  const dir = repo({ script: 'export const load = () => import("./parts/missing.mjs");\nimport { a } from "./here.mjs";\n' });
  writeFileSync(join(dir, "scripts", "here.mjs"), "export const a = 1;\n");
  const [r] = check(dir, ["syntax"]);
  assert.equal(r.ok, false);
  assert.match(r.out, /main\.mjs: import "\.\/parts\/missing\.mjs" names no file/);
  assert.doesNotMatch(r.out, /here\.mjs/, "an import that resolves is not reported");
});

test("failing tests fail the tests step with their output", { skip: NO_NPM }, () => {
  const [r] = check(repo({ testCmd: "node -e \"console.log('FAIL x'); process.exit(1)\"" }), ["tests"]);
  assert.equal(r.ok, false);
  assert.match(r.out, /FAIL x/);
});

test("a repo with dependencies but no node_modules is told to run npm install", () => {
  const [r] = check(repo({ deps: { "usedtp-logger": "github:usedtp/usedtp-logger" } }), ["tests"]);
  assert.equal(r.ok, false);
  assert.match(r.out, /npm install/);
});

test("a module.json problem fails the module step", () => {
  const dir = repo();
  writeFileSync(join(dir, "CHANGELOG.md"), "# Changelog\n");
  const [r] = check(dir, ["module"]);
  assert.equal(r.ok, false);
  assert.match(r.out, /CHANGELOG\.md has no "## 1\.0\.0"/);
});

test("the command prints only problems and one summary line", () => {
  const ok = spawnSync(process.execPath, [CHECK, "--only", "module", "--dir", repo()], { encoding: "utf8" });
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, "ok: module\n");
  const bad = spawnSync(process.execPath, [CHECK, "--only", "syntax", "--dir", repo({ script: "let = ;" })], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /^FAIL syntax\n/);
  assert.match(bad.stdout, /FAILED: syntax\n$/);
});

test("an unknown step is refused", () => {
  const r = spawnSync(process.execPath, [CHECK, "--only", "lnit"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stdout, /unknown step "lnit"/);
});

test("lint versions are pinned, so local and CI lint the same", () => {
  for (const p of LINT_PACKAGES) assert.match(p, /@\d+\.\d+\.\d+$/);
});

test("--only takes several steps at once and refuses an unknown one among them", () => {
  const ok = spawnSync(process.execPath, [CHECK, "--only", "syntax,module", "--dir", repo()], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stdout);
  assert.match(ok.stdout, /^ok: syntax, module$/m);
  const bad = spawnSync(process.execPath, [CHECK, "--only", "syntax,lnit", "--dir", repo()], { encoding: "utf8" });
  assert.equal(bad.status, 2);
  assert.match(bad.stdout, /unknown step "lnit"/);
});
