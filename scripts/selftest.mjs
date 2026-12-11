import { MODULE_ID, get as getLogger } from "./core.mjs";

/*
 * usedtp self-test: live tests that run inside Foundry, so a module update is checked without anyone at the keyboard.
 *
 * A module registers one suite:
 *   UsedtpLogger.selfTest.register("my-module", async t => {
 *     const scene = await t.scene();
 *     await t.step("does the thing", async () => { t.ok(condition, "what should be true"); });
 *   });
 *
 * The active GM's browser runs each suite once per module version, shortly after loading the world. It works in a
 * hidden sandbox (scene, actors, combat, chat cards) that it removes afterwards. Results go to usedtp Logger under
 * the module's name (failures as errors) and a summary is whispered to the GM.
 */

const suites = new Map();

/**
 * Settings that make a roll wait for a person to type a die result. Turned off in this browser while a suite runs,
 * then restored. Physical Dice Rolls: "Manual Roll Mode" 0 = Never. Core: per-die manual fulfillment.
 */
const DICE_ENTRY_OVERRIDES = [
  { namespace: "physical-dice-rolls", key: "manualRollMode", value: 0, module: "physical-dice-rolls" },
  { namespace: "core", key: "diceConfiguration", value: {} }
];
const AUTO_DELAY_MS = 8000;
const LOCK_MS = 700;
const STEP_TIMEOUT_MS = 30000;
const FOLDER = "usedtp self-test";
/** Flag scope that marks what a run made (flags["usedtp-logger"].run = runId), so a resumed run can remove a lost run's leftovers. */
const FLAG_SCOPE = MODULE_ID;
const CLIENT = Math.random().toString(36).slice(2, 10);
let running = false;
/** True while dryRun has a branch suite registered (B55). */
let dryRunning = false;
/*
 * Ids of every actor a suite made in this browser, kept until the page reloads. A module can post a card about a
 * sandbox actor late (after a debounce or a compendium lookup), when the suite and its cleanup are over.
 * While a suite runs, no card is removed: later steps need them (an enchantment applied from its usage card).
 */
const sandboxActors = new Set();
let sweeping = false;
let activeSuites = 0;

function sweepSandboxCards() {
  if (sweeping) return;
  sweeping = true;
  Hooks.on("createChatMessage", async m => {
    if (activeSuites || !game.user?.isGM || !sandboxActors.has(m.speaker?.actor)) return;
    try {
      await game.messages.get(m.id)?.delete();
    } catch (err) {
      // The suite's own cleanup may have removed it first.
      if (game.messages.get(m.id)) getLogger(MODULE_ID).warn("self-test card not removed", { messageId: m.id, error: err?.message });
    }
  });
}

const setting = (key, fallback) => { try { return game.settings.get(MODULE_ID, key); } catch (err) { return fallback; } };
const wait = ms => new Promise(r => setTimeout(r, ms));

