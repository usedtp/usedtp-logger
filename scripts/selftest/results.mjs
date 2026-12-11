import { dirMaker, uploadJson as upload } from "../util.mjs";
import { FLAG_SCOPE, MODULE_ID, getLogger, isSandbox, playerOwned } from "./env.mjs";


export const RESULT_DIR = "usedtp-logs/selftest";
export const RED = /does not exist|failed\. Logged/i;
const ensureResultDir = dirMaker();

/** Which copy raised a warning: a dry-run branch (blob or jsDelivr import) or an installed module. */
export function traceSource(stack) {
  const s = String(stack ?? "");
  if (/blob:|cdn\.jsdelivr\.net/.test(s)) return "branch";
  const m = /\/modules\/([^/]+)\//.exec(s);
  return m ? `installed: ${m[1]}` : "other";
}

/** Document types whose deletes are recorded, so a "does not exist" warning can say who deleted it first. */
export const TRACED_DELETES = ["ActiveEffect", "ChatMessage", "Item", "Token", "Combatant", "Actor", "Wall"];

/**
 * Record red notifications (errors, and "does not exist" / "failed. Logged." warnings) while a suite runs, with the
 * step and the copy that raised them. A warning naming a document id also lists every delete of that id in the run
 * (B55, from the old Flight Plan dry-run macro): two copies deleting the same effect show as two entries.
 */
export function watchRedWarnings(stepName = () => null) {
  const n = globalThis.ui?.notifications;
  const reds = [];
  const deletes = [];
  const hookIds = TRACED_DELETES.map(type => {
    const name = `preDelete${type}`;
    return [name, Hooks.on(name, doc => {
      deletes.push({ id: doc?.id ?? null, name: doc?.name ?? null, type, step: stepName(), source: traceSource(new Error().stack) });
      if (deletes.length > 500) deletes.shift();
    })];
  });
  const unhook = () => { for (const [name, id] of hookIds) Hooks.off(name, id); };
  if (!n || typeof n.notify !== "function") return { reds, stop: unhook };
  const own = Object.prototype.hasOwnProperty.call(n, "notify");
  const original = n.notify;
  n.notify = function (message, type, options) {
    const text = String(message?.message ?? message);
    if (type === "error" || RED.test(text)) {
      const id = /\b([A-Za-z0-9]{16})\b/.exec(text)?.[1];
      const traced = id ? deletes.filter(d => d.id === id).map(({ id: _, ...d }) => d) : [];
      reds.push({ message: text, type: String(type ?? ""), source: traceSource(new Error().stack), step: stepName(), deletes: traced });
    }
    return original.call(this, message, type, options);
  };
  return { reds, stop: () => { unhook(); if (own) n.notify = original; else delete n.notify; } };
}

export const stamp = iso => iso.slice(0, 19).replace(/-/g, "").replace(/:/g, "").replace("T", "-");

export const uploadJson = (name, body) => upload(ensureResultDir, RESULT_DIR, name, body, 1);

export async function saveResult(result) {
  const label = String(result.tag ?? result.version).replace(/[^\w.-]/g, "_");
  for (const name of [`${result.moduleId}-${label}-${stamp(result.at)}.json`, `${result.moduleId}-latest.json`]) await uploadJson(name, result);
}

/* ---------- Parts (B85): which features of this commit or version already passed, so a run can be resumed ---------- */

export const partsName = moduleId => `${moduleId}-parts.json`;
export const saveParts = file => uploadJson(partsName(file.moduleId), file);

/** The parts file of this commit (dry run) or version (installed). Another one's file is not used and gets replaced. */
export async function loadParts({ moduleId, runId, version, sha, kind, tag }) {
  const fresh = { moduleId, runId, version, sha, kind, tag, parts: {} };
  try {
    const res = await globalThis.fetch(`/${RESULT_DIR}/${partsName(moduleId)}`, { cache: "no-store" });
    if (!res?.ok) return fresh;
    const old = await res.json();
    const same = old?.kind === kind && (kind === "dry-run" ? old.sha === sha : old.version === version);
    return same ? { ...fresh, parts: { ...old.parts } } : fresh;
  } catch (err) {
    return fresh;
  }
}

/** Documents a run can leave behind in the world, in the order they are removed. */
export const RUN_COLLECTIONS = ["messages", "combats", "scenes", "actors"];

/**
 * A flagged document an earlier run made. The run flag alone is not enough: players can set flags on what they own.
 * It must also be in the sandbox (self-test folder, or on or about something there), owned by no player, and a card
 * must be written by a GM (UL-8).
 */
export function leftover(doc, key, runId) {
  const run = doc?.flags?.[FLAG_SCOPE]?.run;
  if (!run || run === runId || !isSandbox(doc) || playerOwned(doc)) return false;
  return key !== "messages" || doc.author?.isGM === true;
}

/** Delete every document an earlier run made and did not remove. Anything a person made is never touched. */
export async function sweepRuns(runId) {
  const swept = [];
  for (const key of RUN_COLLECTIONS) {
    for (const doc of Array.from(game[key]?.contents ?? game[key] ?? [])) {
      if (!leftover(doc, key, runId)) continue;
      try { await doc.delete(); swept.push(doc.id); } catch (err) {
        await getLogger(MODULE_ID).warn("self-test leftover not removed", { collection: key, id: doc.id, error: err?.message });
      }
    }
  }
  return swept;
}

/** `only` is null (everything) or a list of feature ids. An empty list would run no feature and pass. */
