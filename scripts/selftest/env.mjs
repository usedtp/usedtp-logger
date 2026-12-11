// Shared state and helpers for the self-test runner. Never imports core.mjs: the entry file (scripts/selftest.mjs)
// hands the logger in with setCore, so a dry run of a logger branch keeps using the installed core (one log).
export let MODULE_ID = "usedtp-logger";
let loggerGet = () => ({ debug() {}, info() {}, warn() {}, error() {}, report() {} });
export function setCore(core) { MODULE_ID = core.MODULE_ID; loggerGet = core.get; }
export const getLogger = id => loggerGet(id);

/** Mutable runner state, shared by the runner, the dry run and the sandbox sweep. */
export const runState = {
  running: false,
  /** True while dryRun has a branch suite registered (B55). */
  dryRunning: false,
  sweeping: false,
  activeSuites: 0
};

export const suites = new Map();

/**
 * Settings that make a roll wait for a person to type a die result. Turned off in this browser while a suite runs,
 * then restored. Physical Dice Rolls: "Manual Roll Mode" 0 = Never. Core: per-die manual fulfillment.
 */
export const DICE_ENTRY_OVERRIDES = [
  { namespace: "physical-dice-rolls", key: "manualRollMode", value: 0, module: "physical-dice-rolls" },
  { namespace: "core", key: "diceConfiguration", value: {} }
];
export const AUTO_DELAY_MS = 8000;
export const LOCK_MS = 700;
export const STEP_TIMEOUT_MS = 30000;
export const FOLDER = "usedtp self-test";
/** Flag scope that marks what a run made (flags["usedtp-logger"].run = runId), so a resumed run can remove a lost run's leftovers. */
export const FLAG_SCOPE = MODULE_ID;
export const CLIENT = Math.random().toString(36).slice(2, 10);


/*
 * Ids of every actor a suite made in this browser, kept until the page reloads. A module can post a card about a
 * sandbox actor late (after a debounce or a compendium lookup), when the suite and its cleanup are over.
 * While a suite runs, no card is removed: later steps need them (an enchantment applied from its usage card).
 */
export const sandboxActors = new Set();


export function sweepSandboxCards() {
  if (runState.sweeping) return;
  runState.sweeping = true;
  Hooks.on("createChatMessage", async m => {
    if (runState.activeSuites || !game.user?.isGM || !sandboxActors.has(m.speaker?.actor)) return;
    try {
      await game.messages.get(m.id)?.delete();
    } catch (err) {
      // The suite's own cleanup may have removed it first.
      if (game.messages.get(m.id)) getLogger(MODULE_ID).warn("self-test card not removed", { messageId: m.id, error: err?.message });
    }
  });
}

export const setting = (key, fallback) => { try { return game.settings.get(MODULE_ID, key); } catch (err) { return fallback; } };
export const wait = ms => new Promise(r => setTimeout(r, ms));

/** Settles with `promise`, or rejects with an AssertionError(msg) after ms. Always clears its timer. */
export function withTimeout(promise, ms, msg) {
  let timer;
  const limit = new Promise((_, rej) => { timer = setTimeout(() => rej(new AssertionError(msg)), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

export class AssertionError extends Error {}
/** Thrown by t.notRun: the step is recorded as not run, never as passed (B85). */
export class NotRunError extends Error {}

export const newRunId = () => globalThis.foundry?.utils?.randomID?.() ?? Math.random().toString(36).slice(2, 18);
export const passedCount = steps => steps.filter(s => s.pass === true).length;
export const failedCount = steps => steps.filter(s => s.pass === false).length;
export const notRunOf = steps => steps.filter(s => s.notRun !== undefined).map(s => ({ name: s.name, reason: s.notRun }));

export const stepKeys = list => [...new Set(list.map(e => `${e.name}${e.upTo ? " (upTo)" : ""}`))].sort();
