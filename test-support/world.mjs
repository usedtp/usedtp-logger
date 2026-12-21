// Test kit v2: installFoundry plus a world of documents that behave like Foundry v14's.
//   import { installWorld } from "usedtp-logger/test-kit";
//   const env = installWorld({ me: "p1" });
//   const hero = env.actor({ name: "Hero", owners: ["p1"], items: [{ name: "Dagger", type: "weapon" }] });
//   const scene = env.scene({ name: "Cave" }); const tok = env.token(scene, hero, { x: 100, y: 100 });
//   await hero.items.contents[0].update({ "flags.mod.-=old": null });   // fires preUpdateItem and updateItem
//   await env.settle();                                                  // waits for async hook handlers
//
// What it does like Foundry (each checked against real v14 by the live step "kit matches Foundry"):
//  - Document classes Actor, Item, Scene, TokenDocument, ChatMessage, ActiveEffect, Combat, Combatant, Macro, Folder,
//    JournalEntry and scene children (lights, walls, tiles, notes, drawings, regions, templates, sounds), with uuid,
//    parent, toObject() (keeps _id, includes embedded arrays), getFlag/setFlag/unsetFlag.
//  - create/update/delete, static or embedded, fire pre<Name> (false cancels) then <name>Document hooks with
//    (doc, data|changes, options, userId). update expands dotted keys, diffs, merges deeply and honours "-=key"
//    deletion. As in v14, hooks see a deleted key as key: ForcedDeletion (utils.isDeletion), not "-=key", and an update
//    that changes nothing fires preUpdate only and returns undefined. create drops _id unless { keepId: true }.
//  - Permissions: a user who does not own a document (GM excepted) gets an error on update or delete, as in Foundry.
//    Embedded documents and tokens use their actor's or parent's ownership. Chat messages belong to their author.
//  - fromUuid / fromUuidSync, ChatMessage.getSpeaker, Roll (see Roll below), deep mergeObject, expandObject.
//  - Hooks.callAll collects promises returned by async handlers and errors thrown by handlers: env.settle() waits for
//    them and throws the first error, so a broken handler fails the test instead of vanishing.
//  - globalThis.UsedtpLogger: forModule (the template diag.mjs path), gm (the real GM request helper), selfTest.register.
//
// More (1.15.0): settings defs and onChange, dialogs, targets, walls and grid, packs, dnd5e cards: world-more.mjs.
// Builders (env.actor, env.item, env.scene, env.token, env.message) set the world up without hooks or permission checks,
// as if it existed before the test. Code under test goes through the document API and gets hooks and checks.
import { installFoundry, OWNERSHIP, REPORT_OUTCOMES } from "./foundry-mock.mjs";
import * as U from "./utils.mjs";
import * as gmRequest from "../scripts/gm-request.mjs";
import { doors } from "../scripts/doors.mjs";
import { installMore, mathExpression, getSpeakerActor, Color } from "./world-more.mjs";

export { REPORT_OUTCOMES };

/** A Map with the Collection calls modules use. Iterates values, as Foundry's Collection does. */
export class Collection extends Map {
  find(fn) { for (const v of this.values()) if (fn(v)) return v; return undefined; }
  filter(fn) { return [...this.values()].filter(fn); }
  some(fn) { for (const v of this.values()) if (fn(v)) return true; return false; }
  every(fn) { for (const v of this.values()) if (!fn(v)) return false; return true; }
  map(fn) { return [...this.values()].map(fn); }
  reduce(fn, init) { return [...this.values()].reduce(fn, init); }
  getName(name) { return this.find(d => d.name === name); }
  get contents() { return [...this.values()]; }
  [Symbol.iterator]() { return this.values(); }
}

/** Embedded collections per document: name -> property. */
const EMBEDDED = {
  Actor: { Item: "items", ActiveEffect: "effects" },
  Item: { ActiveEffect: "effects" },
  Scene: {
    Token: "tokens", AmbientLight: "lights", Wall: "walls", Tile: "tiles", Note: "notes", Drawing: "drawings",
    Region: "regions", MeasuredTemplate: "templates", AmbientSound: "sounds"
  },
  Combat: { Combatant: "combatants" },
  JournalEntry: { JournalEntryPage: "pages" }
};
/** World collections: document name -> game property. */
const WORLD = { Actor: "actors", Item: "items", Scene: "scenes", ChatMessage: "messages", Combat: "combats", Macro: "macros", Folder: "folders", JournalEntry: "journal", User: "users" };

let env = null; // the world the document classes act on; set by installWorld

const userId = () => globalThis.game?.user?.id ?? null;
const isGM = user => !!user?.isGM;

/** Base document. Data lives in own enumerable properties; _id is data, id a getter. */
export class Document {
  static documentName = "Document";
  static get implementation() { return this; }
  static get metadata() { return { name: this.documentName, embedded: EMBEDDED[this.documentName] ?? {} }; }

