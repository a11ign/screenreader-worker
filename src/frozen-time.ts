/**
 * Frozen-page mode stops the page's clock (A11-701).
 *
 * Pinning `Date` does not stop time: timers, `requestAnimationFrame` and `performance.now()` keep running, so a
 * carousel advances while NVDA walks the page and two passes read it at different moments. The guard holds the page's
 * VIRTUAL time (`Emulation.setVirtualTimePolicy`) from the moment the page commits: it runs for a fixed load budget,
 * then stops. After that time moves only when the worker grants it, a fixed number of virtual milliseconds at a time:
 * to settle the page after load, after each input NVDA sends, and around an in-page awaited evaluate. A grant is a
 * fixed amount of virtual time, so the page's clock after N actions is the same on every pass whatever the box's
 * speed. (The prelude runs `requestAnimationFrame` on `setTimeout`, so it follows virtual time: the browser's own
 * frames do not stop when virtual time does.)
 *
 * This file is the pure half (no browser): the virtual-time controller over a `send`, the wrappers that grant after
 * each input, and `withTimeRunning`. The guard (`frozen-page.ts`) owns the session and hands the controller its `send`.
 */

/** Virtual time granted after each NVDA input: covers `setTimeout(0)` chains and short debounces, far under autoplay intervals. */
export const ACTION_GRANT_MS = 250;
/** `withTimeRunning` grants this much at a time until the awaited promise settles... */
export const AWAIT_GRANT_CHUNK_MS = 100;
/** ...and at most this much in all (the existing CDP timeout of those evaluates). */
export const AWAIT_GRANT_MAX_MS = 5_000;
/** A grant whose budget-expired event has not come after this much wall time is re-paused and counted. */
export const GRANT_WALL_TIMEOUT_MS = 10_000;
/**
 * "Settled", deterministically (A11-701): the preparation grants the page time in `SETTLE_CHUNK_MS` steps, while no
 * request is pending, until the DOM has not mutated for `SETTLE_QUIET_MS` of granted time, or `SETTLE_MAX_MS` has been
 * granted (a page that never goes quiet, a carousel, is bounded at the same virtual time on every pass). Wall time
 * spent waiting for a request is not page time; it is capped by `SETTLE_WALL_MS`.
 */
export const SETTLE_CHUNK_MS = 100;
export const SETTLE_QUIET_MS = 500;
export const SETTLE_MAX_MS = 10_000;
export const SETTLE_WALL_MS = 20_000;
/**
 * From the moment the page commits, virtual time runs for this long while no request is pending, then stops by itself:
 * the page's clock after its load is the same on every pass, whatever the wall time the load took.
 */
export const LOAD_BUDGET_MS = 15_000;
/** Wall time the load budget may take to be used up before time is paused anyway, and the mark says so. */
export const LOAD_WALL_TIMEOUT_MS = 30_000;

/** Grants `ms` of virtual time and resolves `true` once it has run; `false` when it could not be granted. */
export type Grant = (ms: number) => Promise<boolean>;

export type TimeStats = { grants: number; grantedMs: number; awaitedEvaluates: number; grantTimeouts: number };

type Send = (method: string, params?: object) => Promise<unknown>;

/**
 * The page's virtual clock over a DevTools `send`. `handle` takes the session's events. Grants are serialised, one at a
 * time. Never throws: a failed command answers `false` (a pause) or counts a timeout (a grant).
 */
/**
 * Whether an expiry event is this grant's. After a grant timed out, an expiry event of its budget may still arrive, and the
 * event names no grant; so the next grant takes one only once the page's virtual clock has moved by what it granted.
 */
async function clockMovedBy(readClock: (() => Promise<number>) | undefined, before: number | null, ms: number): Promise<boolean> {
  if (before === null || !readClock) return true;
  const now = await readClock().catch(() => null);
  return now !== null && now - before >= ms - 5;
}

