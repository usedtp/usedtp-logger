// node:test reporter that prints only failures and one summary line.
// Use: node --test --test-reporter=./test-support/only-failures.mjs tests/*.test.mjs
// Each failure: "FAIL <file>:<line> <test name>", the message, and where it happened:
//   a failed assert names the line of the check; a thrown error adds its first 3 stack lines outside Node.
// After MAX_SHOWN failures the rest are only counted, so one broken setup does not flood the output.
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_SHOWN = 10;
const MAX_MESSAGE_LINES = 12;

const short = file => {
  const path = file.startsWith("file://") ? fileURLToPath(file) : file;
  const rel = relative(process.cwd(), path);
  return rel.startsWith("..") ? path : rel;
};

/** Stack frames outside Node's internals, as "where (file:line)" with the file made relative. */
export function frames(stack) {
  return String(stack ?? "").split("\n")
    .filter(l => /^\s+at /.test(l) && !/\(node:|at node:|\bnode:internal\b/.test(l))
    .map(l => l.trim().replace(/^at /, "").replace(/(file:\/\/[^\s)]+|\/[^\s):]+)(?=:\d+)/, m => short(m)));
}

/** "file:line" of the first frame, or null. */
const place = frame => (frame?.match(/\(?([^\s(]+:\d+):\d+\)?$/) ?? [])[1] ?? null;

/** The lines printed for one failure. */
export function describe(data) {
  const err = data.details?.error;
  const cause = err?.cause ?? err;
  const own = frames(cause?.stack);
  const assertion = cause?.code === "ERR_ASSERTION";
  const where = (assertion && place(own[0])) || (data.file ? `${short(data.file)}:${data.line ?? "?"}` : "");
  const text = String(cause?.message ?? cause).replace(/\s+$/, "");
  const raw = (!assertion && cause?.name && cause.name !== "Error" ? `${cause.name}: ${text}` : text).split("\n");
  const msg = raw.length > MAX_MESSAGE_LINES ? [...raw.slice(0, MAX_MESSAGE_LINES), `... ${raw.length - MAX_MESSAGE_LINES} more lines`] : raw;
  const lines = [`FAIL ${where ? where + " " : ""}${data.name}`, ...msg.map(l => `  ${l}`)];
  if (!assertion) lines.push(...own.slice(0, 3).map(f => `    at ${f}`));
  return lines.join("\n") + "\n";
}

export default async function* onlyFailures(source) {
  let pass = 0, fail = 0, skip = 0;
  for await (const { type, data } of source) {
    if (type === "test:pass" && data.details?.type !== "suite") { if (data.skip || data.todo) skip++; else pass++; }
    if (type === "test:fail" && data.details?.type !== "suite") {
      fail++;
      if (fail <= MAX_SHOWN) yield describe(data);
    }
  }
  const hidden = fail > MAX_SHOWN ? ` (first ${MAX_SHOWN} shown)` : "";
  yield `${fail ? "FAILED" : "ok"}: ${pass} passed, ${fail} failed${hidden}${skip ? `, ${skip} skipped` : ""}\n`;
}
