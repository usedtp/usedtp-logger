import { esc } from "./util.mjs";
import { isItem2014, isPack2014, isPack2024 } from "./rules2024.mjs";
import { MODULE_ID } from "./core.mjs";

/**
 * Swap items made for the 2014 rules on player characters for their 2024 version (1.17.3).
 * Only dnd5e's 2024 compendiums are searched; an item with no single 2024 match is listed and left alone.
 * The GM sees the list and confirms first. Each old item is copied to the Items folder BACKUP_FOLDER before it goes.
 */
export const BACKUP_FOLDER = "usedtp 2014 backups";

/**
 * What the player set on the old item and the swap keeps: prepared (and how and for which class it is cast),
 * equipped, attuned, quantity and its container. Copied only where the old item has the field.
 */
export const KEPT = Object.freeze(["system.preparation", "system.method", "system.prepared", "system.sourceClass", "system.ability",
  "system.equipped", "system.attuned", "system.quantity", "system.container"]);

const isPlayerCharacter = a => a?.type === "character" && !!a.hasPlayerOwner;
const norm = name => String(name ?? "").trim().toLowerCase();
const read = (obj, path) => path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
const has = (obj, path) => {
  const keys = path.split("."), last = keys.pop();
  const parent = keys.reduce((o, k) => (o == null ? undefined : o[k]), obj);
  return parent != null && typeof parent === "object" && Object.prototype.hasOwnProperty.call(parent, last);
};
const write = (obj, path, value) => {
  const keys = path.split("."), last = keys.pop();
  let o = obj;
  for (const k of keys) o = (o[k] ??= {});
  o[last] = structuredClone(value);
};

/** The new item's data with what the player set on the old one (KEPT) copied over. Pure. */
export function keepFields(oldSource, newData) {
  const out = structuredClone(newData);
  for (const path of KEPT) if (has(oldSource, path)) write(out, path, read(oldSource, path));
  return out;
}

/**
 * The plan: { swaps: [{ actor, item, pack, entry }], none: [{ actor, item, why }] }.
 * `packs` is game.packs; only Item packs that isPack2024 calls 2024 content are read, never a 2014 one.
 * `skip` holds actor ids to leave out (the self-test's own actors).
 */
export async function planSwap(actors, packs, skip = new Set()) {
  const sources = Array.from(packs ?? []).filter(p => isPack2024(p) && !isPack2014(p) && (p.documentName ?? p.metadata?.type) === "Item");
  const indexes = [], unread = [];
  for (const pack of sources) {
    // The index Foundry already holds, never one with extra fields: asking for "system.source.rules" threw
    // "Cannot use 'in' operator to search for 'rules' in 1" in Mick's world (2026-12-19), before anything changed.
    try {
      const index = pack.index?.size ? pack.index : await pack.getIndex();
      indexes.push({ pack, entries: Array.from(index?.values?.() ?? index ?? []) });
    } catch (err) {
      unread.push(`${pack.collection}: ${err?.message ?? err}`);
    }
  }
  const swaps = [], none = [];
  for (const actor of Array.from(actors ?? [])) {
    if (!isPlayerCharacter(actor) || skip.has(actor.id)) continue;
    for (const item of Array.from(actor.items ?? [])) {
      if (!isItem2014(item)) continue;
      const found = indexes.flatMap(({ pack, entries }) => entries
        .filter(e => norm(e?.name) === norm(item.name) && e?.type === item.type && rulesOf(e) !== "2014")
        .map(entry => ({ pack, entry })));
      if (found.length === 1) swaps.push({ actor, item, ...found[0] });
      else none.push({ actor, item, why: found.length ? `${found.length} 2024 versions found (${found.map(f => f.pack.collection).join(", ")}), left alone` : "no 2024 version in dnd5e's 2024 compendiums, left alone" });
    }
  }
  return { swaps, none, unread };
}

/** An entry's or item's dnd5e source rules, "" when its source is missing or not an object (real data has both). */
export function rulesOf(doc) {
  const source = doc?.system?.source ?? doc?._source?.system?.source;
  return source && typeof source === "object" ? String(source.rules ?? "") : "";
}

