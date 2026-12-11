// node:test reporter that prints only failures and one summary line.
// Use: node --test --test-reporter=./test-support/only-failures.mjs tests/*.test.mjs
export default async function* onlyFailures(source) {
  let pass = 0, fail = 0, skip = 0;
  for await (const { type, data } of source) {
    if (type === "test:pass" && data.details?.type !== "suite") { if (data.skip || data.todo) skip++; else pass++; }
    if (type === "test:fail" && data.details?.type !== "suite") {
      fail++;
      const err = data.details?.error;
      const cause = err?.cause ?? err;
      yield `FAIL ${data.file ? data.file.split("/").pop() + ": " : ""}${data.name}\n  ${String(cause?.message ?? cause).split("\n").join("\n  ")}\n`;
    }
  }
  yield `${fail ? "FAILED" : "ok"}: ${pass} passed, ${fail} failed${skip ? `, ${skip} skipped` : ""}\n`;
}
