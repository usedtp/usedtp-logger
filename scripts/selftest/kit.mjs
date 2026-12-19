import { AssertionError, DICE_ENTRY_OVERRIDES, FLAG_SCOPE, FOLDER, NotRunError, STEP_TIMEOUT_MS, failedCount, getLogger, newRunId, notRunOf, passedCount, sandboxActors, stepKeys, wait, withTimeout } from "./env.mjs";
import { saveParts } from "./results.mjs";
import { forget, remember } from "./recover.mjs";
import { isItem2014, isPack2014, nameMatches, packs2024 } from "../rules2024.mjs";
import { VISIBLE_TIMEOUT_MS, frame, pageVisible, runningAnimations, visibleTimeLimit, waitVisible } from "./gate.mjs";

/** How long t.never checks that something does not happen, when the step gives no time. */
export const NEVER_MS = 1500;
/** A step's reset (t.reset) failed: classified as one fault, then blocked steps. */
class ResetError extends Error {}
const HIDDEN = "the Foundry page was hidden during this step (a hidden page draws nothing): keep the Foundry tab in front";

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
    /** Where each token was made (t.token): t.check puts every token it does not place back there (1.17.0). */
    this.homes = new Map();
    /** Counts the times the page went out of view; the runner gives each run its own (gate.mjs). */
    this.hidden = { count: 0, stop() {} };
    /** Resets run before every step (t.beforeEach), and the reset failure that is blocking steps now, if any. */
    this.resets = [];
    this.resetFailed = null;
    /** How long a step waits for a hidden page to come back before it is recorded as not run. */
    this.visibleTimeout = VISIBLE_TIMEOUT_MS;
    /** A step's limit, counted in time with the page in view (1.17.4). */
    this.stepTimeout = STEP_TIMEOUT_MS;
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

  /** Deprecated: use until(fn, message, { timeout }). Kept for old suites; same 5 s default as before. */
  waitFor(fn, { timeout = 5000, interval = 100, message = "condition" } = {}) {
    return this.until(fn, message, { timeout, interval });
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
    // A step cut short by the page going out of view runs once more when it is back (1.17.4). Until 1.17.3 the run
    // only paused between steps: a step running when the page went hidden kept its wall-clock limit, timed out under
    // the browser's slowed timers and was recorded as not run (live run of 2026-12-19: 5 Flight Plan steps).
    for (let attempt = 1; ; attempt++) {
      const outcome = await this.attempt(name, feature, fn);
      if (outcome !== "hidden") return;
      if (attempt >= 2) return;
      this.steps.pop();
      globalThis.ui?.notifications?.info?.(`usedtp self-test: the Foundry page went out of view during "${name}"; it runs again now that the page is back.`);
    }
  }

  /** One try of a step: records it and says "hidden" when the page going out of view cut it short. */
  async attempt(name, feature, fn) {
    // A hidden page draws no frames: a step started or failed while hidden proves nothing (1.17.0).
    const wasHidden = !pageVisible();
    if (!(await waitVisible({ timeout: this.visibleTimeout }))) {
      this.steps.push({ name, feature, pass: null, notRun: HIDDEN, hidden: true, ms: 0 });
      return "never";
    }
    if (wasHidden) globalThis.ui?.notifications?.info?.("usedtp self-test: the Foundry page is back in view, the run goes on.");
    // The suite's own reset before each step (1.17.2). If it fails, that step is the one fault and every step after it
    // is blocked (not run), until the reset works again: one stuck window must not read as 100 failures.
    if (this.resets.length) {
      try {
        for (const reset of this.resets) await withTimeout(Promise.resolve().then(reset), STEP_TIMEOUT_MS, "the reset timed out");
        this.resetFailed = null;
      } catch (err) {
        this.resetFault(name, feature, err, 0);
        return "reset";
      }
    }
    const hiddenBefore = this.hidden.count;
    const start = Date.now();
    try {
      // The step's limit counts only time with the page in view (1.17.4), as the suite's does (1.17.1).
      await visibleTimeLimit(Promise.resolve().then(fn), this.stepTimeout, "step timed out", { tick: Math.min(1000, this.stepTimeout) });
      this.steps.push({ name, feature, pass: true, ms: Date.now() - start });
      return "pass";
    } catch (err) {
      if (err instanceof ResetError) this.resetFault(name, feature, err, Date.now() - start);
      else if (err instanceof NotRunError) this.steps.push({ name, feature, pass: null, notRun: err.message, ms: Date.now() - start });
      else if (this.hidden.count !== hiddenBefore || !pageVisible()) {
        this.steps.push({ name, feature, pass: null, notRun: `${HIDDEN}; it failed with: ${err?.message ?? err}`, hidden: true, ms: Date.now() - start });
        return "hidden";
      } else this.steps.push({ name, feature, pass: false, ms: Date.now() - start, error: err?.message ?? String(err), stack: err?.stack });
      return "done";
    }
  }

  /**
   * Run `fn` before every step from now on, to put the suite back to a known state (close a window, end planning).
   * A reset that fails makes that step fail once and blocks the steps after it until it works again (1.17.2).
   */
  beforeEach(fn) {
    if (typeof fn !== "function") throw new AssertionError("t.beforeEach needs a function");
    this.resets.push(fn);
  }

  /**
   * Inside a step: put the suite back to a known state (a step helper's own clean-up). If `fn` fails, the step is
   * the one fault, and later steps whose reset fails the same way are blocked, not failed (1.17.2).
   */
  async reset(fn) {
    try { await fn(); } catch (err) { throw new ResetError(err?.message ?? String(err), { cause: err }); }
    this.resetFailed = null;
  }

  /** A reset failed: the first time it is the step's failure, after that each step is blocked until a reset works. */
  resetFault(name, feature, err, ms) {
    const why = `the reset before the step failed: ${err?.message ?? err}`;
    if (this.resetFailed) {
      this.steps.push({ name, feature, pass: null, notRun: `blocked: ${this.resetFailed.why} (first at "${this.resetFailed.name}")`, blocked: true, ms });
    } else {
      this.resetFailed = { name, why };
      this.steps.push({ name, feature, pass: false, ms, error: why, stack: err?.stack });
    }
  }

  /**
   * A live step written as a short list: the form every new step uses (CI step "livesteps" counts t.step calls and
   * refuses new ones). It runs in this order, so no step depends on an earlier one or on a fixed wait:
   *   place:  [[token, col, row, elevation?], ...]  put on that square with no animation, and waited for
   *   home:   true (default): every other token made with t.token() goes back to the square it was made on
   *   turn:   [combat, token]  make it that token's turn and wait until the combat shows it
   *   target: a token, a list of tokens, or null (no target)
   *   do:     [async results => ..., ...]  run one after another, each awaited, the canvas left to finish animating after each
   *   expect: [[results => condition, "what should be true", { timeout }?], ...]  each waited for, never a fixed time
   *   never:  [[results => condition, "what must not happen", ms?], ...]  checked the whole time (t.never) after expect
   * `results` is the list of what each `do` action returned. Copy the closest step that already passes
   * (node node_modules/usedtp-logger/ci/live-steps.mjs --like "<words>" lists them).
   */
  async check(name, { place = [], home = true, turn = null, target, do: actions = [], expect = [], never = [] } = {}) {
    const parts = { place, do: actions, expect, never };
    for (const [key, v] of Object.entries(parts)) {
      if (!Array.isArray(v)) throw new AssertionError(`t.check "${name}": ${key} must be a list`);
    }
    return this.step(name, async () => {
      const placed = new Set();
      for (const [token, col, row, elevation] of place) {
        await this.place(token, col, row, elevation);
        placed.add(token.id);
      }
      if (home) {
        for (const [id, h] of this.homes) {
          if (placed.has(id) || !h.doc.parent?.tokens?.has?.(id)) continue;
          const s = h.doc._source;
          if (s.x === h.x && s.y === h.y && (s.elevation ?? 0) === h.elevation) continue;
          const g = this.gridSize(h.doc);
          await this.place(h.doc, h.x / g, h.y / g, h.elevation);
        }
      }
      if (turn) await this.turn(...turn);
      if (target !== undefined) this.targetAll([].concat(target ?? []));
      const results = [];
      for (const act of actions) {
        results.push(await act(results));
        await this.idle();
      }
      for (const [fn, message, options] of expect) await this.until(() => fn(results), message, options);
      for (const [fn, message, ms] of never) await this.never(() => fn(results), message, { ms });
    });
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
    await this.until(() => canvas?.ready && canvas.scene?.id === scene.id, "sandbox scene", { timeout: 15000 });
    this.sceneDoc = scene;
    return scene;
  }

  async actor(data) {
    const folder = await this.folder("Actor");
    const actor = this.track(await Actor.create(this.marked({ ownership: { default: 0 }, ...data, folder: folder.id })));
    if (actor) sandboxActors.add(actor.id);
    return actor;
  }

  /**
   * Copy items by name from a compendium onto an actor. A dnd5e 2014 compendium (any dnd5e pack whose name does
   * not end in 24) is refused: the 2024 rules are the rule set (1.16.0).
   */
  async items(actor, packId, names) {
    if (isPack2014(packId)) throw new AssertionError(`${packId} is dnd5e's 2014 content: use its 2024 compendium (dnd5e.<name>24) or t.find2024()`);
    const pack = game.packs.get(packId);
    if (!pack) throw new AssertionError(`compendium ${packId} not found`);
    if (isPack2014(pack)) throw new AssertionError(`${packId} is flagged as 2014 rules content: use a 2024 compendium or t.find2024()`);
    const index = await pack.getIndex();
    const data = [];
    for (const name of [].concat(names)) {
      const entry = index.find(e => e.name === name);
      if (!entry) throw new AssertionError(`${name} not in ${packId}`);
      const item = (await pack.getDocument(entry._id)).toObject();
      if (isItem2014(item)) throw new AssertionError(`${name} in ${packId} is made for the 2014 rules (source rules 2014): use the 2024 item`);
      data.push(item);
    }
    return actor.createEmbeddedDocuments("Item", data);
  }

  /**
   * A document by name from dnd5e's 2024 compendiums only (names ending in 24), or null when none has it.
   * Never looks in a 2014 compendium, so it cannot fall back to 2014 content. `name` is a string (exact) or a RegExp.
   * `documentName` is "Item", "Actor", ... A suite that gets null calls t.notRun("no 2024 <name> in dnd5e").
   */
  async find2024(documentName, name) {
    for (const pack of packs2024(game.packs, documentName)) {
      const entry = (await pack.getIndex()).find(e => nameMatches(e.name, name));
      if (entry) return pack.getDocument(entry._id);
    }
    return null;
  }

  /** Place a token for an actor on the sandbox scene and wait for it to be drawn. */
  async token(actor, { x = 100, y = 100 } = {}) {
    const scene = this.sceneDoc;
    if (!scene) throw new AssertionError("call t.scene() first");
    const data = (await actor.getTokenDocument({ x, y })).toObject();
    const [doc] = await scene.createEmbeddedDocuments("Token", [data]);
    await this.until(() => doc.object, `token for ${actor.name}`, { timeout: 5000 });
    this.homes.set(doc.id, { doc, x: doc._source.x, y: doc._source.y, elevation: doc._source.elevation ?? 0 });
    return doc;
  }

  /**
   * Put a token on a square (grid squares, optional elevation) with no animation, then wait until it is stored there
   * and shown there. Steps use this instead of relying on where an earlier step left the token.
   */
  async place(tokenDoc, col, row, elevation) {
    const g = this.gridSize(tokenDoc);
    const s = tokenDoc._source;
    const up = elevation === undefined ? {} : { elevation };
    if (s.x !== col * g || s.y !== row * g || (elevation !== undefined && (s.elevation ?? 0) !== elevation)) {
      await tokenDoc.update({ x: col * g, y: row * g, ...up }, { animate: false });
    }
    return this.settle(tokenDoc, { at: { col, row, ...up }, quiet: 50 });
  }

  /** Make it this token's turn in the combat and wait until the combat shows it. */
  async turn(combat, tokenDoc) {
    const index = combat.turns.findIndex(c => c.tokenId === tokenDoc.id);
    if (index < 0) throw new AssertionError(`${tokenDoc.name} is not in the combat`);
    if (combat.turn !== index) await combat.update({ turn: index });
    await this.until(() => combat.combatant?.tokenId === tokenDoc.id, () => `the turn of ${tokenDoc.name} (now: ${combat.combatant?.name ?? "nobody"})`);
    await this.idle();
    return combat.combatant;
  }

  /** Target exactly these tokens (none for an empty list). */
  targetAll(tokenDocs) {
    for (const t of [...game.user.targets]) t.setTarget(false, { releaseOthers: false });
    tokenDocs.forEach((d, i) => d.object.setTarget(true, { releaseOthers: i === 0 }));
  }

  /**
   * Wait for the canvas to be still: no token move or other canvas animation running, then two drawn frames. Use it
   * after an action, where a fixed pause was used before. It waits for a state, so a slow browser only takes longer.
   */
  async idle({ timeout = 10000 } = {}) {
    await this.until(() => runningAnimations() === 0, () => `the canvas to stop animating (${runningAnimations()} running)`, { timeout, interval: 50 });
    await frame();
    await frame();
  }

  /**
   * Check that something does NOT happen: fn is read every interval for ms and the step fails the moment it is
   * true. The one check that takes a time, because "it never happened" has no state to wait for. Pair it with an
   * "it did happen" check on the same field in another step.
   */
  async never(fn, message = "condition", { ms = NEVER_MS, interval = 100 } = {}) {
    const end = Date.now() + (ms ?? NEVER_MS);
    for (;;) {
      if (await fn()) {
        let text;
        try { text = typeof message === "function" ? message() : message; } catch (err) { text = "condition"; }
        throw new AssertionError(`happened but must not: ${text}`);
      }
      if (Date.now() >= end) return true;
      await wait(interval);
    }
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

  /** Deprecated: a fixed wait. Live step files may not call it (CI step "livesteps"); use t.idle(), t.until() or t.never(). */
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
export async function overrideDiceEntry() {
  const undo = [];
  for (const o of DICE_ENTRY_OVERRIDES) {
    if (o.module && !game.modules?.get(o.module)?.active) continue;
    if (!game.settings.settings?.has?.(`${o.namespace}.${o.key}`)) continue;
    try {
      const before = game.settings.get(o.namespace, o.key);
      const noted = remember(o.namespace, o.key, before);
      await game.settings.set(o.namespace, o.key, o.value);
      undo.push(async () => { await game.settings.set(o.namespace, o.key, before); if (noted) forget(o.namespace, o.key); });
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