  constructor(data = {}, { parent = null } = {}) {
    Object.defineProperty(this, "parent", { value: parent, writable: true, enumerable: false });
    for (const [name, prop] of Object.entries(EMBEDDED[this.documentName] ?? {})) {
      Object.defineProperty(this, prop, { value: new Collection(), writable: true, enumerable: false });
    }
    const { _id = null, id, ...rest } = U.deepClone(data);
    this._id = _id ?? id ?? null;
    this.flags = {};
    this.ownership = { default: OWNERSHIP.NONE };
    U.mergeObject(this, rest, { performDeletions: true });
    this._kitPrepare(true);
  }

  /** Schema work Foundry does on data (defaults, data classes); created: true when the document is built. */
  _kitPrepare(created) {}

  /**
   * The saved data. Foundry keeps it apart from live values: on v14 a token's x, y and elevation follow its move
   * animation (env.sliding). Here it is the document itself unless a test set it apart.
   */
  get _source() { return this._kitSource ?? this; }
  set _source(v) { Object.defineProperty(this, "_kitSource", { value: v, writable: true, configurable: true, enumerable: false }); }
  get documentName() { return this.constructor.documentName; }
  get id() { return this._id; }
  get uuid() {
    if (this.pack) return `Compendium.${this.pack}.${this.documentName}.${this.id}`;
    return this.parent ? `${this.parent.uuid}.${this.documentName}.${this.id}` : `${this.documentName}.${this.id}`;
  }
  get isEmbedded() { return !!this.parent; }
  get collection() { return this.parent ? this.parent.getEmbeddedCollection(this.documentName) : worldCollection(this.documentName); }

  /** Data copy with _id and embedded arrays, like Foundry's toObject(). */
  toObject() {
    const out = {};
    for (const [k, v] of Object.entries(this)) if (typeof v !== "function") out[k] = toData(v);
    for (const [name, prop] of Object.entries(EMBEDDED[this.documentName] ?? {})) out[prop] = this[prop].map(d => d.toObject());
    return out;
  }
  toJSON() { return this.toObject(); }
  clone(data = {}, { keepId = false } = {}) {
    const src = U.mergeObject(this.toObject(), data, { inplace: false, performDeletions: true });
    if (!keepId) delete src._id;
    return new this.constructor(src, { parent: this.parent });
  }

  /* permissions */
  getUserLevel(user = globalThis.game.user) {
    if (isGM(user)) return OWNERSHIP.OWNER;
    if (this.parent && this.parent.getUserLevel) return this.parent.getUserLevel(user);
    return this.ownership?.[user?.id] ?? this.ownership?.default ?? OWNERSHIP.NONE;
  }
  testUserPermission(user, level, { exact = false } = {}) {
    const want = typeof level === "string" ? OWNERSHIP[level] : level;
    const have = this.getUserLevel(user);
    return exact ? have === want : have >= want;
  }
  get permission() { return this.getUserLevel(globalThis.game.user); }
  get isOwner() { return this.testUserPermission(globalThis.game.user, "OWNER"); }
  get limited() { return this.getUserLevel(globalThis.game.user) === OWNERSHIP.LIMITED; }
  get visible() { return this.testUserPermission(globalThis.game.user, "OBSERVER"); }
  canUserModify(user, action = "update") { return isGM(user) || this.isOwnerFor(user); }
  isOwnerFor(user) { return this.testUserPermission(user, "OWNER"); }

  /* flags */
  getFlag(scope, key) { return U.getProperty(this.flags?.[scope] ?? {}, key); }
  setFlag(scope, key, value) { return this.update({ [`flags.${scope}.${key}`]: value }); }
  unsetFlag(scope, key) {
    const parts = key.split(".");
    const last = parts.pop();
    const path = ["flags", scope, ...parts].join(".");
    return this.update({ [`${path}.-=${last}`]: null });
  }

  /* embedded */
  getEmbeddedCollection(name) {
    const prop = EMBEDDED[this.documentName]?.[name];
    if (!prop) throw new Error(`${this.documentName} has no embedded ${name}`);
    return this[prop];
  }
  getEmbeddedDocument(name, id) { return this.getEmbeddedCollection(name).get(id); }
  createEmbeddedDocuments(name, data, options = {}) { return classFor(name).createDocuments(data, { ...options, parent: this }); }
  updateEmbeddedDocuments(name, updates, options = {}) { return classFor(name).updateDocuments(updates, { ...options, parent: this }); }
  deleteEmbeddedDocuments(name, ids, options = {}) { return classFor(name).deleteDocuments(ids, { ...options, parent: this }); }

  /* operations */
  static async create(data, options = {}) {
    const list = await this.createDocuments(Array.isArray(data) ? data : [data], options);
    return Array.isArray(data) ? list : list[0];
  }
  async update(changes = {}, options = {}) {
    const [doc] = await this.constructor.updateDocuments([{ ...changes, _id: this.id }], { ...options, parent: this.parent });
    return doc;
  }
  async delete(options = {}) {
    const [doc] = await this.constructor.deleteDocuments([this.id], { ...options, parent: this.parent });
    return doc;
  }

