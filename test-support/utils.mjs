// foundry.utils functions for the test kit, written to behave like Foundry v14's for the cases modules use.
// Pure: no Foundry globals. Checked against real Foundry by the live self-test step "kit matches Foundry".

const isObject = v => v !== null && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
export const isPlainObject = isObject;

/**
 * Foundry v14 marks a deleted field in update changes with foundry.data.operators.ForcedDeletion, not a "-=key" key:
 * the live self-test saw updateItem changes {"c":3,"a":{"__$OPERATOR$__":"ForcedDeletion"}} for an update of
 * { "-=a": null, c: 3 }. The kit reports deletions the same way. Input may be "-=key" (deprecated in v14, gone in
 * v16) or key: _del (the global ForcedDeletion instance). ForcedReplacement ("==key", _replace) is not modelled.
 */
export class ForcedDeletion {
  toJSON() { return { __$OPERATOR$__: "ForcedDeletion", value: undefined }; }
  static create() { return DELETION; }
}
export const DELETION = Object.freeze(new ForcedDeletion());
export const isDeletion = v => v instanceof ForcedDeletion;

/** Changes as Foundry hands them to update hooks: each "-=key" becomes key: ForcedDeletion, after the other keys. */
export function markDeletions(changes) {
  const out = {}, dels = [];
  for (const [k, v] of Object.entries(changes ?? {})) {
    if (k.startsWith("-=")) dels.push(k.slice(2));
    else out[k] = isObject(v) ? markDeletions(v) : v;
  }
  for (const k of dels) out[k] = DELETION;
  return out;
}

export function getProperty(obj, path) {
  if (obj == null) return undefined;
  if (!String(path).includes(".") ) return obj[path];
  return String(path).split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/** Sets a dotted path, making objects on the way. Returns true when the value changed, as Foundry does. */
export function setProperty(obj, path, value) {
  const keys = String(path).split(".");
  const last = keys.pop();
  let o = obj;
  for (const k of keys) {
    if (o[k] === undefined || o[k] === null) o[k] = {};
    o = o[k];
  }
  const changed = o[last] !== value;
  o[last] = value;
  return changed;
}

export function hasProperty(obj, path) {
  const keys = String(path).split(".");
  let o = obj;
  for (const k of keys) {
    if (o == null || typeof o !== "object" || !(k in o)) return false;
    o = o[k];
  }
  return true;
}

export function deleteProperty(obj, path) {
  const keys = String(path).split(".");
  const last = keys.pop();
  const parent = keys.length ? getProperty(obj, keys.join(".")) : obj;
  if (parent == null || typeof parent !== "object" || !(last in parent)) return false;
  delete parent[last];
  return true;
}

export function deepClone(v) {
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(deepClone);
  if (v instanceof Date) return new Date(v);
  if (!isObject(v)) return v; // class instances (documents, rolls) are kept by reference, as Foundry does
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepClone(x)]));
}

export const duplicate = v => JSON.parse(JSON.stringify(v));

export function isEmpty(v) {
  if (v == null) return true;
  if (Array.isArray(v) || typeof v === "string") return v.length === 0;
  if (v instanceof Map || v instanceof Set) return v.size === 0;
  if (typeof v === "object") return Object.keys(v).length === 0;
  return false;
}

/** { "a.b": 1 } to { a: { b: 1 } }, recursively. */
export function expandObject(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj ?? {})) {
    const val = isObject(v) ? expandObject(v) : v;
    if (!k.includes(".")) { out[k] = isObject(out[k]) && isObject(val) ? mergeObject(out[k], val) : val; continue; }
    const keys = k.split(".");
    const last = keys.pop();
    let o = out;
    for (const p of keys) o = (isObject(o[p]) ? o[p] : (o[p] = {}));
    o[last] = isObject(o[last]) && isObject(val) ? mergeObject(o[last], val) : val;
  }
  return out;
}

/** { a: { b: 1 } } to { "a.b": 1 }. Empty objects stay as values. */
export function flattenObject(obj, _d = 0) {
  const out = {};
  for (const [k, v] of Object.entries(obj ?? {})) {
    if (isObject(v) && !isEmpty(v)) for (const [k2, v2] of Object.entries(flattenObject(v, _d + 1))) out[`${k}.${k2}`] = v2;
    else out[k] = v;
  }
  return out;
}

export function objectsEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return Number.isNaN(a) && Number.isNaN(b);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(k => objectsEqual(a[k], b[k]));
}

/**
 * Foundry's mergeObject: other's dotted keys are expanded, objects merge recursively, "-=key" or key: _del deletes key
 * when applyOperators (or the deprecated performDeletions) is true, "==key" replaces key whole. Returns original (changed in place unless inplace is false).
 */
export function mergeObject(original, other = {}, options = {}, _d = 0) {
  const { insertKeys = true, insertValues = true, overwrite = true, recursive = true, inplace = true } = options;
  const performDeletions = options.applyOperators ?? options.performDeletions ?? false; // v14 renamed it applyOperators
  other = other ?? {};
  // original may be a document (a class instance); other must be plain data.
  if (original === null || typeof original !== "object" || Array.isArray(original) || !isObject(other)) throw new Error("One of original or other are not Objects!");
  if (!inplace) original = deepClone(original);
  if (Object.keys(other).some(k => k.includes("."))) other = expandObject(other);
  const inner = { ...options, inplace: true };
  for (const [k, v] of Object.entries(other)) {
    if (performDeletions && k.startsWith("-=")) { delete original[k.slice(2)]; continue; }
    if (performDeletions && isDeletion(v)) { delete original[k]; continue; }
    if (performDeletions && k.startsWith("==")) { original[k.slice(2)] = deepClone(v); continue; }
    if (!Object.prototype.hasOwnProperty.call(original, k)) {
      // Foundry: insertKeys governs new keys at the top level, insertValues below it.
      if (_d === 0 ? insertKeys : insertValues) original[k] = isObject(v) && recursive ? mergeObject({}, v, inner, _d + 1) : deepClone(v);
      continue;
    }
    const cur = original[k];
    if (isObject(cur) && isObject(v) && recursive) mergeObject(cur, v, inner, _d + 1);
    else if (overwrite) original[k] = deepClone(v);
  }
  return original;
}

/** What in other differs from original, as Foundry's diffObject: nested objects compared key by key. "-=" keys stay. */
export function diffObject(original, other, { inner = false, deletionKeys = false } = {}) {
  const out = {};
  for (const [k, v] of Object.entries(other ?? {})) {
    if (k.startsWith("-=") || k.startsWith("==")) {
      if (deletionKeys) out[k] = v;
      else if (k.startsWith("-=") && Object.prototype.hasOwnProperty.call(original ?? {}, k.slice(2))) out[k] = v;
      else if (k.startsWith("==")) out[k] = v;
      continue;
    }
    if (isDeletion(v)) {
      if (deletionKeys || Object.prototype.hasOwnProperty.call(original ?? {}, k)) out[k] = v;
      continue;
    }
    if (inner && !(k in (original ?? {}))) continue;
    const cur = original?.[k];
    if (isObject(v) && isObject(cur)) {
      const d = diffObject(cur, v, { inner, deletionKeys });
      if (!isEmpty(d)) out[k] = d;
    } else if (!objectsEqual(cur, v)) out[k] = v;
  }
  return out;
}