/** The load budget's state: begun as the page commits, over when Chromium says the budget is used up. */
function createLoadWatch() {
  let loading = false;
  let done: Promise<void> = Promise.resolve();
  let finish: () => void = () => undefined;
  return {
    active: () => loading,
    begin: () => { finish(); loading = true; done = new Promise<void>((resolve) => { finish = resolve; }); },
    cancel: () => { loading = false; },
    expire: () => { loading = false; finish(); },
    /** `true` when the budget ran out within `wallMs`; `false` when the wall time did (the watch then ends). */
    async wait(wallMs: number): Promise<boolean> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cut = await Promise.race([done.then(() => false), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), wallMs); })]);
      clearTimeout(timer);
      if (cut) loading = false;
      return !cut;
    },
  };
}

export function createVirtualTime({ send, readClock, wallTimeoutMs = GRANT_WALL_TIMEOUT_MS }: { send: Send; readClock?: () => Promise<number>; wallTimeoutMs?: number }) {
  const stats: TimeStats = { grants: 0, grantedMs: 0, awaitedEvaluates: 0, grantTimeouts: 0 };
  let paused = false;
  const load = createLoadWatch();
  let onExpired: (() => void | Promise<void>) | null = null;
  let tail: Promise<unknown> = Promise.resolve();
  const pause = (): Promise<{ ok: boolean; error: string | null }> => send("Emulation.setVirtualTimePolicy", { policy: "pause" })
    .then(() => { paused = true; return { ok: true, error: null }; }, (error: Error) => ({ ok: false, error: error.message }));
  /** As the page commits: virtual time runs for `budgetMs` (stopping while a request is pending), then stops by itself. */
  const startLoad = async (budgetMs: number = LOAD_BUDGET_MS): Promise<{ ok: boolean; error: string | null }> => {
    load.begin();
    try {
      await send("Emulation.setVirtualTimePolicy", { policy: "pauseIfNetworkFetchesPending", budget: budgetMs });
      return { ok: true, error: null };
    } catch (error) {
      load.cancel();
      return { ok: false, error: (error as Error).message };
    }
  };
  /** Waits for the load budget to be used up; past `wallMs` it pauses time itself. `expired` says which happened. */
  const settleLoad = async (wallMs: number = LOAD_WALL_TIMEOUT_MS): Promise<{ expired: boolean }> => {
    if (!load.active()) return { expired: paused };
    const expired = await load.wait(wallMs);
    if (!expired) await pause();
    return { expired };
  };
  let quarantined = false; // after a timeout a late expiry may arrive and names no grant: see `clockMovedBy`
  const grantNow: Grant = async (ms) => {
    if (!paused) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const before = quarantined && readClock ? await readClock().catch(() => null) : null;
    const expired = new Promise<boolean>((resolve) => {
      onExpired = async () => { if (await clockMovedBy(readClock, before, ms)) resolve(true); };
      timer = setTimeout(() => resolve(false), wallTimeoutMs);
    });
    const ran = await send("Emulation.setVirtualTimePolicy", { policy: "advance", budget: ms }).then(() => expired, () => false);
    clearTimeout(timer);
    onExpired = null;
    if (!ran) {
      stats.grantTimeouts += 1; // (a refused command or a gone page counts too: either way the page is re-paused)
      quarantined = true;
      await send("Emulation.setVirtualTimePolicy", { policy: "pause" }).catch(() => undefined);
      return false;
    }
    quarantined = false;
    Object.assign(stats, { grants: stats.grants + 1, grantedMs: stats.grantedMs + ms });
    return true;
  };

  return {
    stats,
    isPaused: () => paused,
    pause,
    startLoad,
    settleLoad,
    grant: ((ms) => {
      const run = tail.then(() => grantNow(ms));
      tail = run.catch(() => undefined);
      return run;
    }) as Grant,
    handle: (message: { method?: string }) => {
      if (message.method !== "Emulation.virtualTimeBudgetExpired") return;
      if (onExpired) onExpired();
      else if (load.active()) { load.expire(); paused = true; }
    },
  };
}

// ---- the capture's active controller ---------------------------------------------------------------------------

const INPUT_METHODS = ["press", "perform", "type", "act", "next"] as const;

let activeGrant: Grant | null = null;
let activeStats: TimeStats | null = null;