  static async createDocuments(list = [], { parent = null, keepId = false, temporary = false, ...options } = {}) {
    const user = globalThis.game.user;
    const name = this.documentName;
    const out = [];
    for (const raw of list) {
      const data = raw instanceof Document ? raw.toObject() : U.deepClone(raw);
      if (!keepId) { delete data._id; delete data.id; }
      const doc = new this(data, { parent });
      doc._id ??= globalThis.foundry.utils.randomID();
      const allowed = isGM(user) || (parent ? parent.isOwnerFor(user) : this.canUserCreate(user));
      if (!allowed) throw permission(user, "create", doc);
      if (globalThis.Hooks.call(`preCreate${name}`, doc, U.deepClone(data), options, user?.id) === false) continue;
      if (temporary) { out.push(doc); continue; }
      addTo(doc);
      env.created.push({ name, id: doc.id, parent: parent?.uuid ?? null, data: doc.toObject() });
      globalThis.Hooks.callAll(`create${name}`, doc, options, user?.id);
      out.push(doc);
    }
    return out;
  }
  /** Who may create a top-level document: GM only, except chat messages. */
  static canUserCreate(user) { return isGM(user); }

  static async updateDocuments(updates = [], { parent = null, diff = true, ...options } = {}) {
    const user = globalThis.game.user;
    const name = this.documentName;
    const out = [];
    for (const raw of updates) {
      const coll = parent ? parent.getEmbeddedCollection(name) : worldCollection(name);
      const doc = coll?.get(raw._id);
      if (!doc) throw new Error(`${name} "${raw._id}" does not exist${parent ? ` in ${parent.uuid}` : ""}`);
      if (!doc.canUserModify(user, "update")) throw permission(user, "update", doc);
      const { _id, ...rest } = U.expandObject(raw);
      const drop = c => { for (const k of Object.values(EMBEDDED[name] ?? {})) delete c[k]; return c; };
      let changes = U.markDeletions(drop(diff ? U.diffObject(doc.toObject(), rest) : rest));
      if (U.isEmpty(changes)) {
        // Foundry v14 fires preUpdate on an update that changes nothing (live self-test), then no update hook.
        const asked = U.markDeletions(drop(rest));
        asked._id = doc.id;
        if (globalThis.Hooks.call(`preUpdate${name}`, doc, asked, options, user?.id) === false) continue;
        const { _id: _a, ...more } = asked;
        changes = U.diffObject(doc.toObject(), more); // a preUpdate handler may have added a real change
        if (U.isEmpty(changes)) continue;
        changes._id = doc.id;
      } else {
        changes._id = doc.id;
        if (globalThis.Hooks.call(`preUpdate${name}`, doc, changes, options, user?.id) === false) continue;
      }
      const { _id: _, ...apply } = changes;
      U.mergeObject(doc, apply, { performDeletions: true });
      if (doc._kitSource && doc._kitSource !== doc) U.mergeObject(doc._kitSource, U.deepClone(apply), { performDeletions: true });
      doc._kitPrepare(false);
      env.updates.push({ name, id: doc.id, uuid: doc.uuid, changes: U.deepClone(changes) });
      globalThis.Hooks.callAll(`update${name}`, doc, changes, options, user?.id);
      out.push(doc);
    }
    return out;
  }

  static async deleteDocuments(ids = [], { parent = null, ...options } = {}) {
    const user = globalThis.game.user;
    const name = this.documentName;
    const out = [];
    for (const id of ids) {
      const coll = parent ? parent.getEmbeddedCollection(name) : worldCollection(name);
      const doc = coll?.get(id);
      if (!doc) throw new Error(`${name} "${id}" does not exist${parent ? ` in ${parent.uuid}` : ""}`);
      if (!doc.canUserModify(user, "delete")) throw permission(user, "delete", doc);
      if (globalThis.Hooks.call(`preDelete${name}`, doc, options, user?.id) === false) continue;
      coll.delete(id);
      env.deleted.push(id);
      globalThis.Hooks.callAll(`delete${name}`, doc, options, user?.id);
      out.push(doc);
    }
    return out;
  }
}

const permission = (user, action, doc) => new Error(`User ${user?.name ?? "?"} lacks permission to ${action} ${doc.documentName} [${doc.id}]`);
const toData = v => (v instanceof Document ? v.toObject() : v?.toJSON && !(U.isPlainObject(v)) ? v.toJSON() : Array.isArray(v) ? v.map(toData) : U.isPlainObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toData(x)])) : v);

function worldCollection(name) {
  const prop = WORLD[name];
  return prop ? globalThis.game[prop] : null;
}
function addTo(doc) {
  const coll = doc.parent ? doc.parent.getEmbeddedCollection(doc.documentName) : worldCollection(doc.documentName);
  if (!coll) throw new Error(`no collection for ${doc.documentName}`);
  coll.set(doc.id, doc);
}

const classes = new Map();
const classFor = name => {
  const c = classes.get(name);
  if (!c) throw new Error(`no document class ${name}`);
  return c;
};
function define(name, Base = Document, body = {}) {
  const C = { [name]: class extends Base { static documentName = name; } }[name];
  for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(body))) Object.defineProperty(C.prototype, k, d);
  classes.set(name, C);
  return C;
}

/** A derived value a test may set: the set value replaces the getter on that document. */
const own = (doc, name, value) => Object.defineProperty(doc, name, { value, writable: true, configurable: true, enumerable: false });
const hasPlayerOwner = actor => !!actor && globalThis.game.users.contents.some(u => !u.isGM && actor.testUserPermission(u, "OWNER"));

