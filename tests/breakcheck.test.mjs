// ci/breakcheck.mjs: changed lines are broken on purpose and a test must notice; a fix's test must fail before it.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { addsFix, background, breakLine, breaks, changedLines, fixCheck, missedBody, parseMissed, result, shuffle, testsFor, untaggedFixes, verdict } from "../ci/breakcheck.mjs";

const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const git = (dir, ...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });

/** A git repo with a base commit and a pull request commit on top. */
function repo(baseFiles, prFiles) {
  const dir = mkdtempSync(join(tmpdir(), "usedtp-breaks-"));
  made.push(dir);
  const put = files => { for (const [p, s] of Object.entries(files)) { mkdirSync(join(dir, p, ".."), { recursive: true }); writeFileSync(join(dir, p), s); } };
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.invalid"); git(dir, "config", "user.name", "test");
  put(baseFiles); git(dir, "add", "."); git(dir, "commit", "-qm", "base"); git(dir, "branch", "base");
  put(prFiles); git(dir, "add", "."); git(dir, "commit", "-qm", "pr");
  return dir;
}

const ADD = "export function add(a, b) {\n  return a + b;\n}\n";
const ADD_CHECKED = 'import { test } from "node:test";\nimport assert from "node:assert";\nimport { add } from "../scripts/add.mjs";\ntest("add", () => assert.equal(add(2, 3), 5));\n';
const ADD_UNCHECKED = 'import { test } from "node:test";\nimport { add } from "../scripts/add.mjs";\ntest("add runs", () => { add(2, 3); });\n';

test("breakLine flips a comparison, empties a return and skips braces, comments and logging", () => {
  assert.equal(breakLine("  if (a === b) go();"), "  if (a !== b) go();");
  assert.equal(breakLine("  return a + b;"), "  return undefined;");
  assert.equal(breakLine("  }"), null);
  assert.equal(breakLine("  // note"), null);
  assert.equal(breakLine("  log().debug(\"x\");"), null);
  assert.equal(breakLine("  await save(doc);"), "//   await save(doc);");
});

test("changedLines lists added lines in scripts/ only, and leaves out self-test and diag files", () => {
  const diff = [
    "+++ b/scripts/a.mjs", "@@ -1,0 +3,2 @@", "+x", "+y",
    "+++ b/scripts/selftest.mjs", "@@ -1 +1 @@", "+z",
    "+++ b/scripts/diag.mjs", "@@ -1 +1 @@", "+z",
    "+++ b/tests/a.test.mjs", "@@ -1 +1 @@", "+z"
  ].join("\n");
  assert.deepEqual(changedLines(diff), [{ file: "scripts/a.mjs", line: 3 }, { file: "scripts/a.mjs", line: 4 }]);
});

test("testsFor picks the test files that name the script, or every test file when none does", () => {
  const tests = [{ file: "tests/a.test.mjs", text: 'import "../scripts/add.mjs";' }, { file: "tests/b.test.mjs", text: "loadModule()" }];
  assert.deepEqual(testsFor("scripts/add.mjs", tests), ["tests/a.test.mjs"]);
  assert.deepEqual(testsFor("scripts/other.mjs", tests), ["tests/a.test.mjs", "tests/b.test.mjs"]);
});

test("shuffle gives the same order for the same seed and keeps every item", () => {
  const a = shuffle([1, 2, 3, 4, 5, 6], "abc");
  assert.deepEqual(a, shuffle([1, 2, 3, 4, 5, 6], "abc"));
  assert.deepEqual([...a].sort(), [1, 2, 3, 4, 5, 6]);
});

test("verdict passes with no breaks or 9 in 10 caught, and fails below that", () => {
  assert.equal(verdict([]).ok, true);
  assert.equal(verdict(Array.from({ length: 10 }, (_, i) => ({ caught: i > 0 }))).ok, true);
  assert.equal(verdict(Array.from({ length: 10 }, (_, i) => ({ caught: i > 1 }))).ok, false);
});