type Input = Record<string, unknown>;

/**
 * Wraps the five input methods of the guidepup `nvda` singleton so each awaits the original, then grants
 * `ACTION_GRANT_MS`; makes `grant` the capture's active controller for `withTimeRunning`. Returns `release()`, which
 * puts the methods back as they were. Probes read `nvda.<method>` at call time, so none needs to change.
 */
export function holdTimeBetweenActions(nvda: Input, grant: Grant, stats?: TimeStats): () => void {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const name of INPUT_METHODS) {
    const original = nvda[name];
    if (typeof original !== "function") continue;
    saved.set(name, Object.getOwnPropertyDescriptor(nvda, name));
    Object.defineProperty(nvda, name, {
      configurable: true, writable: true, enumerable: false,
      value: async (...args: unknown[]) => {
        const result = await (original as (...a: unknown[]) => unknown).apply(nvda, args);
        await grant(ACTION_GRANT_MS);
        return result;
      },
    });
  }
  activeGrant = grant;
  activeStats = stats ?? null;
  return () => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(nvda, name, descriptor);
      else delete nvda[name];
    }
    if (activeGrant === grant) { activeGrant = null; activeStats = null; }
  };
}

/**
 * Runs `run()` while time is granted in chunks until it settles, up to `AWAIT_GRANT_MAX_MS`: an in-page evaluate that
 * waits on a timer would otherwise wait for time that never comes. With no active controller it is exactly `run()`.
 */
export async function withTimeRunning<T>(run: () => Promise<T>): Promise<T> {
  const grant = activeGrant;
  if (!grant) return run();
  if (activeStats) activeStats.awaitedEvaluates += 1;
  const pending = run();
  let settled = false;
  pending.then(() => { settled = true; }, () => { settled = true; });
  for (let granted = 0; !settled && granted < AWAIT_GRANT_MAX_MS; granted += AWAIT_GRANT_CHUNK_MS) {
    await grant(AWAIT_GRANT_CHUNK_MS);
    // let a reply already on its way be seen before asking for more time
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return pending;
}

// ---- settling, deterministically; and the focus walk's end --------------------------------------------------------

export type SettleSeams = {
  inFlight: () => number;
  /** The page's running count of DOM mutations. */
  mutations: () => Promise<number>;
  grant: Grant;
  /** Waits in wall time (for a request); the page's clock does not move. */
  waitWall: (ms: number) => Promise<void>;
  wallNow: () => number;
};

export type SettleResult = { grantedMs: number; quietMs: number; settled: boolean; wallCapped: boolean };

/** Grants virtual time until the network is idle and the DOM has been quiet for `SETTLE_QUIET_MS`, bounded. */
export async function settleUnderPausedTime(seams: SettleSeams): Promise<SettleResult> {
  const wallStart = seams.wallNow();
  let grantedMs = 0, quietMs = 0, last = await seams.mutations();
  while (grantedMs < SETTLE_MAX_MS && quietMs < SETTLE_QUIET_MS) {
    if (seams.wallNow() - wallStart > SETTLE_WALL_MS) return { grantedMs, quietMs, settled: false, wallCapped: true };
    if (seams.inFlight() > 0 || !(await seams.grant(SETTLE_CHUNK_MS))) { await seams.waitWall(50); continue; }
    grantedMs += SETTLE_CHUNK_MS;
    const now = await seams.mutations();
    quietMs = now === last ? quietMs + SETTLE_CHUNK_MS : 0;
    last = now;
  }
  return { grantedMs, quietMs, settled: quietMs >= SETTLE_QUIET_MS, wallCapped: false };
}

/** Whether the page's time is held by the capture (frozen-page mode): then wall time is not a measure of the walk. */
export function timeIsHeld(): boolean { return activeGrant !== null; }

/**
 * Whether the focus walk ends on the wall-clock deadline. With time held the walk ends on its stop count, never on
 * wall time: its length must not depend on how fast the box is (A11-701).
 */
export function deadlineEndsWalk(now: number, budget: number): boolean { return !timeIsHeld() && now > budget; }