export const Actor = define("Actor", Document, {
  /** A player (not a GM) owns this actor. */
  get hasPlayerOwner() { return hasPlayerOwner(this); },
  set hasPlayerOwner(v) { own(this, "hasPlayerOwner", v); },
  /** Status ids of its enabled effects, as Foundry derives them. A test may set a Set instead. */
  get statuses() { return new Set(this.effects.filter(ef => !ef.disabled).flatMap(ef => [...(ef.statuses ?? [])])); },
  set statuses(v) { own(this, "statuses", v); },
  /** Tokens of this actor on the viewed scene. */
  getActiveTokens(linked = false, document = false) {
    const scene = globalThis.canvas?.scene ?? globalThis.game.scenes.viewed;
    const toks = scene ? scene.tokens.filter(t => t.actorId === this.id && (!linked || t.actorLink)) : [];
    return document ? toks : toks.map(t => t.object ?? t);
  }
});
export const Item = define("Item", Document, {
  get actor() { return this.parent instanceof Actor ? this.parent : null; }
});
export const ActiveEffect = define("ActiveEffect");
export const Scene = define("Scene", Document, {
  get isView() { return globalThis.game.scenes.viewed === this; },
  set isView(v) { own(this, "isView", v); }
});
export const TokenDocument = define("Token", Document, {
  get actor() { return globalThis.game.actors.get(this.actorId) ?? null; },
  get scene() { return this.parent; },
  get isLinked() { return !!this.actorLink; },
  set isLinked(v) { own(this, "isLinked", v); },
  get hasPlayerOwner() { return hasPlayerOwner(this.actor); },
  set hasPlayerOwner(v) { own(this, "hasPlayerOwner", v); },
  /** Center of the token in pixels, from data (x, y, width, height, elevation) or its own. */
  getCenterPoint(data = {}) {
    const size = this.parent?.grid?.size ?? 100;
    const d = { x: this.x, y: this.y, width: this.width, height: this.height, elevation: this.elevation, ...data };
    return { x: d.x + (d.width ?? 1) * size / 2, y: d.y + (d.height ?? 1) * size / 2, elevation: d.elevation ?? 0 };
  },
  /** Measures waypoints ({ x, y, elevation } top-left points) with canvas.grid.measurePath. */
  measureMovementPath(waypoints, options = {}) { return globalThis.canvas.grid.measurePath(waypoints.map(w => this.getCenterPoint(w)), options); },
  /** The canvas placeable, when this token's scene is on the canvas (env.view). */
  get object() { return globalThis.canvas?.scene === this.parent ? globalThis.canvas.tokens.get(this.id) ?? null : null; },
  getUserLevel(user = globalThis.game.user) {
    if (isGM(user)) return OWNERSHIP.OWNER;
    return this.actor?.getUserLevel(user) ?? OWNERSHIP.NONE;
  }
});
export const Combat = define("Combat", Document, {
  get combatant() { return this.combatants.get(this.current?.combatantId) ?? null; },
  /** As Foundry: the Scene document; toObject() keeps its id. Setting takes an id or a Scene. */
  get scene() { return this._sceneId ? globalThis.game.scenes.get(this._sceneId) ?? null : null; },
  set scene(v) { own(this, "_sceneId", typeof v === "string" ? v : v?.id ?? null); },
  toObject() { return { ...Document.prototype.toObject.call(this), scene: this._sceneId ?? null }; },
  /** As Foundry v14: combatStart with { round: 1, turn: 0 }, then that update. */
  async startCombat() {
    const updateData = { round: 1, turn: 0 };
    globalThis.Hooks.callAll("combatStart", this, updateData);
    await this.update(updateData);
    return this;
  }
});
export const Combatant = define("Combatant", Document, {
  get actor() { return this.token?.actor ?? globalThis.game.actors.get(this.actorId) ?? null; },
  get token() { return globalThis.game.scenes.get(this.sceneId)?.tokens.get(this.tokenId) ?? null; }
});
export const Macro = define("Macro");
export const Folder = define("Folder");
export const JournalEntry = define("JournalEntry");
export const JournalEntryPage = define("JournalEntryPage");
/** Foundry's WallDocument schema defaults (CONST.WALL_SENSE_TYPES.NORMAL is 20). */
const WALL_DEFAULTS = { move: 20, sight: 20, light: 20, sound: 20, door: 0, ds: 0, dir: 0 };
define("Wall", Document, { _kitPrepare(created) { if (created) for (const [k, v] of Object.entries(WALL_DEFAULTS)) this[k] ??= v; } });
/** An AmbientLight's config.color is a Color (.css) as in Foundry; toObject() keeps the string. */
define("AmbientLight", Document, {
  _kitPrepare() { const c = this.config?.color; if (c != null && !(c instanceof Color)) this.config.color = Color.from(c); }
});
for (const n of ["Tile", "Note", "Drawing", "Region", "MeasuredTemplate", "AmbientSound"]) define(n);

