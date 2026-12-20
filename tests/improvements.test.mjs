// ci/improvements.mjs: each process change has a target judged after 2 weeks; at most 5 open.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixesByVersion, judge, measure, validate, validMeasure } from "../ci/improvements.mjs";

const change = (id, extra = {}) => ({ id, what: "w", commit: "abc", measure: "fixes", before: 5, target: 3, better: "down", since: "2027-01-01", judge: "2027-01-15", status: "open", ...extra });

test("a valid file passes", () => {
  assert.deepEqual(validate({ repos: ["a/b"], changes: [change("one")] }), []);
});

test("a sixth open change is refused", () => {
  const bad = validate({ repos: ["a/b"], changes: Array.from({ length: 6 }, (_, i) => change(`c${i}`)) });
  assert.match(bad.join("\n"), /6 changes are open; at most 5/);
});

test("a judge date that is not 14 days after since, and an unknown measure, are refused", () => {
  const bad = validate({ repos: ["a/b"], changes: [change("x", { judge: "2027-01-10", measure: "fixes:bad luck" })] }).join("\n");
  assert.match(bad, /judge must be 14 days after since/);
  assert.match(bad, /measure "fixes:bad luck"/);
});

test("validMeasure knows the causes and the test quality kinds", () => {
  assert.equal(validMeasure("fixes:no test checked it"), true);
  assert.equal(validMeasure("quality:handBuilt"), true);
  assert.equal(validMeasure("quality:nothing"), false);
});

test("fixesByVersion lists fix lines under each version heading", () => {
  const log = "# Changelog\n\n## 1.2.0\n- New: a\n- Fix: b (why: no test checked it)\n\n## [1.1.0]\n- **Fix:** c\n";
  assert.deepEqual(fixesByVersion(log), { "1.2.0": ["- Fix: b (why: no test checked it)"], "1.1.0": ["- **Fix:** c"] });
});

const DAY = 86400000, from = Date.parse("2027-01-01"), to = from + 14 * DAY;
const src = {
  releases: [{ repo: "a/b", version: "1.2.0", at: from + DAY }, { repo: "a/b", version: "1.1.0", at: from - DAY }],
  changelogs: { "a/b": "## 1.2.0\n- Fix: x (why: no test checked it)\n- Fix: y (why: written nowhere)\n## 1.1.0\n- Fix: z (why: no test checked it)\n" },
  baselines: { "a/b": { handBuilt: 7 }, "c/d": { handBuilt: 3 } }
};

test("measure counts released fix lines per week in the window, by cause when asked", () => {
  assert.equal(measure("fixes", src, from, to), 1);
  assert.equal(measure("fixes:no test checked it", src, from, to), 0.5);
  assert.equal(measure("releases", src, from, to), 0.5);
  assert.equal(measure("quality:handBuilt", src, from, to), 10);
});

test("judge returns only due open changes, met or missed by their direction", () => {
  const data = { changes: [change("down", { target: 0.6, measure: "fixes:no test checked it" }), change("up", { better: "up", target: 2, measure: "releases" }), change("later", { judge: "2099-01-15" }), change("done", { status: "met" })] };
  const r = judge(data, src, to);
  assert.deepEqual(r.map(x => [x.id, x.value, x.met]), [["down", 0.5, true], ["up", 0.5, false]]);
});
