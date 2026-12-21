import { dnd5e2024 } from "./dnd5e-2024.mjs";

// Kit v2 parts that the module repos first wrote for themselves (their KIT-GAP lines), in the shapes they used.
// installWorld calls installMore(env, kit) once the documents and collections exist. Every getter here is
// configurable and every global is a plain property, so a helper that still sets its own version replaces the kit's.
//
//  - CONST: wall, door, disposition and grid constants. Walls get Foundry's schema defaults (world.mjs).
//  - game.users: iterable, some/map/forEach; each user has isSelf, isActiveGM, targets and updateTokenTargets().
//  - game.settings: settings (the registered definitions), menus, registerMenu, storage, onChange on a change.
//  - game.time, game.packs (env.pack), game.keybindings, ui.controls, ui.combat.
//  - foundry.applications.api: ApplicationV2, HandlebarsApplicationMixin, DialogV2 (prompt, wait, confirm, query)
//    answered from env.dialogAnswers, recorded in env.dialogs.
//  - foundry.utils.getRoute and Color; Roll.replaceFormulaData and Roll.safeEval.
//  - ChatMessage.getSpeakerActor, getWhisperRecipients and applyMode.
//  - dnd5e: CONFIG.DND5E basics, env.activity (Activity uuids), env.card (dnd5e chat card flags), env.effect.

/** Foundry v14 constants the modules read. Only keys a test has not set already are added. */
const CONSTANTS = {
  WALL_SENSE_TYPES: { NONE: 0, LIMITED: 10, NORMAL: 20, PROXIMITY: 30, DISTANCE: 40 },
  WALL_MOVEMENT_TYPES: { NONE: 0, NORMAL: 20 },
  WALL_DOOR_TYPES: { NONE: 0, DOOR: 1, SECRET: 2 },
  WALL_DOOR_STATES: { CLOSED: 0, OPEN: 1, LOCKED: 2 },
  WALL_DIRECTIONS: { BOTH: 0, LEFT: 1, RIGHT: 2 },
  TOKEN_DISPOSITIONS: { SECRET: -2, HOSTILE: -1, NEUTRAL: 0, FRIENDLY: 1 },
  GRID_TYPES: { GRIDLESS: 0, SQUARE: 1, HEXODDR: 2, HEXEVENR: 3, HEXODDQ: 4, HEXEVENQ: 5 },
  ACTIVE_EFFECT_MODES: { CUSTOM: 0, MULTIPLY: 1, ADD: 2, DOWNGRADE: 3, UPGRADE: 4, OVERRIDE: 5 }
};

const label = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "string" ? { label: v } : v]));

