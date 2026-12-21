// Doors: one tested way to do each Foundry job that gave the same bug in several modules. Modules call them through
// UsedtpLogger.doors; CI counts each module's own raw uses of these jobs (ci/test-quality.mjs, the raw* kinds) and
// fails when the count goes up, so new code goes through a door.
// Each door says where its rule comes from: "source:" a Foundry or browser page, "learned:" the past fixes that found
// it when no page documents it.
import { dirMaker, uploadJson } from "./util.mjs";
import { packs2024, nameMatches } from "./rules2024.mjs";
import { visibleTimeLimit } from "./selftest/gate.mjs";

/**
 * Where a token is saved, not where it is drawn: { x, y, elevation }.
 * learned: Light Cantrip 1.4.1, Dark Vision Check 1.1.2, Flight Plan 0.7.1, Table Check 0.6.2 and WM5E Auto
 * Masteries 2.10.2 all read a token mid-move: on Foundry v14 x, y and elevation follow the move animation, and the
 * saved values are in _source. No Foundry page documents this; the self-tests of those modules show it.
 * @param {object} token a TokenDocument or a Token placeable
 */
export function savedPosition(token) {
  const doc = token?.document ?? token;
  const s = doc?._source ?? doc ?? {};
  return { x: s.x ?? 0, y: s.y ?? 0, elevation: s.elevation ?? 0 };
}

/**
 * True only in the one browser that should write: the active GM's. With two GMs on, both are GMs, so isGM alone
 * writes twice.
 * source: https://foundryvtt.com/api/v14/classes/foundry.documents.collections.Users.html (activeGM: "Get one User
 * who is an active Gamemaster (non-assistant if possible), or null if no active GM is available.")
 * learned: Logger 1.10.0, Wall Movement Toggle 1.4.0, Table Check 0.10.0.
 */
export function isActiveGM(user = globalThis.game?.user) {
  const gm = globalThis.game?.users?.activeGM;
  return !!user?.isGM && !!gm && gm.id === user.id;
}

/**
 * Whether this browser's user can see the token. On the canvas this is Foundry's own answer (Token#isVisible: hidden
 * tokens, vision and light); off the canvas a player sees only tokens that are not hidden.
 * source: https://foundryvtt.com/api/v14/classes/foundry.canvas.placeables.Token.html (isVisible)
 * learned: Table Check 0.3.1, Flight Plan 0.39.1 and 0.53.0, Table Check 0.7.1 listed tokens the player cannot see.
 * @param {object} token a TokenDocument or a Token placeable
 */
export function canSee(token) {
  const doc = token?.document ?? token;
  if (!doc) return false;
  const placeable = token?.document ? token : doc.object;
  if (typeof placeable?.isVisible === "boolean") return placeable.isVisible;
  return !!globalThis.game?.user?.isGM || !doc.hidden;
}

const ensureDir = dirMaker();

/**
 * Save data as a .json file under Data, making each missing folder first.
 * source: https://foundryvtt.com/api/v14/classes/foundry.applications.apps.FilePicker.html (createDirectory: "The
 * requested subdirectory path must not already exist."), https://foundryvtt.com/api/v14/modules/foundry.CONST.html
 * (UPLOADABLE_FILE_EXTENSIONS lists json, not jsonl).
 * learned: Flight Plan 0.4.1 (.jsonl refused), Flight Plan 0.4.2 (no folder).
 */
export async function saveJSON(dir, name, data) {
  if (!/\.json$/i.test(String(name))) throw new Error(`saveJSON: "${name}" must end in .json; Foundry refuses other data files such as .jsonl`);
  return uploadJson(ensureDir, String(dir).replace(/\/+$/, ""), name, data, 2);
}

/** Ids of the GM users. */
export const gmIds = () => (globalThis.game?.users?.filter?.(u => u.isGM) ?? []).map(u => u.id);

/**
 * Chat message data seen only by the GMs, through Foundry's own message mode. Any whisper list in data is dropped
 * first, because mode "gm" keeps a whisper list that is already there.
 * source: https://foundryvtt.com/api/v14/classes/foundry.documents.ChatMessage.html (applyMode: "gm" whispers to
 * GM users unless a whisper list already exists).
 * learned: Logger 1.1.1 ("gmroll" broke card creation on v14).
 */
export function toGMs(data = {}) {
  const C = globalThis.ChatMessage?.implementation ?? globalThis.ChatMessage;
  return C.applyMode({ ...data, whisper: [], blind: false }, "gm");
}

/**
 * The 2024 version of a document by name, from dnd5e's 2024 compendiums only (never 2014 content), or null.
 * learned: Flight Plan 0.50.2 and 0.50.3, Dark Vision Check 1.9.1 picked 2014 items.
 * @param {string} documentName "Item" or "Actor"
 * @param {string|RegExp} name
 */
export async function find2024(documentName, name) {
  for (const pack of packs2024(globalThis.game?.packs, documentName)) {
    const index = pack.index?.size ? pack.index : await pack.getIndex();
    const entry = Array.from(index?.values?.() ?? index ?? []).find(e => nameMatches(e.name, name));
    if (entry) return pack.getDocument(entry._id);
  }
  return null;
}

/**
 * A time limit that counts only time with the page in view: a hidden page runs its timers about once a minute.
 * source: https://developer.chrome.com/blog/timer-throttling-in-chrome-88
 * learned: Logger 1.17.1 and 1.17.4.
 */
export const inViewLimit = visibleTimeLimit;

export const doors = Object.freeze({ savedPosition, isActiveGM, canSee, saveJSON, gmIds, toGMs, find2024, inViewLimit });
