// The 2024 rules are the rule set for every usedtp module. This check fails when code, tests or QA macros could
// pick up dnd5e's 2014 content: a 2014 compendium named in a string, or a search across every compendium (which
// includes the 2014 ones). flight-plan's self-test once took the 2014 Bulette that way (2026-12-12).
// It also fails when scripts, lang, data or templates use a 2014-only rules name from rules-2014-terms.json
// (the reference list, each term checked absent from the 2024 PHB, DMG and Monster Manual).
//   node ci/rules-2014.mjs [repo dir]     one line per problem, exit 1 when there is one
// A line that must stay (for example a test proving a 2014 compendium is refused) ends with the comment
// `rules-2024-ok: <reason>`.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DND5E_2014_PACKS } from "../scripts/rules2024.mjs";

const DIRS = ["scripts", "tests", "test-support", "qa", "ci", "templates"];
/** Where player-facing rules text lives: 2014-only names are looked for here. Tests may name them to prove a refusal. */
const TEXT_DIRS = ["scripts", "lang", "data", "templates"];
export const TERMS = JSON.parse(readFileSync(new URL("./rules-2014-terms.json", import.meta.url), "utf8")).terms;
const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const TERM_RE = TERMS.map(t => [new RegExp(`\\b${escRe(t.term)}s?\\b`, "i"), t]);
const OK = /rules-2024-ok\s*:\s*\S/;
const NAMES = DND5E_2014_PACKS.join("|");
const RULES = [
  [new RegExp(`(["'\`])(?:Compendium\\.)?dnd5e\\.(${NAMES})(?:\\1|\\.(?:Item|Actor|JournalEntry|RollTable|Adventure|Macro)\\.)`),
    m => `names dnd5e's 2014 compendium dnd5e.${m[2]}: use its 2024 compendium (a name ending in 24)`],
  [/Compendium\.dnd5e\.(?![\w-]*24\.)([\w-]+)\./,
    m => `uuid in dnd5e's 2014 compendium dnd5e.${m[1]}: use the 2024 entry`],
  [/\bgame\.packs\s*\.\s*(filter|find|some|every|map|forEach|reduce|contents|values|entries|search)\b|\bof\s+game\.packs\b|\.\.\.\s*game\.packs\b|Array\.from\(\s*game\.packs\b/,
    () => "searches every compendium, and dnd5e's 2014 ones are among them: use t.find2024() in a self-test, "
      + "UsedtpLogger.rules2024.packs() in module code, or isPack2024 from usedtp-logger scripts/rules2024.mjs"]
];

function files(dir, dirs = DIRS, ext = /\.m?js$/) {
  const out = [];
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (ext.test(e.name)) out.push(p);
    }
  };
  for (const s of dirs) if (existsSync(join(dir, s))) walk(join(dir, s));
  return out;
}

/** Every line that could reach dnd5e 2014 content, as "file:line: problem". */
export function find2014(dir) {
  const bad = [];
  for (const f of files(dir)) {
    const lines = readFileSync(f, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (OK.test(line)) return;
      for (const [re, say] of RULES) {
        const m = re.exec(line);
        if (m) { bad.push(`${relative(dir, f)}:${i + 1}: ${say(m)}`); break; }
      }
    });
  }
  // The terms list itself and this file name 2014 terms on purpose.
  for (const f of files(dir, TEXT_DIRS, /\.(m?js|json|hbs|html)$/)) {
    const lines = readFileSync(f, "utf8").split("\n");
    lines.forEach((line, i) => {
      if (OK.test(line)) return;
      for (const [re, t] of TERM_RE) {
        if (re.test(line)) { bad.push(`${relative(dir, f)}:${i + 1}: "${t.term}" is a 2014 rules name: use ${t.use}`); break; }
      }
    });
  }
  return bad;
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  const bad = find2014(resolve(process.argv[2] ?? "."));
  for (const b of bad) console.log(b);
  process.exit(bad.length ? 1 : 0);
}
