// Crash-safe setting overrides (UL-10). A run changes settings in this browser (message mode, manual dice) and holds
// the world's run lock. Each change is noted in localStorage first, so a tab closed mid-run is put back on the next load.
import { CLIENT, MODULE_ID, getLogger, setting } from "./env.mjs";

export const RECOVER_KEY = "usedtp-logger.selfTestRestore";

function read() {
  try {
    const rec = JSON.parse(globalThis.localStorage?.getItem(RECOVER_KEY) ?? "null");
    return { settings: Array.isArray(rec?.settings) ? rec.settings : [], lock: rec?.lock ?? null };
  } catch (err) {
    return { settings: [], lock: null };
  }
}

function write(rec) {
  try {
    if (!rec.settings.length && !rec.lock) globalThis.localStorage?.removeItem(RECOVER_KEY);
    else globalThis.localStorage?.setItem(RECOVER_KEY, JSON.stringify(rec));
  } catch (err) { /* storage full or blocked: the run still works, it just cannot be recovered */ }
}

const same = (s, namespace, key) => s.namespace === namespace && s.key === key;

/**
 * Note a setting's value before a run changes it. Returns false when a value is already noted (an unfinished run's
 * original): it is kept, and only recover() clears it.
 */
export function remember(namespace, key, value) {
  const rec = read();
  if (rec.settings.some(s => same(s, namespace, key))) return false;
  rec.settings.push({ namespace, key, value });
  write(rec);
  return true;
}

export function forget(namespace, key) {
  const rec = read();
  rec.settings = rec.settings.filter(s => !same(s, namespace, key));
  write(rec);
}

export function rememberLock() { const rec = read(); rec.lock = CLIENT; write(rec); }
export function forgetLock() { const rec = read(); rec.lock = null; write(rec); }

/**
 * On load: put back every setting an unfinished run changed, and free the run lock if that run still holds it.
 * Returns null when nothing was noted, else { restored, failed, lockReleased }.
 */
export async function recover() {
  const rec = read();
  if (!rec.settings.length && !rec.lock) return null;
  const restored = [];
  const failed = [];
  for (const s of rec.settings) {
    try { await game.settings.set(s.namespace, s.key, s.value); restored.push(`${s.namespace}.${s.key}`); } catch (err) { failed.push(`${s.namespace}.${s.key}`); }
  }
  let lockReleased = false;
  if (rec.lock && (setting("selfTestLock", {}) ?? {}).client === rec.lock) {
    try { await game.settings.set(MODULE_ID, "selfTestLock", {}); lockReleased = true; } catch (err) { /* not a GM: the lock expires by itself */ }
  }
  write({ settings: [], lock: null });
  getLogger(MODULE_ID).warn("self-test: an unfinished run's setting changes were put back", { restored, failed, lockReleased });
  return { restored, failed, lockReleased };
}