test("addsFix finds an added fix line and ignores other added lines", () => {
  assert.equal(addsFix("+- Fix: the bar redraws"), true);
  assert.equal(addsFix("+- **Fix:** the bar redraws"), true);
  assert.equal(addsFix("+- New: a button\n- Fix: old line"), false);
});

test("a changed line that a test checks is caught", async () => {
  const dir = repo({ "scripts/add.mjs": "export function add(a, b) {\n  return 0;\n}\n" }, { "scripts/add.mjs": ADD, "tests/add.test.mjs": ADD_CHECKED });
  const { results } = await breaks(dir, "base", Date.now() + 60000, 20, "seed");
  assert.deepEqual(results.map(r => [r.line, r.caught]), [[2, true]]);
});

test("a changed line that a test runs but never checks is not caught", async () => {
  const dir = repo({ "scripts/add.mjs": "export function add(a, b) {\n  return 0;\n}\n" }, { "scripts/add.mjs": ADD, "tests/add.test.mjs": ADD_UNCHECKED });
  const { results } = await breaks(dir, "base", Date.now() + 60000, 20, "seed");
  assert.deepEqual(results.map(r => [r.line, r.caught]), [[2, false]]);
});

test("no break is made once the time is up", async () => {
  const dir = repo({ "scripts/add.mjs": "export function add(a, b) {\n  return 0;\n}\n" }, { "scripts/add.mjs": ADD, "tests/add.test.mjs": ADD_CHECKED });
  const { reachable, results } = await breaks(dir, "base", Date.now() - 1, 20, "seed");
  assert.equal(reachable, 1);
  assert.deepEqual(results, []);
});

test("a break still being tested when the time is up is left out, not counted as missed", async () => {
  const slow = `import { test } from "node:test";\nimport { add } from "../scripts/add.mjs";\ntest("slow", async () => { add(1, 2); await new Promise(r => ${"setTime" + "out"}(r, 3000)); });\n`;
  const dir = repo({ "scripts/add.mjs": "export function add(a, b) {\n  return 0;\n}\n" }, { "scripts/add.mjs": ADD, "tests/add.test.mjs": slow });
  const { results } = await breaks(dir, "base", Date.now() + 800, 20, "seed");
  assert.deepEqual(results, []);
});

test("a fix whose new test fails on the code before the fix passes the fix check", async () => {
  const dir = repo(
    { "scripts/add.mjs": "export function add(a, b) {\n  return a - b;\n}\n", "CHANGELOG.md": "# Changelog\n" },
    { "scripts/add.mjs": ADD, "tests/add.test.mjs": ADD_CHECKED, "CHANGELOG.md": "# Changelog\n- Fix: add adds (why: no test checked it)\n" });
  assert.deepEqual(await fixCheck(dir, "base"), { applies: true, ok: true, failsBefore: ["tests/add.test.mjs"] });
});

test("a fix whose test also passes on the code before the fix fails the fix check", async () => {
  const dir = repo(
    { "scripts/add.mjs": ADD, "CHANGELOG.md": "# Changelog\n" },
    { "tests/add.test.mjs": ADD_CHECKED, "CHANGELOG.md": "# Changelog\n- Fix: add adds (why: no test checked it)\n" });
  const r = await fixCheck(dir, "base");
  assert.equal(r.ok, false);
  assert.match(r.why, /fails on the code before the fix/);
});

test("a fix with no added or changed test fails the fix check", async () => {
  const dir = repo({ "scripts/add.mjs": "export function add(a, b) {\n  return a - b;\n}\n", "CHANGELOG.md": "# Changelog\n" },
    { "scripts/add.mjs": ADD, "CHANGELOG.md": "# Changelog\n- Fix: add adds (why: no test checked it)\n" });
  assert.equal((await fixCheck(dir, "base")).ok, false);
});

test("a pull request with no fix line skips the fix check", async () => {
  const dir = repo({ "scripts/add.mjs": ADD, "CHANGELOG.md": "# Changelog\n" }, { "CHANGELOG.md": "# Changelog\n- New: a button\n" });
  assert.deepEqual(await fixCheck(dir, "base"), { applies: false });
});

