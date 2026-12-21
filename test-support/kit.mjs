// Entry of the shared test kit: import { installFoundry, installWorld, ... } from "usedtp-logger/test-kit".
// installFoundry (v1): users, settings, sockets, queries, plain docs, hooks, notifications, the logger stub.
// installWorld (v2): installFoundry plus Foundry-like documents, hooks on create/update/delete, fromUuid, Roll,
// UsedtpLogger.forModule, settle() and fake timers. See world.mjs for what it models.
export { installFoundry, OWNERSHIP, REPORT_OUTCOMES, escapeHTML } from "./foundry-mock.mjs";
export {
  installWorld, Collection, Document, Actor, Item, ActiveEffect, Scene, TokenDocument, ChatMessage, Combat, Combatant,
  Macro, Folder, JournalEntry, JournalEntryPage, Roll, fromUuidSync
} from "./world.mjs";
export * as utils from "./utils.mjs";
export { dnd5e2024, names2024, DND5E_2024, PACKS_2024 } from "./dnd5e-2024.mjs";
