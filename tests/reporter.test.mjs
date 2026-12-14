// The failures-only reporter: one run must say where each failure is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import onlyFailures, { MAX_SHOWN } from "../test-support/only-failures.mjs";

// Not URL.pathname: that keeps %20 for a space in the folder name.
const here = fileURLToPath(import.meta.url);

/** What node:test hands a reporter for a failed test whose body raised err. */
const failed = (name, err, line = 1) => ({ type: "test:fail", data: { name, file: here, line, details: { type: "test", error: { code: "ERR_TEST_FAILURE", cause: err } } } });
const passed = name => ({ type: "test:pass", data: { name, file: here, details: { type: "test" } } });

async function run(events) {
  async function* source() { yield* events; }
  let out = "";
  for await (const chunk of onlyFailures(source())) out += chunk;
  return out;
}

const lineOf = err => Number(err.stack.split("\n")[1].match(/:(\d+):\d+\)?$/)[1]);
const caught = fn => { try { fn(); } catch (err) { return err; } throw new Error("did not throw"); };

test("a failed assert names the file and line of the check, not of the test", async () => {
  const err = caught(() => assert.equal(1, 2)), checkLine = lineOf(new Error()); // both on this line
  const out = await run([failed("adds up", err, 3)]);
  assert.match(out, new RegExp(`^FAIL tests/reporter\\.test\\.mjs:${checkLine} adds up\\n`));
  assert.match(out, /1 !== 2/);
  assert.doesNotMatch(out, /\n\s+at /, "an assert needs no stack");
});

test("a thrown error shows its type, message and first 3 stack lines outside Node", async () => {
  const deep = () => { throw new TypeError("no such token"); };
  const mid = () => deep(); const top = () => mid(); const outer = () => top();
  const out = await run([failed("moves a token", caught(outer), 7)]);
  const lines = out.trim().split("\n");
  assert.equal(lines[0], "FAIL tests/reporter.test.mjs:7 moves a token");
  assert.equal(lines[1], "  TypeError: no such token");
  const stack = lines.filter(l => l.startsWith("    at "));
  assert.equal(stack.length, 3);
  assert.match(stack[0], /deep \(tests\/reporter\.test\.mjs:\d+:\d+\)/);
  assert.ok(stack.every(l => !l.includes("node:")), "no Node internals");
});

test(`after ${MAX_SHOWN} failures the rest are counted, not printed`, async () => {
  const many = Array.from({ length: MAX_SHOWN + 5 }, (_, i) => failed(`case ${i}`, new Error(`bad ${i}`)));
  const out = await run([passed("fine"), ...many]);
  assert.equal(out.match(/^FAIL /gm).length, MAX_SHOWN);
  assert.ok(out.endsWith(`FAILED: 1 passed, ${MAX_SHOWN + 5} failed (first ${MAX_SHOWN} shown)\n`));
});

test("a passing run prints one line, and suites are not counted as tests", async () => {
  const suite = { type: "test:pass", data: { name: "group", details: { type: "suite" } } };
  assert.equal(await run([passed("a"), passed("b"), suite]), "ok: 2 passed, 0 failed\n");
});

test("a long message is cut so a big diff does not flood the output", async () => {
  const err = new Error(Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n"));
  const out = await run([failed("diff", err)]);
  assert.match(out, /\.\.\. 28 more lines/);
  assert.doesNotMatch(out, /line 39/);
});