/** Chat messages: author is a User (its id in toObject()), owned by the author, created by anyone. */
export const ChatMessage = define("ChatMessage", Document, {
  getUserLevel(user = globalThis.game.user) {
    if (isGM(user) || this._author === user?.id) return OWNERSHIP.OWNER;
    return this.visibleTo(user) ? OWNERSHIP.OBSERVER : OWNERSHIP.NONE;
  },
  visibleTo(user) { return !this.whisper?.length || this.whisper.includes(user?.id) || this._author === user?.id || isGM(user); },
  get author() { return globalThis.game.users.get(this._author) ?? null; },
  set author(v) { Object.defineProperty(this, "_author", { value: typeof v === "string" ? v : v?.id ?? null, writable: true, enumerable: false, configurable: true }); },
  get isAuthor() { return this._author === userId(); },
  get visible() { return this.visibleTo(globalThis.game.user); },
  get isRoll() { return !!this.rolls?.length; },
  /** dnd5e: the activity, item and actor a card belongs to, from flags.dnd5e and the speaker. */
  getAssociatedActivity() { const u = this.flags?.dnd5e?.activity?.uuid; return u ? fromUuidSync(u) : null; },
  getAssociatedItem() {
    const u = this.flags?.dnd5e?.item?.uuid;
    return this.getAssociatedActivity()?.item ?? (u ? fromUuidSync(u) : null);
  },
  getAssociatedActor() { return getSpeakerActor(this.speaker) ?? this.getAssociatedItem()?.actor ?? null; },
  toObject() {
    return { ...Document.prototype.toObject.call(this), author: this._author };
  }
});
Object.defineProperty(ChatMessage.prototype, "_author", { value: null, writable: true, enumerable: false });
ChatMessage.canUserCreate = () => true;
ChatMessage.getSpeaker = ({ scene, actor, token, alias } = {}) => {
  const tok = token?.document ?? token ?? null;
  return {
    scene: (scene ?? tok?.parent ?? globalThis.game.scenes.viewed)?.id ?? null,
    actor: (actor ?? tok?.actor)?.id ?? null,
    token: tok?.id ?? null,
    alias: alias ?? tok?.name ?? actor?.name ?? globalThis.game.user?.name
  };
};
const createMessages = ChatMessage.createDocuments;
ChatMessage.createDocuments = function (list = [], options = {}) {
  return createMessages.call(this, list.map(d => {
    const data = d instanceof Document ? d.toObject() : { ...d };
    data.author ??= userId();
    if (Array.isArray(data.rolls)) data.rolls = data.rolls.map(r => (typeof r === "string" ? Roll.fromJSON(r) : r instanceof Roll ? r : Roll.fromData(r)));
    return data;
  }), options);
};

/**
 * Roll stub. env.queueRolls(…totals) sets what the next rolls come out as, in order. With nothing queued each die
 * rolls its average rounded up (d20 = 11, d6 = 4), so a test that forgot to queue still gets a stable number.
 * Formula support: NdM, numbers, + - * /, parentheses and @paths into the roll data. dnd5e D20Roll is not modelled.
 */