/** dnd5e config a module may read. Labels are English; a helper that sets CONFIG.DND5E replaces all of it. */
export const DND5E = () => ({
  abilities: label({ str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma" }),
  skills: {
    acr: { label: "Acrobatics", ability: "dex" }, ani: { label: "Animal Handling", ability: "wis" }, arc: { label: "Arcana", ability: "int" },
    ath: { label: "Athletics", ability: "str" }, dec: { label: "Deception", ability: "cha" }, his: { label: "History", ability: "int" },
    ins: { label: "Insight", ability: "wis" }, itm: { label: "Intimidation", ability: "cha" }, inv: { label: "Investigation", ability: "int" },
    med: { label: "Medicine", ability: "wis" }, nat: { label: "Nature", ability: "int" }, prc: { label: "Perception", ability: "wis" },
    prf: { label: "Performance", ability: "cha" }, per: { label: "Persuasion", ability: "cha" }, rel: { label: "Religion", ability: "int" },
    slt: { label: "Sleight of Hand", ability: "dex" }, ste: { label: "Stealth", ability: "dex" }, sur: { label: "Survival", ability: "wis" }
  },
  damageTypes: label({
    acid: "Acid", bludgeoning: "Bludgeoning", cold: "Cold", fire: "Fire", force: "Force", lightning: "Lightning", necrotic: "Necrotic",
    piercing: "Piercing", poison: "Poison", psychic: "Psychic", radiant: "Radiant", slashing: "Slashing", thunder: "Thunder"
  }),
  conditionTypes: label({
    blinded: "Blinded", charmed: "Charmed", deafened: "Deafened", exhaustion: "Exhaustion", frightened: "Frightened", grappled: "Grappled",
    incapacitated: "Incapacitated", invisible: "Invisible", paralyzed: "Paralyzed", petrified: "Petrified", poisoned: "Poisoned",
    prone: "Prone", restrained: "Restrained", stunned: "Stunned", unconscious: "Unconscious"
  }),
  movementTypes: { walk: { label: "Walk" }, burrow: { label: "Burrow" }, climb: { label: "Climb", walkFallback: true }, fly: { label: "Fly" }, swim: { label: "Swim", walkFallback: true } },
  weaponMasteries: label({ cleave: "Cleave", graze: "Graze", nick: "Nick", push: "Push", sap: "Sap", slow: "Slow", topple: "Topple", vex: "Vex" }),
  senses: label({ blindsight: "Blindsight", darkvision: "Darkvision", tremorsense: "Tremorsense", truesight: "Truesight" })
});

/** Foundry's Color, as much as code reads: .css, string and number forms. Color.from(x) takes a string, number or Color. */
export class Color extends Number {
  static from(v) { return v instanceof Color ? v : new Color(typeof v === "string" ? parseInt(v.replace("#", ""), 16) || 0 : Number(v) || 0); }
  get css() { return `#${this.valueOf().toString(16).padStart(6, "0")}`; }
  toString() { return this.css; }
  toJSON() { return this.css; }
}

/** foundry.utils.getRoute: the path under the server's route prefix (none in the kit unless ROUTE_PREFIX is set). */
export function getRoute(path, { prefix } = {}) {
  prefix = prefix === undefined ? globalThis.ROUTE_PREFIX : prefix || null;
  const p = String(path).replace(/(^\/+)|(\/+$)/g, "");
  return prefix ? `/${prefix}/${p}` : `/${p}`;
}

const MATH = ["max", "min", "floor", "ceil", "round", "abs", "trunc", "sign", "sqrt", "pow"];
/** A dice-free formula with Math functions as JavaScript, or null when it holds anything else. */
export function mathExpression(expr) {
  const js = String(expr).replace(new RegExp(`\\b(${MATH.join("|")})\\s*\\(`, "g"), "Math.$1(");
  return /^[\d\s+\-*/().,%]*$/.test(js.replace(new RegExp(`Math\\.(${MATH.join("|")})`, "g"), "")) ? js : null;
}
/** Roll.safeEval as Foundry has it: numbers, + - * / and Math functions; a non-number result throws. */
export function safeEval(expression) {
  const js = mathExpression(expression);
  let out;
  try { out = js === null ? NaN : Function(`"use strict"; return (${js || "NaN"});`)(); } catch { out = NaN; }
  if (typeof out !== "number" || !Number.isFinite(out)) throw new Error(`Roll.safeEval produced a non-numeric result from expression "${expression}"`);
  return out;
}
/** Roll.replaceFormulaData: @path becomes its value; a missing one becomes `missing` when given, else stays. */
export function replaceFormulaData(formula, data, { missing, warn = false } = {}) {
  return String(formula).replace(/@([a-z.0-9_-]+)/gi, (match, term) => {
    let value = globalThis.foundry.utils.getProperty(data, term);
    if (value == null) {
      if (warn) globalThis.ui?.notifications?.warn(`The attribute ${term} was not present in the Roll data.`);
      return missing !== undefined ? String(missing) : match;
    }
    if (typeof value === "object" && "value" in value) value = value.value;
    return String(value).trim();
  });
}

/** ChatMessage.getSpeakerActor: the speaker's token's actor, else the speaker's actor. */
export function getSpeakerActor(speaker) {
  if (!speaker) return null;
  let actor = null;
  if (speaker.scene && speaker.token) actor = globalThis.game.scenes.get(speaker.scene)?.tokens.get(speaker.token)?.actor ?? null;
  return actor ?? globalThis.game.actors.get(speaker.actor) ?? null;
}
/** ChatMessage.getWhisperRecipients: "GM" (or "DM") gives the GMs, "players" the players, else users by name. */
export function getWhisperRecipients(name) {
  const users = globalThis.game.users;
  const n = String(name ?? "").toLowerCase();
  if (n === "gm" || n === "dm") return users.filter(u => u.isGM);
  if (n === "players") return users.filter(u => !u.isGM);
  return users.filter(u => String(u.name).toLowerCase() === n);
}

/**
 * ChatMessage.applyMode(chatData, mode) as the v14 API page gives it: public clears the whisper list; self whispers to
 * the user; gm and blind whisper to the GMs unless a whisper list is already there, blind also sets blind.
 */
export function applyMode(chatData, mode = "public") {
  const users = globalThis.game.users;
  const gms = () => (chatData.whisper?.length ? chatData.whisper : users.filter(u => u.isGM).map(u => u.id));
  if (mode === "public") return Object.assign(chatData, { whisper: [], blind: false });
  if (mode === "self") return Object.assign(chatData, { whisper: [globalThis.game.user.id], blind: false });
  if (mode === "gm") return Object.assign(chatData, { whisper: gms(), blind: false });
  if (mode === "blind") return Object.assign(chatData, { whisper: gms(), blind: true });
  return chatData;
}

/**
 * @param {object} e the installWorld env
 * @param {object} kit { Collection, Document, Item, ActiveEffect, ChatMessage, Roll, classes }
 */
export function installMore(e, kit) {
  const g = globalThis.game;
  const C = globalThis.CONST;
  for (const [k, v] of Object.entries(CONSTANTS)) C[k] = { ...v, ...C[k] };

  // Users.
  const users = g.users;
  users[Symbol.iterator] = () => users.contents[Symbol.iterator]();
  users.some = fn => users.contents.some(fn);
  users.map = fn => users.contents.map(fn);
  users.forEach = fn => users.contents.forEach(fn);
  users.getName = name => users.contents.find(u => u.name === name);
  Object.defineProperty(users, "size", { get: () => users.contents.length, configurable: true });
  for (const u of users.contents) {
    Object.defineProperty(u, "isSelf", { get() { return g.user === this; }, configurable: true });
    Object.defineProperty(u, "isActiveGM", { get() { return users.activeGM === this; }, configurable: true });
    u.targets = new Set();
    u.character ??= null;
    /** Target these token ids (game.user.targets holds canvas placeables), firing targetToken as Foundry does. */
    u.updateTokenTargets = (ids = []) => {
      const next = new Set(ids.map(id => globalThis.canvas?.tokens?.get(id)).filter(Boolean));
      for (const t of [...u.targets]) if (!next.has(t)) { u.targets.delete(t); globalThis.Hooks.callAll("targetToken", u, t, false); }
      for (const t of next) if (!u.targets.has(t)) { u.targets.add(t); globalThis.Hooks.callAll("targetToken", u, t, true); }
    };
  }

  // Settings: definitions, menus, storage and onChange.
  const s = g.settings;
  const defs = new Map();
  const menus = new Map();
  const { register, set } = s;
  s.settings = defs;
  s.menus = menus;
  s.register = (m, k, data = {}) => { defs.set(`${m}.${k}`, { ...data, key: k, namespace: m, id: `${m}.${k}` }); return register(m, k, data); };
  s.registerMenu = (m, k, data = {}) => { menus.set(`${m}.${k}`, { ...data, key: k, namespace: m }); };
  /** As Foundry: onChange runs after a set that changed the value. A helper that wraps set calls onChange itself. */
  const kitSet = async (m, k, v) => {
    const key = `${m}.${k}`;
    const before = JSON.stringify(e.store.get(key));
    const out = await set(m, k, v);
    if (s.set === kitSet && before !== JSON.stringify(e.store.get(key))) defs.get(key)?.onChange?.(s.get(m, k));
    return out;
  };
  s.set = kitSet;
  s.storage = new Map([
    ["client", globalThis.localStorage],
    ["world", { getSetting: key => (e.store.has(key) ? { key, value: e.store.get(key) } : undefined) }]
  ]);

  g.time = { worldTime: 0, async advance(seconds) { this.worldTime += seconds; globalThis.Hooks.callAll("updateWorldTime", this.worldTime, seconds); return this.worldTime; } };
  g.keybindings = { actions: new Map(), register(m, k, opt) { this.actions.set(`${m}.${k}`, opt); }, get: (m, k) => g.keybindings.actions.get(`${m}.${k}`)?.editable ?? [] };
  globalThis.ui.controls = { renders: 0, render() { this.renders++; } };
  globalThis.ui.combat = { viewed: null, renders: 0, render() { this.renders++; } };

  // Compendium packs: none until a test adds one with env.pack.
  g.packs = new kit.Collection();
  /** A compendium pack (stand-in): env.pack("world.items", { documentName: "Item", docs: [{ name: "Torch" }] }). */
  e.pack = (id, { documentName = "Item", label = id, docs = [] } = {}) => {
    const Cls = kit.classes.get(documentName);
    const contents = new kit.Collection();
    const pack = {
      collection: id, documentName, metadata: { id, label, type: documentName, packageName: id.split(".")[0], name: id.split(".")[1] },
      get index() { return new kit.Collection(contents.map(d => [d.id, { _id: d.id, name: d.name, type: d.type, uuid: d.uuid }])); },
      async getIndex() { return this.index; },
      async getDocument(did) { return contents.get(did) ?? null; },
      async getDocuments() { return contents.contents; },
      get: did => contents.get(did),
      contents
    };
    for (const d of docs) {
      const doc = new Cls(d);
      doc._id ??= globalThis.foundry.utils.randomID();
      Object.defineProperty(doc, "pack", { value: id, enumerable: false, configurable: true });
      contents.set(doc.id, doc);
    }
    g.packs.set(id, pack);
    return pack;
  };

  // Windows and dialogs.
  e.dialogs = [];
  e.dialogAnswers = [];
  e.dialogAnswer = null;
  const answer = (kind, options, user = null) => {
    const entry = { kind, options, user };
    e.dialogs.push(entry);
    let a = e.dialogAnswers.length ? e.dialogAnswers.shift() : e.dialogAnswer;
    if (typeof a === "function") a = a(options, entry);
    if (a instanceof Error) return Promise.reject(a);
    return Promise.resolve(a);
  };
  class ApplicationV2 {
    static DEFAULT_OPTIONS = {};
    static PARTS = {};
    constructor(options = {}) { this.options = options; this.rendered = false; this.element = null; this.position = {}; }
    get id() { return this.options.id ?? this.constructor.DEFAULT_OPTIONS?.id ?? this.constructor.name; }
    get title() { return this.options.window?.title ?? ""; }
    async render(options = {}) { this.rendered = true; this.renders = (this.renders ?? 0) + 1; this.renderOptions = options; return this; }
    async close() { this.rendered = false; return this; }
    bringToFront() {}
    setPosition(p = {}) { Object.assign(this.position, p); return this.position; }
  }
  class DialogV2 extends ApplicationV2 {
    static prompt(options) { return answer("prompt", options); }
    static wait(options) { return answer("wait", options); }
    static confirm(options) { return answer("confirm", options); }
    static input(options) { return answer("input", options); }
    /** A dialog shown in another user's browser. */
    static query(user, type, config) { return answer(type ?? "query", config, user); }
  }
  globalThis.foundry.applications.api = {
    ...globalThis.foundry.applications.api, ApplicationV2, DialogV2, HandlebarsApplicationMixin: Base => class extends Base {}
  };

  // Utilities, dice and chat statics.
  Object.assign(globalThis.foundry.utils, { getRoute, Color });
  globalThis.Color = Color;
  kit.Roll.replaceFormulaData = replaceFormulaData;
  kit.Roll.safeEval = safeEval;
  kit.ChatMessage.getSpeakerActor = getSpeakerActor;
  kit.ChatMessage.getWhisperRecipients = getWhisperRecipients;
  kit.ChatMessage.applyMode = applyMode;

  // dnd5e.
  if ((g.system?.id ?? "dnd5e") === "dnd5e") globalThis.CONFIG.DND5E = DND5E();
  e.uuids = new Map();
  /**
   * A dnd5e activity on an item (activities are not documents): found by fromUuid at "<item uuid>.Activity.<id>"
   * and in item.system.activities. env.activity(item, { type: "attack", name: "Attack" }).
   */
  e.activity = (item, { _id, id, type = "utility", name, ...data } = {}) => {
    item.system ??= {};
    if (!(item.system.activities instanceof kit.Collection)) {
      Object.defineProperty(item.system, "activities", { value: new kit.Collection(), writable: true, enumerable: false, configurable: true });
    }
    const aid = _id ?? id ?? globalThis.foundry.utils.randomID();
    const act = {
      _id: aid, id: aid, type, name: name ?? type, ...data,
      get item() { return item; }, get actor() { return item.actor ?? null; }, get uuid() { return `${item.uuid}.Activity.${aid}`; }
    };
    item.system.activities.set(aid, act);
    return act;
  };
  /**
   * An item's stored activities ({ [id]: data }, as in a compendium or a .json export) made into the collection a live
   * item has (item.system.activities.get(id), iteration over the activities, fromUuid of each). Returns the item.
   */
  e.liveActivities = item => {
    const stored = item?.system?.activities;
    if (!stored || stored instanceof kit.Collection) return item;
    const list = Array.isArray(stored) ? stored : Object.entries(stored).map(([_id, a]) => ({ _id, ...a }));
    delete item.system.activities;
    for (const a of list) e.activity(item, structuredClone(a));
    return item;
  };
  /**
   * An actor from dnd5e's own 2024 monsters (dnd5e-2024.mjs), as Foundry loads it: a new _id as on import, the items with
   * live activities. data overrides top-level fields: env.actor2024("Wolf", { name: "Test Wolf", owners: ["p1"] }).
   */
  e.actor2024 = (name, { pick, ...data } = {}) => {
    const src = dnd5e2024("monsters", name, pick);
    delete src._id;
    const a = e.actor({ ...src, ...data });
    for (const it of a.items) e.liveActivities(it);
    return a;
  };
  /** An item from a dnd5e 2024 pack on an actor (or a world item when actor is null), with live activities. */
  e.item2024 = (actor, pack, name, { pick, ...data } = {}) => e.liveActivities(e.item(actor, { ...dnd5e2024(pack, name, pick), ...data }));
  /** An active effect on an actor or item (no hooks, as the other builders). */
  e.effect = (parent, { name = "Effect", disabled = false, changes = [], statuses = [], ...data } = {}) => {
    const ef = new kit.ActiveEffect({ name, disabled, changes, statuses, description: "", duration: {}, ...data }, { parent });
    ef._id ??= globalThis.foundry.utils.randomID();
    parent.effects.set(ef.id, ef);
    return ef;
  };
  /**
   * A dnd5e chat card already in the log, with the flags dnd5e reads: env.card({ activity, type: "attack", rolls, targets }).
   * type: "usage" (the use card) or a roll type ("attack", "damage", "save"...). The speaker is the activity's actor.
   */
  e.card = ({ activity = null, item = activity?.item ?? null, actor = item?.actor ?? null, type = "usage", targets = [], flags = {}, ...data } = {}) => {
    const dnd5e = { messageType: type === "usage" ? "usage" : "roll", targets };
    if (type !== "usage") dnd5e.roll = { type };
    if (item) dnd5e.item = { type: item.type, id: item.id, uuid: item.uuid };
    if (activity) dnd5e.activity = { type: activity.type, id: activity.id, uuid: activity.uuid };
    return e.message({ speaker: actor ? kit.ChatMessage.getSpeaker({ actor }) : {}, ...data, flags: { ...flags, dnd5e: { ...dnd5e, ...flags.dnd5e } } });
  };
}
