// An in-memory Data folder on top of the test kit: files the logger uploads can be browsed and read back with fetch,
// as the viewer and the digest read them in Foundry. Call after installWorld / installFoundry.
export function dataFolder() {
  const files = new Map();
  const FP = globalThis.foundry.applications.apps.FilePicker.implementation;
  const upload = FP.upload;
  FP.upload = async (src, dir, file, ...rest) => {
    const r = await upload(src, dir, file, ...rest);
    files.set(`${dir}/${file.name}`, JSON.parse(await file.text()));
    return r;
  };
  FP.browse = async (src, path) => {
    const pre = `${path.replace(/\/$/, "")}/`;
    const dirs = new Set(), list = [];
    for (const f of files.keys()) {
      if (!f.startsWith(pre)) continue;
      const rest = f.slice(pre.length).split("/");
      if (rest.length === 1) list.push(f);
      else dirs.add(pre + rest[0]);
    }
    if (!list.length && !dirs.size) throw new Error(`no folder ${path}`);
    return { files: list.sort(), dirs: [...dirs].sort() };
  };
  globalThis.foundry.utils.getRoute = p => p;
  globalThis.fetch = async url => {
    const p = String(url).split("?")[0];
    return files.has(p) ? { ok: true, json: async () => structuredClone(files.get(p)) } : { ok: false };
  };
  return { files, put: (path, body) => files.set(path, body) };
}