test("a fix line with no cause, or a cause not on the list, is named", () => {
  assert.deepEqual(untaggedFixes("+- Fix: a (why: no test checked it)\n+- Fix: b\n+- Fix: c (why: bad luck)"), ["- Fix: b", "- Fix: c (why: bad luck)"]);
});

test("a fix with no cause fails the fix check before any test runs", async () => {
  const dir = repo({ "scripts/add.mjs": ADD, "CHANGELOG.md": "# Changelog\n" }, { "tests/add.test.mjs": ADD_CHECKED, "CHANGELOG.md": "# Changelog\n- Fix: add adds\n" });
  const r = await fixCheck(dir, "base");
  assert.equal(r.ok, false);
  assert.match(r.why, /why:/);
});

test("the nightly issue body lists missed breaks that parseMissed reads back", () => {
  const body = missedBody([{ file: "scripts/a.mjs", line: 3, was: "  return `x`;", caught: false }, { file: "scripts/b.mjs", line: 1, was: "go();", caught: true }]);
  assert.deepEqual(parseMissed(body), [{ file: "scripts/a.mjs", line: 3, was: "return 'x';" }]);
});

test("a line the nightly job listed, in a changed file, must be caught even when 9 in 10 others are", async () => {
  const base = { "scripts/add.mjs": "export function add(a, b) {\n  return a + b;\n}\nexport function sub(a, b) {\n  return a - b;\n}\n" };
  const pr = { "scripts/add.mjs": base["scripts/add.mjs"] + "// touched\n", "tests/add.test.mjs": ADD_CHECKED };
  const dir = repo(base, pr);
  const { results } = await breaks(dir, "base", Date.now() + 60000, 20, "seed", [{ file: "scripts/add.mjs", line: 5, was: "return a - b;" }]);
  assert.deepEqual(results.map(r => [r.line, r.must, r.caught]), [[5, true, false]]);
  assert.equal(verdict(results).ok, false);
});

test("verdict fails when a must-catch line is missed, whatever the share caught", () => {
  const r = [...Array.from({ length: 19 }, () => ({ caught: true })), { caught: false, must: true }];
  assert.equal(verdict(r).ok, false);
});

test("beside the tests: the background run writes its result and --result passes it on", async () => {
  const dir = repo({ "scripts/add.mjs": "export const x = 1;\n", "tests/add.test.mjs": ADD_CHECKED }, { "scripts/add.mjs": ADD });
  const state = join(dir, ".state");
  await background(dir, "base", state, { seed: "s" });
  const r = await result(state);
  assert.equal(r.code, 0);
  assert.match(r.lines[0], /^Break check: 1 of 1 breaks caught/);
});

test("beside the tests: told to stop before it starts, it makes no break, and an untested break still fails", async () => {
  const caught = repo({ "scripts/add.mjs": "export const x = 1;\n", "tests/add.test.mjs": ADD_UNCHECKED }, { "scripts/add.mjs": ADD });
  const state = join(caught, ".state");
  mkdirSync(state); writeFileSync(join(state, "stop"), "");
  await background(caught, "base", state, { seed: "s" });
  assert.match((await result(state)).lines[0], /^Break check: 0 of 0 breaks caught/);
  const missed = join(caught, ".state2");
  await background(caught, "base", missed, { seed: "s" });
  assert.equal((await result(missed)).code, 1, "a break no test notices fails when there was time to make it");
});

test("--result with no background run fails and says so", async () => {
  const r = await result(join(mkdtempSync(join(tmpdir(), "usedtp-breaks-")), "none"), { wait: 0 });
  assert.equal(r.code, 1);
  assert.match(r.lines[0], /no result/);
});

test("a deadline given as a function stops the breaks the moment it turns true", async () => {
  const dir = repo({ "scripts/add.mjs": "export const x = 1;\n", "tests/add.test.mjs": ADD_CHECKED }, { "scripts/add.mjs": ADD });
  let calls = 0;
  const { results } = await breaks(dir, "base", () => ++calls > 1, 20, "s");
  assert.deepEqual(results, [], "the break being tested when time ran out is left out");
});
