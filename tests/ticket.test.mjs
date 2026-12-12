// "Copy as bug ticket" (feature list #7): the text a log entry becomes. ticket.mjs is pure: no Foundry needed.
import { test } from "node:test";
import assert from "node:assert/strict";

import { ticketText } from "../scripts/ticket.mjs";

const err = { name: "TypeError", message: "x is undefined", stack: "TypeError: x is undefined\n    at a (modules/mod-a/scripts/a.mjs:3:1)" };
const base = {
  id: "abc123", t: "2026-12-11T22:10:00.000Z", level: "error", module: "mod-a", moduleTitle: "Mod A", msg: "light failed",
  user: "GM", gm: true, scene: "scene1", _file: "usedtp-logs/mod-a/2026-12-11/221000-001-x.json",
  versions: { module: "1.4.0", foundry: "14.370", system: "dnd5e 6.1.2", logger: "1.13.0" },
  data: { error: err, tokenId: "t1" },
  trace: [{ t: "x", level: "info", msg: "cast" }, { t: "x", level: "debug", msg: "picked torch" }, { t: "x", level: "error", msg: "light failed" }]
};

test("the ticket names the module, its version and the message, and lists every version", () => {
  const text = ticketText(base);
  assert.match(text, /^## Mod A 1\.4\.0: light failed$/m);
  for (const line of ["- Module: mod-a 1.4.0", "- Foundry: 14.370", "- System: dnd5e 6.1.2", "- usedtp Logger: 1.13.0", "- User: GM (GM)", "- Scene: scene1"]) assert.ok(text.includes(line), line);
  assert.ok(text.includes("- Log entry: abc123 in usedtp-logs/mod-a/2026-12-11/221000-001-x.json"));
});

test("steps come from the trace, oldest first, without the entry's own call twice, then the failure", () => {
  const text = ticketText(base);
  assert.match(text, /1\. info: cast\n2\. debug: picked torch\n3\. Then: light failed/);
  assert.doesNotMatch(text, /3\. error: light failed/);
  assert.match(ticketText({ ...base, trace: undefined }), /1\. \(Not recorded/);
});

test("the error's stack goes in its own block and the rest of the data as JSON without the error", () => {
  const text = ticketText(base);
  assert.match(text, /\*\*Error\*\*\n\n```\nTypeError: x is undefined\n {4}at a/);
  assert.match(text, /\*\*Data\*\*\n\n```json\n\{\n {2}"tokenId": "t1"\n\}\n```/);
  assert.doesNotMatch(text.split("**Data**")[1], /stack/);
});

test("a person's report leads with their comment and says it was a report; a mark is shown", () => {
  const text = ticketText({ ...base, level: "report", category: "unclear", msg: "Unclear report", comment: "the torch lit twice", data: undefined }, { s: "fixed", v: "1.4.1" });
  assert.match(text, /^## Mod A 1\.4\.0: the torch lit twice$/m);
  assert.match(text, /Unclear report \(a person\): Unclear report/);
  assert.match(text, /Comment: the torch lit twice/);
  assert.match(text, /Marked: fixed in 1\.4\.1/);
  assert.doesNotMatch(text, /\*\*Data\*\*/);
});

test("large data is cut, and a fence inside the data cannot close the block", () => {
  const text = ticketText({ ...base, data: { big: "y".repeat(5000), note: "```" } });
  assert.match(text, /\.\.\. \(cut, \d+ characters in all\)/);
  assert.equal((text.match(/^```/gm) ?? []).length % 2, 0, "fences pair up");
});

test("an entry with missing fields still makes a ticket", () => {
  const text = ticketText({ level: "warn", msg: "odd" });
  assert.match(text, /^## \?: odd$/m);
  assert.match(text, /- Foundry: \?/);
});