export class Roll {
  constructor(formula = "0", data = {}, options = {}) {
    this.formula = String(formula).replace(/@([\w.]+)/g, (_, p) => String(U.getProperty(data, p) ?? 0));
    this.data = data;
    this.options = options;
    this._evaluated = false;
    this._total = undefined;
    this.terms = [];
  }
  static create(formula, data, options) { return new this(formula, data, options); }
  static fromData(d) { const r = new this(d.formula, {}, d.options ?? {}); r._total = d.total; r._evaluated = d.evaluated ?? d.total !== undefined; r.terms = d.terms ?? []; return r; }
  static fromJSON(json) { return this.fromData(JSON.parse(json)); }
  get total() { return this._total; }
  get result() { return String(this._total); }
  get dice() { return this.terms.filter(t => t.faces); }
  get isDeterministic() { return !/\d*d\d+/i.test(this.formula); }
  evaluateSync() { return this.#evaluate(); }
  async evaluate() { return this.#evaluate(); }
  async roll() { return this.#evaluate(); }
  #evaluate() {
    if (this._evaluated) throw new Error("The Roll has already been evaluated");
    const queued = env?.rollQueue.length ? env.rollQueue.shift() : undefined;
    this.terms = [];
    const expr = this.formula.replace(/(\d*)d(\d+)/gi, (_, n, f) => {
      const number = Number(n || 1), faces = Number(f);
      const results = Array.from({ length: number }, () => ({ result: Math.ceil((faces + 1) / 2), active: true }));
      this.terms.push({ number, faces, results, get total() { return this.results.reduce((s, r) => s + r.result, 0); } });
      return `(${number * Math.ceil((faces + 1) / 2)})`;
    });
    const js = mathExpression(expr); // max, min, floor, ceil, round, abs as Foundry's Math terms
    if (js === null) throw new Error(`kit Roll cannot evaluate "${this.formula}"`);
    const computed = Number(Function(`"use strict"; return (${js || 0});`)());
    if (queued !== undefined && this.terms.length === 1 && this.terms[0].number === 1) this.terms[0].results[0].result += queued - computed;
    this._total = queued ?? computed;
    this._evaluated = true;
    env?.rolls.push(this);
    return this;
  }
  toJSON() { return { class: "Roll", formula: this.formula, total: this._total, evaluated: this._evaluated, terms: this.terms.map(t => ({ ...t })), options: this.options }; }
  async toMessage(messageData = {}, { create = true } = {}) {
    if (!this._evaluated) await this.evaluate();
    const data = { content: String(this.total), ...messageData, rolls: [this] };
    return create ? ChatMessage.create(data) : data;
  }
}

/** fromUuidSync for world and embedded documents: "Actor.a", "Actor.a.Item.i", "Scene.s.Token.t". */
export function fromUuidSync(uuid) {
  if (typeof uuid !== "string" || !uuid) return null;
  if (env?.uuids?.has(uuid)) return env.uuids.get(uuid);
  let parts = uuid.split(".");
  let doc;
  if (parts[0] === "Compendium") {
    if (parts.length < 5) return null;
    doc = globalThis.game.packs?.get(`${parts[1]}.${parts[2]}`)?.get(parts[4]) ?? null;
    parts = parts.slice(3);
  } else doc = worldCollection(parts[0])?.get(parts[1]) ?? null;
  if (parts.length % 2) return null;
  for (let i = 2; doc && i < parts.length; i += 2) {
    // dnd5e activities live in item.system.activities (env.activity), not in an embedded collection.
    if (parts[i] === "Activity") { doc = doc.system?.activities?.get?.(parts[i + 1]) ?? null; continue; }
    try { doc = doc.getEmbeddedCollection(parts[i]).get(parts[i + 1]) ?? null; } catch { return null; }
  }
  return doc;
}

/**
 * @param {object} [o] everything installFoundry takes, plus:
 * @param {string} [o.system] system id (default "dnd5e")
 * @returns the installFoundry env plus builders, settle(), fakeTimers(), queueRolls() and lists rolls, messages
 */
export function installWorld(o = {}) {
  const e = installFoundry(o);
  env = e;
  e.realGuard = true;
  e.pending = new Set();
  e.hookErrors = [];
  e.rollQueue = [];
  e.rolls = [];
  e.selfTests = [];

  // foundry.utils as Foundry has it (deep merge, expand, diff, "-=" deletion).
  Object.assign(globalThis.foundry.utils, {
    mergeObject: U.mergeObject, expandObject: U.expandObject, flattenObject: U.flattenObject, diffObject: U.diffObject,
    deepClone: U.deepClone, duplicate: U.duplicate, isEmpty: U.isEmpty, hasProperty: U.hasProperty, deleteProperty: U.deleteProperty,
    objectsEqual: U.objectsEqual, getProperty: U.getProperty, setProperty: U.setProperty, Collection
  });
  globalThis.Collection = Collection;
  globalThis.foundry.data = { ...globalThis.foundry.data, operators: { ...globalThis.foundry.data?.operators, ForcedDeletion: U.ForcedDeletion } };
  globalThis._del = U.DELETION; // v14 global: { key: _del } deletes key

  // Hooks as Foundry runs them: a throwing handler is reported and the others still run.
  const hooks = e.hooks;
  const run = (name, args, stopOnFalse) => {
    for (const h of [...hooks.values()]) {
      if (h.name !== name) continue;
      let r;
      try { r = h.fn(...args); } catch (err) { e.hookErrors.push({ hook: name, err }); continue; }
      if (r && typeof r.then === "function") {
        const p = Promise.resolve(r).catch(err => { e.hookErrors.push({ hook: name, err }); });
        e.pending.add(p);
        p.finally(() => e.pending.delete(p));
      }
      if (stopOnFalse && r === false) return false;
    }
    return true;
  };
  globalThis.Hooks.call = (name, ...args) => run(name, args, true);
  globalThis.Hooks.callAll = (name, ...args) => run(name, args, false);

  /** Waits for async hook handlers and queued callbacks, then throws the first hook error, if any. */
  e.settle = async ({ rounds = 20 } = {}) => {
    for (let quiet = 0, i = 0; i < rounds * 5 && quiet < 2; i++) {
      if (e.pending.size) { quiet = 0; await Promise.all([...e.pending]); }
      else quiet++;
      await new Promise(r => setImmediate(r));
    }
    if (e.hookErrors.length) {
      const [first] = e.hookErrors.splice(0);
      const err = new Error(`hook ${first.hook} threw: ${first.err?.message ?? first.err}`, { cause: first.err });
      throw err;
    }
  };

  /**
   * Fake setTimeout, setInterval and Date for one test: const clock = env.fakeTimers(t); await clock.advance(400).
   * setImmediate stays real, so settle() keeps working. node:test resets the mock when the test ends.
   */
  e.fakeTimers = (t, { now = 0 } = {}) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now });
    return {
      tick: ms => t.mock.timers.tick(ms),
      async advance(ms) { t.mock.timers.tick(ms); await e.settle(); }
    };
  };

  e.queueRolls = (...totals) => { e.rollQueue.push(...totals); };

  // World collections.
  const g = globalThis.game;
  const scenes = new Collection();
  Object.defineProperty(scenes, "viewed", { value: null, writable: true });
  Object.defineProperty(scenes, "active", { get() { return this.find(s => s.active) ?? null; } });
  Object.defineProperty(scenes, "current", { get() { return this.active; } });
  const combats = new Collection();
  Object.defineProperty(combats, "active", { get() { return this.find(c => c.active) ?? null; } });
  Object.assign(g, {
    actors: new Collection(), items: new Collection(), scenes, messages: new Collection(), combats,
    macros: new Collection(), folders: new Collection(), journal: new Collection()
  });
  Object.defineProperty(g, "combat", { get() { return combats.active; }, configurable: true });
  e.messages = g.messages;
  globalThis.canvas = { ready: false, scene: null, tokens: { placeables: [], controlled: [], get: () => undefined } };

  // Classes and globals.
  const docs = {
    Actor, Item, ActiveEffect, Scene, TokenDocument, ChatMessage, Combat, Combatant, Macro, Folder, JournalEntry, JournalEntryPage
  };
  for (const n of ["AmbientLight", "Wall", "Tile", "Note", "Drawing", "Region", "MeasuredTemplate", "AmbientSound"]) docs[`${n}Document`] = classes.get(n);
  Object.assign(globalThis, docs, { Roll, fromUuidSync, fromUuid: async uuid => fromUuidSync(uuid) });
  globalThis.foundry.documents = { ...docs, BaseActor: Actor, BaseItem: Item };
  globalThis.foundry.dice = { Roll };
  globalThis.getDocumentClass = name => classes.get(name) ?? null;
  for (const [name, C] of classes) globalThis.CONFIG[name] = { documentClass: C };
  globalThis.CONFIG.Dice = { rolls: [Roll] };

  // usedtp Logger where the template diag.mjs looks, with the real GM request helper.
  gmRequest._reset();
  gmRequest.configure({ logError: (moduleId, label, err, data) => e.logged.push({ module: moduleId, level: "error", msg: label, err, data }) });
  const loggerApi = g.modules.get("usedtp-logger")?.api;
  if (loggerApi) {
    Object.assign(loggerApi, {
      gm: { register: gmRequest.registerGMRequest, request: gmRequest.requestGM },
      doors,
      selfTest: { register: (moduleId, fn, options) => e.selfTests.push({ moduleId, fn, options }), isSandbox: () => false }
    });
    globalThis.UsedtpLogger = loggerApi;
  } else delete globalThis.UsedtpLogger;

  /* builders: the world as it was before the test; no hooks, no permission checks */
  const own = (owners = [], fallback = OWNERSHIP.NONE) => {
    const ownership = { default: fallback };
    for (const u of owners) ownership[u] = OWNERSHIP.OWNER;
    return ownership;
  };
  const build = (C, data, parent = null) => {
    const doc = new C(data, { parent });
    doc._id ??= globalThis.foundry.utils.randomID();
    addTo(doc);
    return doc;
  };

  /** An actor. owners: user ids with OWNER. items and effects: data arrays (an item's _id or id is kept). */
  e.actor = ({ owners, items = [], effects = [], ownership, ...data } = {}) => {
    const a = build(Actor, { type: "character", system: {}, ...data, ownership: ownership ?? own(owners) });
    for (const d of items) e.item(a, d);
    for (const d of effects) build(ActiveEffect, d, a);
    return a;
  };
  /** An item on an actor (or a world item when actor is null). */
  e.item = (actor, { effects = [], ...data } = {}) => {
    const it = build(Item, { type: "loot", system: {}, ...data }, actor);
    for (const d of effects) build(ActiveEffect, d, it);
    return it;
  };
  /** A scene. The first scene made is viewed (and on the canvas) unless view: false. */
  e.scene = ({ view, grid = {}, ...data } = {}) => {
    const s = build(Scene, { name: "Scene", width: 4000, height: 3000, active: false, ...data, grid: { size: 100, distance: 5, units: "ft", type: 1, ...grid } });
    if (view ?? !g.scenes.viewed) e.view(s);
    return s;
  };
  /** A token for actor on scene. */
  e.token = (scene, actor, data = {}) => build(TokenDocument, {
    name: actor?.name ?? "Token", actorId: actor?.id ?? null, actorLink: true, x: 0, y: 0, width: 1, height: 1, elevation: 0,
    disposition: 1, hidden: false, ...data
  }, scene);
  /**
   * A token still sliding to its saved spot: its live x, y and elevation are `at`, its _source keeps where it was
   * saved, as on Foundry v14 during the move animation. env.sliding(token, { x: 0, y: 0 }).
   */
  e.sliding = (token, at = {}) => {
    token._source = { ...token.toObject(), x: token.x, y: token.y, elevation: token.elevation };
    Object.assign(token, at);
    return token;
  };
  /** Any scene child: env.placeable(scene, "Wall", { c: [0,0,100,0] }). */
  e.placeable = (scene, name, data = {}) => build(classFor(name), data, scene);
  /** A chat message already in the log. */
  e.message = (data = {}) => build(ChatMessage, { author: userId(), content: "", whisper: [], speaker: {}, ...data });

  /**
   * Put a scene on the canvas: canvas.scene, canvas.grid, and canvas.tokens.placeables built from its tokens
   * ({ id, document, actor, name, x, y, w, h, center, controlled }). Canvas drawing is not modelled.
   */
  e.view = scene => {
    g.scenes.viewed = scene;
    const size = scene.grid.size;
    const distance = scene.grid.distance;
    const type = scene.grid.type ?? 1;
    const cache = new WeakMap();
    const user = () => g.user;
    /** A placeable on a layer: document, id, controlled, control(), release(). */
    const base = (doc, layer) => ({
      id: doc.id, document: doc, controlled: false, get scene() { return doc.parent; },
      control({ releaseOthers = true } = {}) { if (releaseOthers) layer.releaseAll(); this.controlled = true; return true; },
      release() { this.controlled = false; return true; }
    });
    const tokenPlaceable = (t, layer) => Object.assign(base(t, layer), {
      get actor() { return t.actor; }, get name() { return t.name; },
      get x() { return t.x; }, get y() { return t.y; }, get w() { return t.width * size; }, get h() { return t.height * size; },
      get center() { return { x: t.x + t.width * size / 2, y: t.y + t.height * size / 2 }; }, visible: !t.hidden,
      /** Token#isVisible for this browser: vision is not modelled, so GMs see all and players see tokens not hidden. A test may set it. */
      isVisible: !t.hidden || !!user()?.isGM,
      getCenterPoint(data = {}) { return t.getCenterPoint(data); },
      /** The users targeting this token. */
      get targeted() { return new Set(g.users.contents.filter(u => u.targets?.has(this))); },
      setTarget(targeted = true, { user: u = user(), releaseOthers = true } = {}) {
        const ids = releaseOthers ? [] : [...(u.targets ?? [])].map(p => p.id).filter(id => id !== t.id);
        if (targeted) ids.push(t.id);
        u.updateTokenTargets?.(ids);
      }
    });
    const layer = (coll, make) => {
      const L = {
        get placeables() { return coll().map(d => { if (!cache.has(d)) cache.set(d, make(d, L)); return cache.get(d); }); },
        get controlled() { return this.placeables.filter(p => p.controlled); },
        get: id => { const d = coll().find(x => x.id === id); return d ? L.placeables.find(p => p.document === d) : undefined; },
        releaseAll() { for (const p of this.placeables) p.controlled = false; }
      };
      return L;
    };
    /** Grid offset ({ i, j, k }) of a point ({ x, y, elevation }) or offset ({ i, j, k }). k counts grid units of height. */
    const offset = p => ("i" in p ? { i: p.i, j: p.j, k: p.k ?? 0 } : { i: Math.floor(p.y / size), j: Math.floor(p.x / size), k: Math.round((p.elevation ?? 0) / distance) });
    globalThis.canvas = {
      ready: true, scene,
      grid: {
        size, sizeX: size, sizeY: size, distance, units: scene.grid.units, type,
        isGridless: type === 0, isSquare: type === 1, isHexagonal: type > 1,
        getOffset: p => { const o = offset(p); return { i: o.i, j: o.j }; },
        getCenterPoint: c => { const o = offset(c); return { x: o.j * size + size / 2, y: o.i * size + size / 2 }; },
        getTopLeftPoint: c => { const o = offset(c); return { x: o.j * size, y: o.i * size }; },
        /**
         * As v14 measurePath on a square grid with 5e diagonals (each diagonal step costs 1), height included;
         * gridless measures straight lines. Returns { distance, cost, spaces, diagonals, waypoints, segments }.
         */
        measurePath(waypoints = []) {
          const segments = [];
          for (let n = 1; n < waypoints.length; n++) {
            const a = waypoints[n - 1], b = waypoints[n];
            let spaces, dist;
            if (type === 0 && !("i" in a)) {
              const px = Math.hypot(b.x - a.x, b.y - a.y, ((b.elevation ?? 0) - (a.elevation ?? 0)) / distance * size);
              spaces = px / size; dist = spaces * distance;
            } else {
              const p = offset(a), q = offset(b);
              spaces = Math.max(Math.abs(q.i - p.i), Math.abs(q.j - p.j), Math.abs(q.k - p.k));
              dist = spaces * distance;
            }
            segments.push({ from: a, to: b, distance: dist, cost: dist, spaces });
          }
          const sum = k => segments.reduce((s, x) => s + x[k], 0);
          let run = 0;
          const points = waypoints.map((w, n) => { if (n) run += segments[n - 1].distance; return { ...w, distance: run, cost: run }; });
          return { distance: sum("distance"), cost: sum("cost"), spaces: sum("spaces"), diagonals: 0, waypoints: points, segments };
        }
      },
      dimensions: { size, distance, width: scene.width, height: scene.height, sceneWidth: scene.width, sceneHeight: scene.height },
      walls: null, lighting: null
    };
    globalThis.canvas.tokens = layer(() => scene.tokens.contents, tokenPlaceable);
    globalThis.canvas.walls = layer(() => scene.walls.contents, base);
    globalThis.canvas.lighting = layer(() => scene.lights.contents, base);
    return globalThis.canvas;
  };

  installMore(e, { Collection, Document, Item, ActiveEffect, ChatMessage, Roll, classes });
  return e;
}
