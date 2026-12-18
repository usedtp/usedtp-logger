// Run conditions for live self-tests (1.17.0). Each one removes a cause of test faults seen in live runs
// (deep dive of Dec 18, 2026): a run started while Foundry was still loading, a Foundry page that was hidden (a
// hidden page draws no frames, so canvas and animation waits stall) and a Mac screen that went off mid-run.
import { wait } from "./env.mjs";

/** How long a run waits for Foundry to be ready and its page to be in view before it gives up (not started). */
export const START_TIMEOUT_MS = 120000;
/** How long a step waits for the page to come back into view before it is recorded as not run. */
export const VISIBLE_TIMEOUT_MS = 60000;

const doc = () => globalThis.document;

/** The page is in view. With no document (Node tests) it always is. */
export function pageVisible() {
  const d = doc();
  return !d || d.visibilityState !== "hidden";
}

/** Foundry has finished loading: game.ready, and when a scene is shown, the canvas has drawn it. */
export function foundryReady() {
  const game = globalThis.game;
  if (!game?.ready) return false;
  const canvas = globalThis.canvas;
  if (game.scenes?.viewed && canvas && !canvas.ready) return false;
  return true;
}

/** Why a run cannot start now, or null when it can. */
export function startProblem() {
  if (!foundryReady()) return "Foundry was still loading";
  if (!pageVisible()) return "the Foundry page was hidden (keep the Foundry tab in front and the screen on)";
  return null;
}

/**
 * Wait until Foundry is loaded and its page is in view. Returns null when ready, or the reason it never got there.
 * A run that gets a reason does not start: it is reported as skipped and runs again on the next load.
 */
export async function waitForStart({ timeout = START_TIMEOUT_MS, interval = 250 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const problem = startProblem();
    if (!problem) return null;
    if (Date.now() >= end) return problem;
    await wait(interval);
  }
}

/** Wait for the page to be in view again. Returns true when it is, false after the timeout. */
export async function waitVisible({ timeout = VISIBLE_TIMEOUT_MS, interval = 250 } = {}) {
  const end = Date.now() + timeout;
  while (!pageVisible()) {
    if (Date.now() >= end) return false;
    await wait(interval);
  }
  return true;
}

/**
 * Counts every time the page went out of view. A step compares the count before and after: a step that failed
 * while the page was hidden is recorded as not run, because a hidden page draws no frames.
 */
export function watchHidden() {
  const d = doc();
  const state = { count: pageVisible() ? 0 : 1, stop() {} };
  if (!d?.addEventListener) return state;
  const on = () => { if (!pageVisible()) state.count++; };
  d.addEventListener("visibilitychange", on);
  state.stop = () => d.removeEventListener("visibilitychange", on);
  return state;
}

/**
 * Keep the screen, and so the Mac, awake while a run goes on (browser Screen Wake Lock). The browser drops the lock
 * when the page is hidden, so it is asked for again each time the page comes back. `supported` is false where the
 * browser has no wake lock (plain http).
 */
export function holdAwake() {
  const nav = globalThis.navigator;
  const d = doc();
  const supported = !!nav?.wakeLock?.request;
  let lock = null;
  let stopped = false;
  const ask = async () => {
    if (stopped || lock || !supported || !pageVisible()) return;
    try {
      lock = await nav.wakeLock.request("screen");
      lock?.addEventListener?.("release", () => { lock = null; });
    } catch (err) { lock = null; }
  };
  const on = () => { if (pageVisible()) ask(); };
  d?.addEventListener?.("visibilitychange", on);
  const ready = ask();
  return {
    supported,
    ready,
    get held() { return !!lock; },
    async release() {
      stopped = true;
      d?.removeEventListener?.("visibilitychange", on);
      try { await lock?.release?.(); } catch (err) { /* already released */ }
      lock = null;
    }
  };
}

/** One animation frame, or 50 ms where frames do not run (Node tests). */
export function frame() {
  const raf = globalThis.requestAnimationFrame;
  return new Promise(resolve => {
    const timer = setTimeout(resolve, 50);
    if (typeof raf === "function") raf(() => { clearTimeout(timer); resolve(); });
  });
}

/** Canvas animations still running (token moves, light fades). */
export function runningAnimations() {
  const A = globalThis.foundry?.canvas?.animation?.CanvasAnimation ?? globalThis.CanvasAnimation;
  const list = A?.animations;
  if (!list) return 0;
  return list instanceof Map ? list.size : Object.keys(list).length;
}
