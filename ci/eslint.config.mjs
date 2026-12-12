// Shared lint rules for usedtp modules. Catches real bugs only.
// no-undef is on: a name that is neither imported, declared nor a known global fails, so a lost import fails CI.
// Scripts run in the browser; tests, test-support and ci run in Node. Both see the Foundry v14 and dnd5e globals below.
// A name missing here that Foundry really defines: add it to FOUNDRY in usedtp-logger, not an eslint comment in a module.
import js from "@eslint/js";
import globals from "globals";

/** Globals Foundry v14 and dnd5e 6.x put on window. Read-only: code never assigns them. */
export const FOUNDRY = Object.fromEntries([
  // core objects
  "game", "canvas", "ui", "foundry", "Hooks", "CONFIG", "CONST", "PIXI", "Handlebars", "fromUuid", "fromUuidSync", "_del", "_replace",
  "getDocumentClass", "socketlib", "libWrapper",
  // document classes kept on window
  "Actor", "Item", "Scene", "Macro", "Folder", "Combat", "Combatant", "ActiveEffect", "ChatMessage", "User",
  "JournalEntry", "JournalEntryPage", "RollTable", "Playlist", "Cards", "Token", "TokenDocument", "Adventure",
  // dice
  "Roll", "Die", "DiceTerm",
  // systems and usedtp
  "dnd5e", "UsedtpLogger"
].map(n => [n, "readonly"]));

export default [
  {
    files: ["**/*.mjs", "**/*.js"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module", globals: { ...globals.browser, ...FOUNDRY } },
    rules: { ...js.configs.recommended.rules, "no-undef": "error", "no-unused-vars": "off", "no-empty": ["error", { allowEmptyCatch: true }] }
  },
  {
    files: ["tests/**", "test-support/**", "ci/**"],
    languageOptions: { globals: { ...globals.node, ...FOUNDRY } }
  }
];