const gms = () => game.users.filter(u => u.isGM).map(u => u.id);
const whisper = content => ChatMessage.implementation.create({ content, whisper: gms(), speaker: { alias: "usedtp 2014 swap" } });
const line = s => `${esc(s.item.name)} (${esc(s.item.type)}) on ${esc(s.actor.name)}`;

/** The list the GM sees before confirming. */
export function planText({ swaps, none, unread = [] }) {
  const will = swaps.map(s => `<li>${line(s)}: replaced by its 2024 version from ${esc(s.pack.collection)}</li>`).join("");
  const wont = none.map(n => `<li>${line(n)}: ${esc(n.why)}</li>`).join("");
  return `<b>usedtp 2014 swap: plan</b>`
    + (swaps.length ? `<p>Will replace (prepared, equipped, attuned and quantity kept; the old item is copied to the Items folder "${BACKUP_FOLDER}"):</p><ul>${will}</ul>` : "<p>Nothing to replace.</p>")
    + (none.length ? `<p>Left alone:</p><ul>${wont}</ul>` : "")
    + (unread.length ? `<p>Compendiums not read:</p><ul>${unread.map(u => `<li>${esc(u)}</li>`).join("")}</ul>` : "");
}

async function backupFolder() {
  const found = Array.from(game.folders ?? []).find(f => f.type === "Item" && f.name === BACKUP_FOLDER);
  return found ?? Folder.create({ name: BACKUP_FOLDER, type: "Item" });
}

const ask = content => foundry.applications.api.DialogV2.confirm({
  window: { title: "usedtp 2014 swap" }, content: `${content}<p>Replace these items now?</p>`, rejectClose: false
});

/**
 * UsedtpLogger.swap2014(): GM only. Whispers the plan, asks, then swaps. Returns { done, none, failed, cancelled }.
 * `confirm` is the question (a test passes its own answer).
 */
export async function swap2014({ confirm = ask } = {}) {
  if (!game.user?.isGM) throw new Error("usedtp 2014 swap: only a GM can swap items");
  const plan = await planSwap(game.actors, game.packs);
  const text = planText(plan);
  await whisper(text);
  const result = { done: [], none: plan.none, failed: [], cancelled: false };
  if (!plan.swaps.length) return result;
  if ((await confirm(text)) !== true) {
    result.cancelled = true;
    await whisper("<b>usedtp 2014 swap: cancelled</b>, nothing changed.");
    return result;
  }
  const folder = await backupFolder();
  for (const s of plan.swaps) {
    try {
      const old = s.item.toObject();
      const backup = foundry.utils.deepClone(old);
      delete backup._id;
      backup.folder = folder.id;
      backup.flags = { ...(backup.flags ?? {}), [MODULE_ID]: { ...(backup.flags?.[MODULE_ID] ?? {}), backupOf: { actor: s.actor.uuid, actorName: s.actor.name, item: old._id } } };
      // The copy first, then the new item, and the old one only once the new one is there.
      await Item.create(backup);
      const doc = await s.pack.getDocument(s.entry._id);
      if (!doc) throw new Error("the 2024 item was not found in its compendium");
      if (rulesOf(doc) === "2014") throw new Error("the compendium item is marked as made for the 2014 rules");
      // fromCompendium drops the compendium id and records where the item came from, as a drag from the compendium does.
      const data = keepFields(old, game.items?.fromCompendium ? game.items.fromCompendium(doc) : doc.toObject());
      delete data._id;
      data.sort = old.sort;
      const [made] = await s.actor.createEmbeddedDocuments("Item", [data]);
      if (!made) throw new Error("the 2024 item was not created");
      await s.actor.deleteEmbeddedDocuments("Item", [old._id]);
      result.done.push(s);
    } catch (err) {
      result.failed.push({ ...s, why: err?.message ?? String(err) });
    }
  }
  await whisper(`<b>usedtp 2014 swap: done</b><ul>${result.done.map(s => `<li>${line(s)}: replaced</li>`).join("")}${
    result.failed.map(f => `<li><b>${line(f)}: not replaced</b> (${esc(f.why)})</li>`).join("")}</ul>`
    + `<p>The old items are in the Items folder "${BACKUP_FOLDER}". To put one back, drag it onto the character's sheet.</p>`);
  return result;
}