/** Settles with `promise`, or rejects with an AssertionError(msg) after ms. Always clears its timer. */
export function withTimeout(promise, ms, msg) {
  let timer;
  const limit = new Promise((_, rej) => { timer = setTimeout(() => rej(new AssertionError(msg)), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

export function registerSettings() {
  game.settings.register(MODULE_ID, "selfTestAuto", {
    name: "USEDTPLOG.selfTest.auto.name", hint: "USEDTPLOG.selfTest.auto.hint",
    scope: "world", config: true, type: Boolean, default: true
  });
  game.settings.register(MODULE_ID, "selfTestState", { scope: "world", config: false, type: Object, default: {} });
  game.settings.register(MODULE_ID, "selfTestLock", { scope: "world", config: false, type: Object, default: {} });
}

/** Register a module's live test suite. */
export function register(moduleId, suite, { title } = {}) {
  if (typeof suite !== "function") throw new Error(`${moduleId}: self-test suite must be a function`);
  suites.set(moduleId, { suite, title: title ?? game.modules?.get(moduleId)?.title ?? moduleId });
}

export const registeredSuites = () => [...suites.keys()];

class AssertionError extends Error {}
/** Thrown by t.notRun: the step is recorded as not run, never as passed (B85). */
class NotRunError extends Error {}

const newRunId = () => globalThis.foundry?.utils?.randomID?.() ?? Math.random().toString(36).slice(2, 18);
const passedCount = steps => steps.filter(s => s.pass === true).length;
const failedCount = steps => steps.filter(s => s.pass === false).length;
const notRunOf = steps => steps.filter(s => s.notRun !== undefined).map(s => ({ name: s.name, reason: s.notRun }));

/** Everything a suite gets: steps, checks, and a sandbox it does not have to clean up. */
export class TestContext {
  constructor(moduleId, { runId = newRunId(), layout = false } = {}) {
    this.moduleId = moduleId;
    this.runId = runId;
    /** True when the run asked for the steps a dry run normally leaves out (dryRun({ layout: true }), B84). */
    this.layout = layout;
    /** A suite may set this to `async id => differences`, run after each feature. Anything listed fails the run. */
    this.afterFeature = null;
    /** Parts file of this run, the ids skipped because their saved part passed, and what those parts had not run. */
    this.parts = null;
    this.resume = false;
    this.resumed = [];
    this.resumedNotRun = [];
    /** The parts as saved before this run: only these can be resumed, never one this run saved itself. */
    this.saved = {};
    this.steps = [];
    this.skipped = null;
    this.created = [];
    this.messages = new Set();
    this.restore = [];
    /** Feature ids to run (null: all), the ids that ran, and every id the suite reached (B80). */
    this.only = null;
    this.features = [];
    this.reached = new Set();
    /** A rerun of single steps (B96): the asked entries (null: every step), and which names a feature step reached. */
    this.stepList = null;
    this.found = new Set();
    /** upTo entries not reached yet: a feature with one waiting runs every step in order. */
    this.waiting = [];
    /** The feature the current step runs in, null for setup. */
    this.inFeature = null;
  }

  /** One feature of a suite. Steps outside any feature are setup and always run. A feature not in `only` is skipped whole. */
  async feature(id, fn) {
    this.reached.add(id);
    if (this.only && !this.only.includes(id)) return;
    // A run of single steps keeps its own part: it never counts as the feature passing, and never reads the feature's.
    const key = this.stepList ? `${id}@steps` : id;
    if (this.resumed.includes(key)) return;
    const first = !this.features.includes(id);
    const list = this.stepList ? stepKeys(this.stepList) : null;
    const saved = this.resume && first ? this.saved[key] : null;
    if (saved && saved.failed === 0 && !(this.layout && saved.notRun) && (!list || JSON.stringify(saved.steps) === JSON.stringify(list))) {
      this.resumed.push(key);
      this.resumedNotRun.push(...(saved.notRunSteps ?? []));
      for (const name of saved.found ?? []) {
        this.found.add(name);
        this.reach(id, name);
      }
      return;
    }
    if (first) this.features.push(id);
    // A part about to run again loses its old pass first: a run lost half way must not leave it behind.
    if (first && this.parts?.parts?.[key]) { delete this.parts.parts[key]; await this.savePart(); }
    const from = this.steps.length;
    const start = Date.now();
    let crashed = true;
    const outer = this.inFeature;
    this.inFeature = id;
    try {
      await fn();
      crashed = false;
    } finally {
      this.inFeature = outer;
      await this.checkLeftBehind(id);
      const mine = this.steps.slice(from);
      if (this.parts) {
        // A feature that skipped the suite proved nothing: it keeps no part. A second block of one id adds to the first.
        if (this.skipped) delete this.parts.parts[key];
        else {
          const before = first ? null : this.parts.parts[key];
          const notRun = [...(before?.notRunSteps ?? []), ...notRunOf(mine)];
          this.parts.parts[key] = {
            passed: (before?.passed ?? 0) + passedCount(mine), failed: (before?.failed ?? 0) + failedCount(mine) + (crashed ? 1 : 0),
            notRun: notRun.length, notRunSteps: notRun, ms: (before?.ms ?? 0) + Date.now() - start, at: new Date().toISOString(),
            ...(list ? { steps: list, found: [...new Set([...(before?.found ?? []), ...mine.map(s => s.name).filter(n => this.asked(id, n))])] } : {})
          };
        }
        await this.savePart();
      }
    }
  }

  async checkLeftBehind(id) {
    if (!this.afterFeature) return;
    const name = `left behind: ${id}`;
    let diff;
    try {
      diff = await withTimeout(this.afterFeature(id), STEP_TIMEOUT_MS, "afterFeature timed out");
    } catch (err) {
      this.steps.push({ name, feature: id, pass: false, error: `afterFeature failed: ${err?.message ?? err}`, stack: err?.stack });
      return;
    }
    const list = [].concat(diff ?? []).filter(Boolean);
    if (list.length) this.steps.push({ name, feature: id, pass: false, error: list.join("; ") });
  }

  async savePart() {
    try { await saveParts(this.parts); } catch (err) { await getLogger(this.moduleId).warn("self-test parts not saved", { moduleId: this.moduleId, error: err?.message }); }
  }

  /* checks */
  ok(condition, message) { if (!condition) throw new AssertionError(message ?? "expected true"); }
  equal(actual, expected, message) {
    if (actual !== expected) throw new AssertionError(`${message ?? "values differ"}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
  skip(reason) { this.skipped = String(reason ?? "skipped"); }
  /** Inside a step: this check cannot run here. The step is recorded as not run with the reason. */
  notRun(reason) { throw new NotRunError(String(reason ?? "not run")); }

  /** Poll until fn returns something truthy. */
  async waitFor(fn, { timeout = 5000, interval = 100, message = "condition" } = {}) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const v = await fn();
      if (v) return v;
      await wait(interval);
    }
    throw new AssertionError(`timed out waiting for ${message}`);
  }

  /** Is this step of this feature one of the asked ones? */
  asked(feature, name) {
    return !!this.stepList?.some(e => e.name === name && (!e.feature || e.feature === feature));
  }

  /** An asked step was reached: its upTo entry no longer waits. */
  reach(feature, name) {
    this.waiting = this.waiting.filter(e => !(e.name === name && (!e.feature || e.feature === feature)));
  }

  /**
   * Whether a step runs. Setup always does. In a run of single steps, a feature step runs when it is asked for, or when
   * an upTo entry for its feature has not been reached yet.
   */
  wanted(name) {
    const feature = this.inFeature;
    if (!this.stepList || feature === null) return true;
    if (this.asked(feature, name)) {
      this.found.add(name);
      this.reach(feature, name);
      return true;
    }
    return this.waiting.some(e => !e.feature || e.feature === feature);
  }

  /** One named check. A failure is recorded and the suite carries on. */
  async step(name, fn) {
    if (!this.wanted(name)) return;
    this.current = name;
    const feature = this.inFeature;
    const start = Date.now();
    try {
      await withTimeout(Promise.resolve().then(fn), STEP_TIMEOUT_MS, "step timed out");
      this.steps.push({ name, feature, pass: true, ms: Date.now() - start });
    } catch (err) {
      if (err instanceof NotRunError) this.steps.push({ name, feature, pass: null, notRun: err.message, ms: Date.now() - start });
      else this.steps.push({ name, feature, pass: false, ms: Date.now() - start, error: err?.message ?? String(err), stack: err?.stack });
    }
  }

  /* sandbox */
  track(doc) { if (doc) this.created.push(doc); return doc; }

  /** Creation data with this run's flag added. */
  marked(data) {
    return { ...data, flags: { ...data.flags, [FLAG_SCOPE]: { ...data.flags?.[FLAG_SCOPE], run: this.runId } } };
  }

  async folder(type) {
    const existing = game.folders.find(f => f.type === type && f.name === FOLDER);
    if (existing) return existing;
    return this.track(await Folder.create({ name: FOLDER, type }));
  }

  /** A hidden scene, viewed only by this GM browser while the suite runs. */
  async scene(data = {}) {
    const folder = await this.folder("Scene");
    const scene = this.track(await Scene.create(this.marked({
      name: `${FOLDER}: ${this.moduleId}`, folder: folder.id, navigation: false,
      width: 1400, height: 1000, padding: 0, grid: { size: 100 }, ownership: { default: 0 }, ...data
    })));
    const previous = game.scenes.viewed;
    if (previous && previous.id !== scene.id) this.restore.push(() => previous.view());
    await scene.view();
    await this.waitFor(() => canvas?.ready && canvas.scene?.id === scene.id, { timeout: 15000, message: "sandbox scene" });
    this.sceneDoc = scene;
    return scene;
  }

  async actor(data) {
    const folder = await this.folder("Actor");
    const actor = this.track(await Actor.create(this.marked({ ownership: { default: 0 }, ...data, folder: folder.id })));
    if (actor) sandboxActors.add(actor.id);
    return actor;
  }

  /** Copy items by name from a compendium onto an actor. */
  async items(actor, packId, names) {
    const pack = game.packs.get(packId);
    if (!pack) throw new AssertionError(`compendium ${packId} not found`);
    const index = await pack.getIndex();
    const data = [];
    for (const name of [].concat(names)) {
      const entry = index.find(e => e.name === name);
      if (!entry) throw new AssertionError(`${name} not in ${packId}`);
      data.push((await pack.getDocument(entry._id)).toObject());
    }
    return actor.createEmbeddedDocuments("Item", data);
  }

  /** Place a token for an actor on the sandbox scene and wait for it to be drawn. */
  async token(actor, { x = 100, y = 100 } = {}) {
    const scene = this.sceneDoc;
    if (!scene) throw new AssertionError("call t.scene() first");
    const data = (await actor.getTokenDocument({ x, y })).toObject();
    const [doc] = await scene.createEmbeddedDocuments("Token", [data]);
    await this.waitFor(() => doc.object, { message: `token for ${actor.name}` });
    return doc;
  }

  /** Start a combat on the sandbox scene. Combatants act in the order given. */
  async combat(tokens) {
    const scene = this.sceneDoc;
    const combat = this.track(await Combat.create(this.marked({ scene: scene.id, active: true })));
    await combat.createEmbeddedDocuments("Combatant", tokens.map((t, i) => ({
      tokenId: t.id, sceneId: scene.id, actorId: t.actorId, initiative: 100 - i
    })));
    await combat.startCombat();
    // Core records token movement only for the combat the tracker shows. Another started combat in the world
    // (for example one not linked to a scene) can be shown instead, so show this one and switch back afterwards.
    const shown = ui.combat?.viewed ?? null;
    if (game.combat?.id !== combat.id) ui.combat?.initialize?.({ combat, render: false });
    this.restore.push(() => ui.combat?.initialize?.({ combat: shown, render: true }));
    return combat;
  }

  /** Target exactly this token, as a player would. */
  target(tokenDoc) {
    for (const t of [...game.user.targets]) t.setTarget(false, { releaseOthers: false });
    tokenDoc.object.setTarget(true, { releaseOthers: true });
  }

  /** Make every die land on the same value (0 to 1). 0.53 gives an 11 on a d20. Undone after the suite. */
  fixDice(u = 0.53) {
    const original = CONFIG.Dice.randomUniform;
    CONFIG.Dice.randomUniform = () => u;
    this.restore.push(() => { CONFIG.Dice.randomUniform = original; });
  }

  /* ---- Shared test kit (1.2.0). Helpers modules used to copy between their test files, with the known traps built in. ---- */

  pause(ms = 150) { return wait(ms); }

  /**
   * Poll until fn returns something truthy, 10 s by default. `message` is text or a function; a function is read at
   * the moment of the timeout, so the failure says what the state was then (positions, cards, flags).
   */
  async until(fn, message = "condition", { timeout = 10000, interval = 100 } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() >= end) break;
      await wait(interval);
    }
    let text;
    try { text = typeof message === "function" ? message() : message; } catch (err) { text = `condition (state unreadable: ${err?.message})`; }
    throw new AssertionError(`timed out waiting for ${text}`);
  }

  gridSize(doc) { return doc?.parent?.grid?.size ?? this.sceneDoc?.grid?.size ?? globalThis.canvas?.grid?.size ?? 100; }

  /** "Test Fighter at 3,2 up 0": the stored position in grid squares. doc.x follows the animation, _source does not. */
  where(doc) {
    const g = this.gridSize(doc);
    const s = doc._source;
    return `${doc.name} at ${s.x / g},${s.y / g} up ${s.elevation ?? 0}`;
  }

  /**
   * Wait until a token has finished moving. With `at` ({ col, row }, optional `elevation`), first wait for the stored
   * position to get there. Then, always, a second wait: the shown position has caught up with the stored one and
   * neither has changed for `quiet` ms. Asserting right after the first wait races the animation.
   */
  async settle(doc, { at = null, timeout = 10000, quiet = 300, interval = 50 } = {}) {
    const g = this.gridSize(doc);
    if (at) {
      await this.until(() => doc._source.x === at.col * g && doc._source.y === at.row * g
        && (at.elevation === undefined || doc._source.elevation === at.elevation),
      () => `${this.where(doc)}, expected ${at.col},${at.row}${at.elevation === undefined ? "" : ` up ${at.elevation}`}`, { timeout, interval });
    }
    let key = null;
    let since = 0;
    await this.until(() => {
      const s = doc._source;
      const k = `${s.x},${s.y},${s.elevation}`;
      if (k !== key || doc.x !== s.x || doc.y !== s.y) { key = k; since = Date.now(); return false; }
      return Date.now() - since >= quiet;
    }, () => `${doc.name} settled (stored at ${doc._source.x / g},${doc._source.y / g}, shown at ${doc.x / g},${doc.y / g})`, { timeout, interval });
    return doc;
  }

  /** A wall on the sandbox scene, in grid squares. Only `c` also blocks sight: pass { sight: 0, light: 0 } to test movement alone. */
  async wallAt(x1, y1, x2, y2, data = {}) {
    const scene = this.sceneDoc;
    if (!scene) throw new AssertionError("call t.scene() first");
    const g = scene.grid?.size ?? 100;
    const [wall] = await scene.createEmbeddedDocuments("Wall", [{ c: [x1 * g, y1 * g, x2 * g, y2 * g], ...data }]);
    return wall;
  }

  async effectOn(actor, data) {
    const [effect] = await actor.createEmbeddedDocuments("ActiveEffect", [data]);
    return effect;
  }

  /**
   * Remove an actor's effects that pass `test`. Returns how many matched. An effect another copy already deleted
   * (a dry run has two copies listening) is not an error; one still there afterwards is.
   */
  async dropEffects(actor, test = () => true) {
    const ids = Array.from(actor.effects).filter(test).map(e => e.id);
    const present = ids.filter(id => actor.effects.has(id));
    if (present.length) {
      try { await actor.deleteEmbeddedDocuments("ActiveEffect", present); } catch (err) {
        const left = present.filter(id => actor.effects.has(id));
        if (left.length) throw new AssertionError(`effects not removed from ${actor.name}: ${left.join(", ")} (${err?.message})`);
      }
    }
    return ids.length;
  }

  /** Ids of every chat card now. Pass it to newCard. */
  messageIds() { return new Set(game.messages.contents.map(m => m.id)); }

  /** The newest card not in `before` that passes `test`. On timeout, lists the new cards (type and flag scopes). */
  newCard(before, test = () => true, { what = "card", timeout, interval } = {}) {
    const fresh = () => game.messages.contents.filter(m => !before.has(m.id));
    return this.until(() => fresh().findLast(test),
      () => `new ${what}; new cards: ${fresh().map(m => `${m.type ?? "base"} [${Object.keys(m.flags ?? {}).join(",")}]`).join(", ") || "none"}`,
      { timeout, interval });
  }

  /**
   * Use an activity without dialogs. The item is found by name, never by position (documents made together come
   * back in any order). `which` is the activity id, name or type. Returns dnd5e's usage results ({ message, ... }).
   */
  async useActivity(actor, itemName, which, { usage = {}, dialog = {}, message = {} } = {}) {
    const all = [...actor.items];
    const items = all.filter(i => i.name === itemName);
    if (!items.length) throw new AssertionError(`no item "${itemName}" on ${actor.name}; items: ${all.map(i => i.name).join(", ") || "none"}`);
    const list = item => Array.from(item.system?.activities ?? []);
    const pick = item => item.system?.activities?.get?.(which) ?? list(item).find(a => a.name === which) ?? list(item).find(a => a.type === which);
    const item = items.find(pick);
    if (!item) {
      throw new AssertionError(`no activity "${which}" on "${itemName}"; it has: ${items.flatMap(list).map(a => `${a.name} (${a.type}, ${a.id})`).join(", ") || "none"}`);
    }
    return pick(item).use({ subsequentActions: false, consume: false, ...usage }, { configure: false, ...dialog }, message);
  }

  /**
   * Click the first element matching `selector` that is visible and enabled. click() also fires on hidden buttons,
   * so hidden ones (offsetParent null and no layout box) are never clicked. On timeout, says how many were hidden or disabled.
   */
  async press(selector, { root = null, label = null, timeout = 10000, interval = 100 } = {}) {
    const all = () => [...((root ?? globalThis.document)?.querySelectorAll(selector) ?? [])];
    const shown = el => el.offsetParent !== null || (el.getClientRects?.().length ?? 0) > 0;
    const button = await this.until(() => all().find(el => shown(el) && !el.disabled), () => {
      const found = all();
      const hidden = found.filter(el => !shown(el)).length;
      const disabled = found.filter(el => shown(el) && el.disabled).length;
      return `${label ? `${label} (${selector})` : selector} visible and enabled; ${found.length ? `${hidden} hidden, ${disabled} disabled` : "none on the page"}`;
    }, { timeout, interval });
    button.click();
    return button;
  }

  /**
   * Press a button on a chat card. Opens the chat tab first so the card is drawn; a collapsed sidebar is expanded
   * for the press and collapsed again (v14 ui.sidebar.expanded / expand / collapse). Does not wait for what the button does.
   */
  async cardButton(message, action, options = {}) {
    const collapsed = ui.sidebar?.expanded === false;
    if (collapsed) ui.sidebar.expand();
    try {
      ui.chat?.activate?.();
      return await this.press(`[data-message-id="${message.id}"] button[data-action="${action}"]`, { label: `card button "${action}"`, ...options });
    } finally {
      if (collapsed) ui.sidebar.collapse();
    }
  }

  async removeMessages() {
    for (const id of this.messages) {
      this.messages.delete(id);
      try { await game.messages.get(id)?.delete(); } catch (err) { /* already gone */ }
    }
  }

  /** Remove everything the suite made, newest first. */
  async cleanup() {
    for (const fn of this.restore.reverse()) { try { await fn(); } catch (err) { /* best effort */ } }
    await this.removeMessages();
    for (const doc of this.created.reverse()) {
      try { if (doc.collection?.has?.(doc.id) ?? true) await doc.delete(); } catch (err) { /* already gone */ }
    }
  }
}

/** Turn off manual dice entry for the run. Returns a function that restores every changed setting. */
async function overrideDiceEntry() {
  const undo = [];
  for (const o of DICE_ENTRY_OVERRIDES) {
    if (o.module && !game.modules?.get(o.module)?.active) continue;
    if (!game.settings.settings?.has?.(`${o.namespace}.${o.key}`)) continue;
    try {
      const before = game.settings.get(o.namespace, o.key);
      await game.settings.set(o.namespace, o.key, o.value);
      undo.push(() => game.settings.set(o.namespace, o.key, before));
    } catch (err) { /* setting not writable here */ }
  }
  return async () => { for (const fn of undo.reverse()) { try { await fn(); } catch (err) { /* best effort */ } } };
}

/**
 * The version in the module's installed module.json file. Foundry keeps the manifest it read when the world
 * launched, so after files are replaced on the server a browser reload loads the new scripts while
 * game.modules still shows the old version. Reading the file lets a reload, not a restart, start the self-test.
 * Falls back to the loaded version when the file cannot be read.
 */
export async function installedVersion(moduleId) {
  const loaded = game.modules?.get(moduleId)?.version ?? "?";
  try {
    const res = await fetch(`/modules/${moduleId}/module.json`, { cache: "no-store" });
    if (!res.ok) return loaded;
    return (await res.json())?.version ?? loaded;
  } catch (err) {
    return loaded;
  }
}

/* ---------- Result files (B57): read by Claude over SSH, so no screenshot is needed ---------- */

const RESULT_DIR = "usedtp-logs/selftest";
const RED = /does not exist|failed\. Logged/i;
const madeResultDirs = new Set();

/** Which copy raised a warning: a dry-run branch (blob or jsDelivr import) or an installed module. */
export function traceSource(stack) {
  const s = String(stack ?? "");
  if (/blob:|cdn\.jsdelivr\.net/.test(s)) return "branch";
  const m = /\/modules\/([^/]+)\//.exec(s);
  return m ? `installed: ${m[1]}` : "other";
}

/** Document types whose deletes are recorded, so a "does not exist" warning can say who deleted it first. */
const TRACED_DELETES = ["ActiveEffect", "ChatMessage", "Item", "Token", "Combatant", "Actor", "Wall"];

/**
 * Record red notifications (errors, and "does not exist" / "failed. Logged." warnings) while a suite runs, with the
 * step and the copy that raised them. A warning naming a document id also lists every delete of that id in the run
 * (B55, from the old Flight Plan dry-run macro): two copies deleting the same effect show as two entries.
 */
function watchRedWarnings(stepName = () => null) {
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

const stamp = iso => iso.slice(0, 19).replace(/-/g, "").replace(/:/g, "").replace("T", "-");

async function uploadJson(name, body) {
  const FP = foundry.applications.apps.FilePicker.implementation ?? foundry.applications.apps.FilePicker;
  const parts = RESULT_DIR.split("/");
  for (let i = 1; i <= parts.length; i++) {
    const p = parts.slice(0, i).join("/");
    if (madeResultDirs.has(p)) continue;
    let exists = false;
    try { await FP.browse("data", p); exists = true; } catch (err) { exists = false; }
    if (!exists) { try { await FP.createDirectory("data", p, {}); } catch (err) { /* made elsewhere */ } }
    madeResultDirs.add(p);
  }
  const res = await FP.upload("data", RESULT_DIR, new File([JSON.stringify(body, null, 1)], name, { type: "application/json" }), {}, { notify: false });
  if (res === false) throw new Error(`upload refused: ${name}`);
}

async function saveResult(result) {
  const label = String(result.tag ?? result.version).replace(/[^\w.-]/g, "_");
  for (const name of [`${result.moduleId}-${label}-${stamp(result.at)}.json`, `${result.moduleId}-latest.json`]) await uploadJson(name, result);
}

/* ---------- Parts (B85): which features of this commit or version already passed, so a run can be resumed ---------- */

const partsName = moduleId => `${moduleId}-parts.json`;
const saveParts = file => uploadJson(partsName(file.moduleId), file);

/** The parts file of this commit (dry run) or version (installed). Another one's file is not used and gets replaced. */
async function loadParts({ moduleId, runId, version, sha, kind, tag }) {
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
const RUN_COLLECTIONS = ["messages", "combats", "scenes", "actors"];

/** Delete every document an earlier run made and did not remove. Documents with no run flag are never touched. */
export async function sweepRuns(runId) {
  const swept = [];
  for (const key of RUN_COLLECTIONS) {
    for (const doc of Array.from(game[key]?.contents ?? game[key] ?? [])) {
      const run = doc?.flags?.[FLAG_SCOPE]?.run;
      if (!run || run === runId) continue;
      try { await doc.delete(); swept.push(doc.id); } catch (err) {
        await getLogger(MODULE_ID).warn("self-test leftover not removed", { collection: key, id: doc.id, error: err?.message });
      }
    }
  }
  return swept;
}

/** `only` is null (everything) or a list of feature ids. An empty list would run no feature and pass. */
function checkOnly(only) {
  if (only === undefined || only === null) return null;
  if (!Array.isArray(only) || !only.length || only.some(id => typeof id !== "string" || !id)) throw new Error("only must be a non-empty list of feature ids, such as [\"bar\"]");
  return [...only];
}

/**
 * `steps` is null (every step) or a list of step names, each alone or { name, upTo: true, feature? }. upTo for the whole
 * call makes every entry an upTo entry.
 */
function checkSteps(steps, only, upTo) {
  if (steps === undefined || steps === null) return null;
  if (!only) throw new Error("steps needs only: the features that hold the steps");
  const list = Array.isArray(steps) ? steps.map(s => (typeof s === "string" ? { name: s } : s)) : [];
  if (!list.length || list.some(e => typeof e?.name !== "string" || !e.name)) throw new Error("steps must be a non-empty list of step names");
  return list.map(e => ({ name: e.name, upTo: !!(upTo || e.upTo), feature: e.feature ?? null }));
}

/** The asked list as kept in a part: two runs resume each other only when it is the same. */
const stepKeys = list => [...new Set(list.map(e => `${e.name}${e.upTo ? " (upTo)" : ""}`))].sort();

/**
 * Run one suite now. Returns its summary, also saved to Data/usedtp-logs/selftest/.
 * A dry run passes { tag: "<short commit>" }: the file is named by the tag and marked "dry-run".
 * { only: ["<feature>"] } runs the setup steps and those features (t.feature); an id the suite never reaches fails the run.
 * { only, steps: ["<step name>"] } runs the setup steps and only those steps of those features; { upTo: true } (or
 * { name, upTo: true } for one entry) runs the feature from its start up to the named step. A name no step has fails.
 * { resume: true } skips a feature that already passed for this commit (dry run) or version, and first removes what a
 * lost run left in the world. { layout: true } asks the suite to run the steps a dry run normally leaves out.
 */
export async function runSuite(moduleId, { tag, only, steps, upTo = false, resume = false, sha = null, layout = false } = {}) {
  const entry = suites.get(moduleId);
  if (!entry) throw new Error(`no self-test registered for ${moduleId}`);
  const log = getLogger(moduleId);
  const loadedVersion = game.modules?.get(moduleId)?.version ?? "?";
  const version = await installedVersion(moduleId);
  const wanted = checkOnly(only);
  const asked = checkSteps(steps, wanted, upTo);
  const t = new TestContext(moduleId, { layout: !!layout });
  t.only = wanted;
  t.stepList = asked;
  t.waiting = (asked ?? []).filter(e => e.upTo);
  const stepsNotFound = [];
  t.resume = !!resume;
  const kind = tag ? "dry-run" : "installed";
  t.parts = await loadParts({ moduleId, runId: t.runId, version, sha: tag ? sha ?? tag : null, kind, tag: tag ?? null });
  t.saved = { ...t.parts.parts };
  // Test cards go to the GM only. v14 may call the setting messageMode; older builds rollMode.
  const modeKey = ["messageMode", "rollMode"].find(k => game.settings.settings?.has?.(`core.${k}`));
  const rollMode = modeKey ? game.settings.get("core", modeKey) : null;
  const hook = Hooks.on("createChatMessage", m => {
    if (m.author?.id === game.user.id || sandboxActors.has(m.speaker?.actor)) t.messages.add(m.id);
  });
  const stampCard = Hooks.on("preCreateChatMessage", m => {
    if (m.author?.id === game.user.id || sandboxActors.has(m.speaker?.actor)) m.updateSource?.({ [`flags.${FLAG_SCOPE}.run`]: t.runId });
  });
  sweepSandboxCards();
  activeSuites++;
  const watch = watchRedWarnings(() => t.current ?? null);
  const restoreDice = await overrideDiceEntry();
  try {
    // v14 messageMode uses "gm"; the older rollMode used "gmroll".
    if (modeKey) await game.settings.set("core", modeKey, modeKey === "messageMode" ? "gm" : "gmroll");
    if (t.resume) await sweepRuns(t.runId);
    await entry.suite(t);
    for (const id of t.skipped ? [] : wanted ?? []) {
      if (!t.reached.has(id)) t.steps.push({ name: `unknown feature ${id}`, feature: null, pass: false, error: `the suite has no feature "${id}"; it has: ${[...t.reached].join(", ") || "none"}` });
    }
    for (const name of new Set(t.skipped ? [] : (asked ?? []).map(e => e.name))) {
      if (t.found.has(name)) continue;
      stepsNotFound.push(name);
      t.steps.push({ name: `step not found: ${name}`, feature: null, pass: false, error: `no step of ${wanted.join(", ")} is named "${name}"` });
    }
  } catch (err) {
    t.steps.push({ name: "suite setup", feature: null, pass: false, error: err?.message ?? String(err), stack: err?.stack });
  } finally {
    await t.cleanup();
    Hooks.off("createChatMessage", hook);
    Hooks.off("preCreateChatMessage", stampCard);
    // Cards that arrived while cleanup was already past its message step.
    await t.removeMessages();
    activeSuites--;
    await restoreDice();
    if (modeKey) { try { await game.settings.set("core", modeKey, rollMode); } catch (err) { /* ignore */ } }
    watch.stop();
  }
  const failed = t.steps.filter(s => s.pass === false);
  const notRunSteps = [...notRunOf(t.steps), ...t.resumedNotRun];
  const summary = {
    moduleId, title: entry.title, version, loadedVersion, kind, tag: tag ?? null, at: new Date().toISOString(),
    only: wanted, features: t.features, resumed: t.resumed, stepsNotFound, stepCount: t.steps.length, passed: passedCount(t.steps), failed: failed.length,
    notRun: notRunSteps.length, notRunSteps, skipped: t.skipped,
    steps: t.steps.map(({ stack, ...s }) => s), redWarnings: watch.reds
  };
  try { await saveResult(summary); } catch (err) { await log.error("self-test result not saved", err, { moduleId, version, tag }); }
  for (const s of failed) await log.error(`self-test failed: ${s.name}`, new Error(s.error), { version, step: s.name });
  await log.info(`self-test ${t.skipped ? "skipped" : failed.length ? "failed" : "passed"}`, summary);
  return summary;
}

/** Run every suite whose module version has not been tested yet (or all, with force). */
export async function runPending({ force = false } = {}) {
  // During a dry run the branch suite is registered under the module id: never store its result as the installed one.
  if (running || dryRunning || !game.user?.isGM) return [];
  const state = foundry.utils.deepClone(setting("selfTestState", {}) ?? {});
  const ids = [...suites.keys()];
  const versions = await Promise.all(ids.map(id => installedVersion(id)));
  const pending = ids.filter((id, i) => force || state[id]?.version !== versions[i]);
  if (!pending.length) return [];
  // Set before the claim, so a second call in this browser cannot release the lock under a run in progress.
  running = true;
  const results = [];
  try {
    if (!(await claimRun())) {
      getLogger(MODULE_ID).warn("self-test run skipped: another browser holds the self-test lock", { pending, lock: setting("selfTestLock", {}) });
      return results;
    }
    ui.notifications?.info(game.i18n.format("USEDTPLOG.selfTest.running", { count: pending.length }));
    for (const id of pending) {
      const r = await runSuite(id);
      results.push(r);
      // A skipped suite is not marked as tested, so it runs again on the next load.
      if (!r.skipped) {
        state[id] = { version: r.version, at: r.at, passed: r.passed, failed: r.failed, notRun: r.notRun };
        await game.settings.set(MODULE_ID, "selfTestState", state);
      }
    }
    await whisperSummary(results);
  } finally {
    await releaseRun();
    running = false;
  }
  return results;
}

/** Only one browser runs the suites, even with two GM tabs open. */
async function claimRun() {
  const lock = setting("selfTestLock", {}) ?? {};
  if (lock.client && lock.client !== CLIENT && Date.now() - (lock.at ?? 0) < 10 * 60 * 1000) return false;
  await game.settings.set(MODULE_ID, "selfTestLock", { client: CLIENT, at: Date.now() });
  await wait(LOCK_MS);
  return (setting("selfTestLock", {}) ?? {}).client === CLIENT;
}

/** Free the lock after a run, so a reload soon afterwards can run again. Another browser's lock is left alone. */
async function releaseRun() {
  if ((setting("selfTestLock", {}) ?? {}).client !== CLIENT) return;
  try {
    await game.settings.set(MODULE_ID, "selfTestLock", {});
  } catch (err) {
    await getLogger(MODULE_ID).error("self-test lock not released", err);
  }
}

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));

const counts = r => `${r.passed} passed / ${r.failed} failed / ${r.notRun ?? 0} not run`;
/** Each step that did not run, with why. */
const notRunList = r => (r.notRunSteps ?? []).map(s => `<li><b>NOT RUN</b> ${esc(s.name)}: ${esc(s.reason)}</li>`).join("");

async function whisperSummary(results) {
  const rows = results.map(r => {
    const status = r.skipped ? `skipped (${esc(r.skipped)})` : r.failed ? `<b>${counts(r)}</b>` : counts(r);
    const fails = r.steps.filter(s => s.pass === false).map(s => `<li>${esc(s.name)}: ${esc(s.error)}</li>`).join("");
    const rows = fails + notRunList(r);
    return `<li>${esc(r.title)} ${esc(r.version)}: ${status}${rows ? `<ul>${rows}</ul>` : ""}</li>`;
  }).join("");
  await ChatMessage.implementation.create({
    content: `<b>usedtp self-test</b><ul>${rows}</ul>`,
    whisper: game.users.filter(u => u.isGM).map(u => u.id),
    speaker: { alias: "usedtp self-test" }
  });
  const anyFailed = results.some(r => r.failed);
  ui.notifications?.[anyFailed ? "error" : "info"](game.i18n.localize(anyFailed ? "USEDTPLOG.selfTest.someFailed" : "USEDTPLOG.selfTest.allPassed"));
}

/* ---------- Shared dry run (B55): one call runs any module's self-test from a pushed commit ---------- */

/** What dryRun fetches and imports. Node tests replace these. */
export const dryRunDeps = {
  fetch: (url, options) => globalThis.fetch(url, options),
  async importModule(url, { source } = {}) {
    if (source === undefined) return import(url);
    const blob = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    try { return await import(blob); } finally { URL.revokeObjectURL(blob); }
  }
};

async function fetchBranch(url, { optional = false, as = "json" } = {}) {
  const res = await dryRunDeps.fetch(url, { cache: "no-store" });
  if (!res?.ok) {
    if (optional) return null;
    throw new Error(`${url}: HTTP ${res?.status ?? "?"}`);
  }
  return as === "text" ? res.text() : res.json();
}

/** Flat "A.b.c" keys of a lang file, nested or dotted. */
function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

/** Put a branch lang file over the loaded strings. Returns a function that puts every changed string back. */
function mergeLang(lang) {
  const root = game.i18n?.translations;
  if (!root || !lang) return () => {};
  const undo = [];
  for (const [path, value] of Object.entries(flatten(lang))) {
    const parts = path.split(".");
    const last = parts.pop();
    let node = root;
    for (const p of parts) {
      if (node[p] === undefined) {
        // A group the loaded strings do not have: removed again on undo.
        const parent = node;
        parent[p] = {};
        undo.push(() => { delete parent[p]; });
      }
      node = node[p];
      if (!node || typeof node !== "object") break;
    }
    if (!node || typeof node !== "object") continue;
    const had = Object.prototype.hasOwnProperty.call(node, last);
    const before = node[last];
    node[last] = value;
    undo.push(() => { if (had) node[last] = before; else delete node[last]; });
  }
  return () => { for (const fn of undo.reverse()) fn(); };
}

/** Where the installed core.mjs is, so the logger's own branch runner shares one log and one logger registry. */
function installedCoreUrl() {
  if (/^(https?|file):/.test(import.meta.url)) return new URL("./core.mjs", import.meta.url).href;
  // This file was itself loaded from a blob (the first dry run of a new logger, from a macro).
  return `${globalThis.location?.origin ?? ""}/modules/${MODULE_ID}/scripts/core.mjs`;
}

/** Load the branch's scripts/selftest.mjs. Other modules import straight from the commit; the logger shares the installed core. */
async function importBranch(base, moduleId) {
  const url = `${base}scripts/selftest.mjs`;
  if (moduleId !== MODULE_ID) return dryRunDeps.importModule(url);
  const core = installedCoreUrl();
  const source = (await fetchBranch(url, { as: "text" })).replace(/(\bfrom\s*|\bimport\s*\(\s*)(["'])\.\/([^"']+)\2/g,
    (m, pre, q, file) => `${pre}${q}${file === "core.mjs" ? core : `${base}scripts/${file}`}${q}`);
  return dryRunDeps.importModule(url, { source });
}

async function whisperDryRun(r) {
  const resumed = r.resumed?.length ? `, resumed ${esc(r.resumed.join(", "))}` : "";
  const head = `${esc(r.title)} dry run (${esc(r.tag)}${r.only ? `, only ${esc(r.only.join(", "))}` : ""}${resumed}): ${counts(r)}${r.skipped ? `, skipped (${esc(r.skipped)})` : ""}`;
  const fails = (r.steps ?? []).filter(s => s.pass === false).map(s => `<li><b>FAIL</b> ${esc(s.name)}: ${esc(s.error)}</li>`).join("");
  const reds = (r.redWarnings ?? []).map(w => {
    const rows = (w.deletes ?? []).map(d => `<li>${esc(d.type)} ${esc(d.name)} | step: ${esc(d.step)} | ${esc(d.source)}</li>`).join("");
    return `<li>${esc(w.message)} | ${esc(w.source)} | step: ${esc(w.step)}${rows ? `<ul>${rows}</ul>` : ""}</li>`;
  }).join("");
  await ChatMessage.implementation.create({
    content: `<b>${head}</b><ul>${fails}${notRunList(r)}</ul><b>Red warnings: ${(r.redWarnings ?? []).length}</b><ul>${reds}</ul>`,
    whisper: [game.user.id],
    speaker: { alias: "usedtp dry run" }
  });
}

/**
 * Dry-run a module's self-test from a pushed commit, before it is installed:
 *   UsedtpLogger.selfTest.dryRun({ repo: "flight-plan", sha: "<full commit>" })
 *   UsedtpLogger.selfTest.dryRun({ repo: "flight-plan", sha: "<full commit>", only: ["walls"] })  // one feature
 *   UsedtpLogger.selfTest.dryRun({ repo: "flight-plan", sha: "<full commit>", resume: true })     // skip what passed
 *   UsedtpLogger.selfTest.dryRun({ repo: "flight-plan", sha: "<full commit>", only: ["walls"], steps: ["<step name>"] })
 * Loads github.com/<owner>/<repo> at that commit (jsDelivr), merges its English lang file, calls dryRunSetup()
 * exported by its scripts/selftest.mjs, runs the suite tagged with the short commit (result file
 * <id>-<sha7>-<time>.json), traces red warnings to the copy that raised them, whispers the result to this GM,
 * then puts back the installed suite and strings. dryRunSetup() returns { suite, title?, runner?, cleanup? }.
 * Hooks a branch registers in dryRunSetup stay until the page reloads.
 */
export async function dryRun({ repo, sha, owner = "usedtp", only, steps, upTo = false, resume = false, layout = false } = {}) {
  if (!repo || !/^[\w.-]+$/.test(String(repo))) throw new Error("dryRun needs { repo }: the GitHub repository name");
  if (!/^[0-9a-f]{40}$/.test(String(sha ?? ""))) throw new Error("dryRun needs { sha }: the full 40-character commit");
  const wanted = checkOnly(only);
  checkSteps(steps, wanted, upTo);
  if (dryRunning || running) {
    ui.notifications?.warn(game.i18n.localize("USEDTPLOG.selfTest.dryRunBusy"));
    return null;
  }
  dryRunning = true;
  const tag = sha.slice(0, 7);
  const base = `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${sha}/`;
  let moduleId = repo;
  let title = repo;
  let setup = null;
  let restoreSuite = null;
  let undoLang = () => {};
  let result;
  try {
    const manifest = await fetchBranch(`${base}module.json`);
    moduleId = manifest?.id ?? repo;
    title = manifest?.title ?? moduleId;
    const langPath = manifest?.languages?.find(l => l.lang === "en")?.path ?? "lang/en.json";
    undoLang = mergeLang(await fetchBranch(base + langPath, { optional: true }));
    const mod = await importBranch(base, moduleId);
    if (typeof mod?.dryRunSetup !== "function") throw new Error(`${repo}@${tag}: scripts/selftest.mjs exports no dryRunSetup()`);
    setup = (await mod.dryRunSetup({ base, sha, tag })) ?? {};
    if (typeof setup.suite !== "function") throw new Error(`${repo}@${tag}: dryRunSetup() returned no suite`);
    const runner = setup.runner ?? { register, runSuite };
    if (!setup.runner) {
      const before = suites.get(moduleId);
      restoreSuite = () => { if (before) suites.set(moduleId, before); else suites.delete(moduleId); };
    }
    runner.register(moduleId, setup.suite, { title: setup.title ?? title });
    ui.notifications?.info(game.i18n.format("USEDTPLOG.selfTest.dryRunStarted", { title, tag }));
    result = await runner.runSuite(moduleId, { tag, sha, only: wanted, steps, upTo: !!upTo, resume: !!resume, layout: !!layout });
  } catch (err) {
    await getLogger(MODULE_ID).error(`dry run did not start: ${repo}@${tag}`, err, { repo, sha });
    result = {
      moduleId, title, version: null, kind: "dry-run", tag, at: new Date().toISOString(), only: wanted, features: [], resumed: [], stepsNotFound: [], stepCount: 1, passed: 0, failed: 1, notRun: 0, notRunSteps: [], skipped: null,
      steps: [{ name: "dry run setup", pass: false, error: err?.message ?? String(err) }], redWarnings: []
    };
    try { await saveResult(result); } catch (e) { await getLogger(MODULE_ID).error("dry run result not saved", e, { repo, tag }); }
  } finally {
    restoreSuite?.();
    try { await setup?.cleanup?.(); } catch (err) { await getLogger(MODULE_ID).warn("dry run cleanup failed", { repo, error: err?.message }); }
    undoLang();
    dryRunning = false;
  }
  await whisperDryRun(result);
  return result;
}

/** How the shared dry run runs this repo: the branch's own runner runs the kit suite, so the runner is tested too. */
export function dryRunSetup() {
  return { suite: kitSuite, title: "usedtp Logger", runner: { register, runSuite } };
}

/**
 * usedtp Logger's own live suite: the shared test kit against real Foundry and dnd5e documents.
 * Each check has a matching "it did happen" check on the same field.
 */
export async function kitSuite(t) {
  await t.scene();
  const actor = await t.actor({
    name: "Test Kit Fighter", type: "npc", prototypeToken: { actorLink: true },
    system: { attributes: { movement: { walk: 30 }, hp: { value: 10, max: 10 } } }
  });
  const tok = await t.token(actor, { x: 200, y: 300 });

  await t.step("Kit: where reads the stored position in grid squares", async () => {
    t.equal(t.where(tok), "Test Kit Fighter at 2,3 up 0", `where; _source ${JSON.stringify({ x: tok._source.x, y: tok._source.y })}`);
  });

  await t.step("Kit: settle after a move returns with the token shown where it is stored", async () => {
    await tok.update({ x: 600 });
    await t.settle(tok, { at: { col: 6, row: 3 } });
    t.equal(tok._source.x, 600, `stored x; ${t.where(tok)}`);
    t.equal(tok.x, 600, `shown x after settle (animation done); ${t.where(tok)}`);
  });

  await t.step("Kit: wallAt makes a wall at grid squares on the sandbox scene", async () => {
    const wall = await t.wallAt(4, 2, 4, 5, { sight: 0, light: 0 });
    t.ok(t.sceneDoc.walls.has(wall.id), `wall ${wall?.id} on the sandbox scene`);
    t.equal(JSON.stringify(Array.from(wall.c)), "[400,200,400,500]", "wall coordinates");
    t.equal(wall.sight, 0, "sight blocking off as asked");
    await wall.delete();
  });

  await t.step("Kit: effectOn adds an effect; dropEffects removes only the matching one", async () => {
    const mark = await t.effectOn(actor, { name: "Test Kit Mark", img: "icons/svg/aura.svg" });
    const keep = await t.effectOn(actor, { name: "Test Kit Keep", img: "icons/svg/aura.svg" });
    t.ok(actor.effects.has(mark.id), `Mark on the actor; effects: ${Array.from(actor.effects, e => e.name).join(", ")}`);
    t.equal(await t.dropEffects(actor, e => e.name === "Test Kit Mark"), 1, "matched");
    t.ok(!actor.effects.has(mark.id), `Mark gone; effects: ${Array.from(actor.effects, e => e.name).join(", ")}`);
    t.ok(actor.effects.has(keep.id), "Keep still there");
    await t.dropEffects(actor);
    t.equal(actor.effects.size, 0, "all gone");
  });

  let card = null;
  await t.step("Kit: newCard finds a card posted after the snapshot and lists new cards when it does not", async () => {
    const before = t.messageIds();
    const made = await ChatMessage.implementation.create({
      content: `<p>usedtp kit check</p><button type="button" data-action="usedtp-kit-press">Kit</button>`,
      speaker: ChatMessage.implementation.getSpeaker({ actor })
    });
    card = await t.newCard(before, m => m.content?.includes("usedtp kit check"), { what: "kit card" });
    t.equal(card.id, made.id, "the card just posted");
    let error = null;
    try { await t.newCard(before, () => false, { what: "nothing", timeout: 500 }); } catch (err) { error = err; }
    t.ok(error && /new cards: (?!none)/.test(error.message), `timeout lists the new card: ${error?.message}`);
  });

  await t.step("Kit: cardButton presses a visible button on that card", async () => {
    t.ok(card, "card from the step before");
    const heard = [];
    const onClick = e => { if (e.target?.closest?.(`[data-message-id="${card.id}"] [data-action="usedtp-kit-press"]`)) heard.push(e.target); };
    document.addEventListener("click", onClick, true);
    try {
      const button = await t.cardButton(card, "usedtp-kit-press");
      t.equal(button.closest("[data-message-id]")?.dataset.messageId, card.id, "the button on this card");
      await t.until(() => heard.length, "the click to reach the page");
      t.equal(heard.length, 1, "one click");
    } finally {
      document.removeEventListener("click", onClick, true);
    }
  });

  await t.step("Kit: press clicks the visible button and refuses a hidden one", async () => {
    const box = document.createElement("div");
    box.innerHTML = `<button type="button" data-usedtp-kit="b" style="display:none">hidden</button><button type="button" data-usedtp-kit="b">shown</button>`;
    document.body.append(box);
    const [hidden, shown] = box.querySelectorAll("button");
    const clicks = { hidden: 0, shown: 0 };
    hidden.addEventListener("click", () => clicks.hidden++);
    shown.addEventListener("click", () => clicks.shown++);
    try {
      t.equal(await t.press(`[data-usedtp-kit="b"]`), shown, "the visible button");
      t.equal(clicks.shown, 1, "visible clicked");
      t.equal(clicks.hidden, 0, "hidden not clicked");
      shown.style.display = "none";
      let error = null;
      try { await t.press(`[data-usedtp-kit="b"]`, { timeout: 500 }); } catch (err) { error = err; }
      t.ok(error && /2 hidden/.test(error.message), `refused with a reason: ${error?.message}`);
      t.equal(clicks.shown + clicks.hidden, 1, "no click while hidden");
    } finally {
      box.remove();
    }
  });

  await t.step("Kit: useActivity finds the Dagger attack by name and posts its usage card", async () => {
    await t.items(actor, "dnd5e.equipment24", ["Dagger"]);
    const result = await t.useActivity(actor, "Dagger", "attack");
    t.ok(result?.message?.id, `usage card; result keys: ${Object.keys(result ?? {}).join(", ") || "none"}`);
    t.ok(game.messages.has(result.message.id), "usage card in chat");
    let error = null;
    try { await t.useActivity(actor, "Dagger", "no such activity"); } catch (err) { error = err; }
    t.ok(error && /attack/.test(error.message), `missing activity lists what the item has: ${error?.message}`);
  });

  await t.step("Run flag: the scene, the actor and a card made during the run carry this run's id", async () => {
    t.ok(t.runId, "the run has an id");
    t.equal(t.sceneDoc.getFlag("usedtp-logger", "run"), t.runId, "scene flag");
    t.equal(actor.getFlag("usedtp-logger", "run"), t.runId, "actor flag");
    t.ok(card, "card from the newCard step");
    t.equal(game.messages.get(card.id)?.getFlag("usedtp-logger", "run"), t.runId, "card flag, set before the card was saved");
  });

  await t.feature("kit-parts", async () => {
    await t.step("Parts: a check inside a feature", async () => { t.ok(t.parts, "the run keeps parts"); });
  });
  await t.step("Parts: the saved parts file can be read back from the server", async () => {
    const res = await fetch("/usedtp-logs/selftest/usedtp-logger-parts.json", { cache: "no-store" });
    t.equal(res.status, 200, "parts file served");
    const saved = await res.json();
    t.equal(saved.kind, t.parts.kind, "kind");
    t.equal(saved.sha, t.parts.sha, "commit");
    // A resumed kit-parts uploads nothing; otherwise the file must be the one this run wrote, not an older one.
    if (!t.resumed.includes("kit-parts")) t.equal(saved.runId, t.runId, "written by this run");
    t.equal(saved.parts?.["kit-parts"]?.passed, 1, `kit-parts part: ${JSON.stringify(saved.parts)}`);
    t.equal(saved.parts?.["kit-parts"]?.failed, 0, "no failure in it");
  });

  await t.step("Viewer: 60 entries scroll, and both export buttons are there (B29)", async () => {
    const { LogViewer } = await import("./reports-app.mjs"); // this copy's own class, so a dry run tests the branch
    const view = new LogViewer();
    view.entries = Array.from({ length: 60 }, (_, i) => ({ id: `kit-${i}`, t: new Date(1e12 + i * 1000).toISOString(), level: "error", module: "kit", msg: `Kit entry ${i}` }));
    view.status = {};
    view.kind = "everything";
    try {
      await view.render(true);
      await t.until(() => view.element?.querySelectorAll(".ul-card").length === 60, "60 cards drawn");
      const content = view.element.querySelector(".window-content");
      // asserts: styles/usedtp-logger.css:2 (.usedtp-logger-viewer .window-content overflow-y: auto). Without it Foundry gives overflow hidden here (read live 2026-12-06: scrollHeight 32321, clientHeight 602, overflow hidden), so this fails without the fix.
      t.equal(getComputedStyle(content).overflowY, "auto", "window content overflow-y");
      content.scrollTop = 50;
      t.ok(content.scrollTop > 0, `content scrolled (scrollTop ${content.scrollTop}, scrollHeight ${content.scrollHeight}, clientHeight ${content.clientHeight})`);
      const labels = Array.from(view.element.querySelectorAll(".ul-bar button"), b => b.textContent.trim());
      // asserts: scripts/reports-app.mjs:121-122 (button(loc("export")), button(loc("exportText")) in _renderHTML)
      t.ok(labels.includes(game.i18n.localize("USEDTPLOG.viewer.export")), `Export JSON button; bar has ${labels.join(" | ")}`);
      t.ok(labels.includes(game.i18n.localize("USEDTPLOG.viewer.exportText")), `Export text button; bar has ${labels.join(" | ")}`);
    } finally {
      await view.close();
    }
  });
}

/** Ready hook: run pending suites once modules have registered. */
export function scheduleAutoRun() {
  if (!game.user?.isActiveGM || !setting("selfTestAuto", true)) return;
  setTimeout(() => runPending().catch(err => getLogger(MODULE_ID).error("self-test run failed", err)), AUTO_DELAY_MS);
}
