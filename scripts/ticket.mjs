/*
 * "Copy as bug ticket": one log entry as Markdown, ready to paste into a GitHub issue or a build session.
 * Pure: reads only the entry and its status.
 */

const STACK_LINES = 8;
const DATA_MAX = 3000;
const fence = (lang, text) => `\`\`\`${lang}\n${String(text).replace(/```/g, "'''")}\n\`\`\``;

/** What kind of entry this is, in words. */
function kindLabel(e) {
  if (e.level === "report") return e.category === "unclear" ? "Unclear report (a person)" : "Error report (a person)";
  if (e.category === "unclear-auto") return "Unclear (logged by the module)";
  return String(e.level ?? "entry").replace(/^./, c => c.toUpperCase());
}

/** The first Error in the entry's data, or null. */
function errorOf(data) {
  const err = data?.error;
  return err && typeof err === "object" && (err.message || err.stack) ? err : null;
}

/** Markdown bug ticket for a log entry. status: { s, v } when the entry was marked. */
export function ticketText(e, status = null) {
  const title = e.moduleTitle ?? e.module ?? "?";
  const v = e.versions ?? {};
  const headline = String(e.level === "report" && e.comment ? e.comment : e.msg ?? "").split("\n")[0].slice(0, 100);
  const lines = [`## ${title} ${v.module ?? ""}: ${headline}`.replace(/\s+:/, ":"), ""];

  lines.push("**What happened**", "");
  lines.push(`${kindLabel(e)}: ${e.msg ?? ""}`);
  if (e.comment) lines.push("", `Comment: ${e.comment}`);
  if (status?.s) lines.push("", `Marked: ${status.s === "fixed" ? `fixed${status.v ? ` in ${status.v}` : ""}` : "won't fix"}`);

  const trace = (Array.isArray(e.trace) ? e.trace : []).filter(r => r && r.msg !== undefined);
  if (trace.length && trace.at(-1).msg === e.msg) trace.pop();
  lines.push("", "**Steps to reproduce**", "");
  if (trace.length) {
    lines.push("The module's last calls before this, oldest first:");
    trace.forEach((r, i) => lines.push(`${i + 1}. ${r.level ?? "?"}: ${r.msg}`));
    lines.push(`${trace.length + 1}. Then: ${e.msg ?? ""}`);
  } else lines.push("1. (Not recorded. Write what was done at the table.)");

  lines.push("", "**Expected**", "", "(Write what should have happened.)");

  lines.push("", "**Versions**", "",
    `- Module: ${e.module ?? "?"} ${v.module ?? "?"}`,
    `- Foundry: ${v.foundry ?? "?"}`,
    `- System: ${v.system ?? "?"}`,
    `- usedtp Logger: ${v.logger ?? "?"}`);

  lines.push("", "**Where**", "",
    `- When: ${e.t ?? "?"}`,
    `- User: ${e.user ?? "?"}${e.gm === undefined ? "" : e.gm ? " (GM)" : " (player)"}`,
    `- Scene: ${e.scene ?? "?"}`,
    `- Log entry: ${e.id ?? "?"}${e._file ? ` in ${e._file}` : ""}`);

  const err = errorOf(e.data);
  if (err) {
    const stack = String(err.stack ?? "").split("\n").slice(0, STACK_LINES).join("\n");
    lines.push("", "**Error**", "", fence("", stack.includes(String(err.message ?? "")) && stack ? stack : `${err.name ?? "Error"}: ${err.message ?? ""}\n${stack}`.trim()));
  }

  let data = e.data;
  if (err && data && typeof data === "object") {
    const { error, ...rest } = data;
    data = Object.keys(rest).length ? rest : undefined;
  }
  if (data !== undefined) {
    let text = JSON.stringify(data, null, 2) ?? String(data);
    if (text.length > DATA_MAX) text = `${text.slice(0, DATA_MAX)}\n... (cut, ${text.length} characters in all)`;
    lines.push("", "**Data**", "", fence("json", text));
  }
  return lines.join("\n");
}
