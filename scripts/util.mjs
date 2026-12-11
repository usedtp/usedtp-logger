// Small helpers shared by core.mjs and the self-test. No state beyond each caller's own folder cache.

/** Escape text for HTML (same output as foundry.utils.escapeHTML, but works before Foundry is ready). */
export const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));

/** Foundry's FilePicker class. */
export const FP = () => foundry.applications.apps.FilePicker.implementation ?? foundry.applications.apps.FilePicker;

/** Returns ensureDir(path): makes each missing folder of path under Data once per page load. */
export function dirMaker() {
  const made = new Set();
  return async function ensureDir(path) {
    if (made.has(path)) return;
    const parts = path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const p = parts.slice(0, i).join("/");
      if (made.has(p)) continue;
      let exists = false;
      try { await FP().browse("data", p); exists = true; } catch (err) { exists = false; }
      if (!exists) { try { await FP().createDirectory("data", p, {}); } catch (err) { /* made elsewhere */ } }
      made.add(p);
    }
  };
}

/** Upload data as a JSON file to Data/dir/name. Throws when Foundry refuses. */
export async function uploadJson(ensureDir, dir, name, data, space) {
  await ensureDir(dir);
  const file = new File([JSON.stringify(data, null, space)], name, { type: "application/json" });
  const res = await FP().upload("data", dir, file, {}, { notify: false });
  if (res === false) throw new Error(`upload refused: ${name}`);
  return res;
}
