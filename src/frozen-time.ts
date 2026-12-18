/**
 * Frozen-page mode stops the page's clock (A11-701).
 *
 * Pinning `Date` does not stop time: timers, `requestAnimationFrame` and `performance.now()` keep running, so a
 * carousel advances while NVDA walks the page and two passes read it at different moments. After the preparation the
 * guard pauses the page's VIRTUAL time (`Emulation.setVirtualTimePolicy`), and time moves only when the worker grants
 * it, a fixed number of virtual milliseconds at a time, at three kinds of point: after each input NVDA sends, around an
 * in-page awaited evaluate, and nowhere else. A grant is a fixed amount of virtual time, so the page's clock after N
 * actions is the same on every pass whatever the box's speed.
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
 * Virtual time is paused from before the page starts (so the page's clock never depends on how long the load took in
 * wall time). The preparation then grants the page this much, in `SETTLE_CHUNK_MS` steps, for its own start-up
 * timers (carousels, lazy renderers) to run: the same fixed amount on every pass.
 */
export const SETTLE_GRANT_MS = 1_000;
/**
 * From the moment the page commits, virtual time runs for this long while no request is pending, then stops by itself:
 * the page's clock after its load is the same on every pass, whatever the wall time the load took.
 */
export const LOAD_BUDGET_MS = 15_000;
/** Wall time the load budget may take to be used up before time is paused anyway, and the mark says so. */
export const LOAD_WALL_TIMEOUT_MS = 30_000;
export const SETTLE_CHUNK_MS = 100;

/** Grants `ms` of virtual time and resolves `true` once it has run; `false` when it could not be granted. */
export type Grant = (ms: number) => Promise<boolean>;

export type TimeStats = { grants: number; grantedMs: number; awaitedEvaluates: number; grantTimeouts: number };

type Send = (method: string, params?: object) => Promise<unknown>;

/**
 * The page's virtual clock over a DevTools `send`. `handle` takes the session's events. Grants are serialised, one at a
 * time. Never throws: a failed command answers `false` (a pause) or counts a timeout (a grant).
 */
export function createVirtualTime({ send, wallTimeoutMs = GRANT_WALL_TIMEOUT_MS }: { send: Send; wallTimeoutMs?: number }) {
  const stats: TimeStats = { grants: 0, grantedMs: 0, awaitedEvaluates: 0, grantTimeouts: 0 };
  let paused = false;
  let loading = false;
  let loadExpired: () => void = () => undefined;
  let loadDone: Promise<void> = Promise.resolve();
  let onExpired: (() => void) | null = null;
  let tail: Promise<unknown> = Promise.resolve();

  const pause = async (): Promise<{ ok: boolean; error: string | null }> => {
    try {
      await send("Emulation.setVirtualTimePolicy", { policy: "pause" });
      paused = true;
      return { ok: true, error: null };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  };

  /** As the page commits: virtual time runs for `budgetMs` (stopping while a request is pending), then stops by itself. */
  const startLoad = async (budgetMs: number = LOAD_BUDGET_MS): Promise<{ ok: boolean; error: string | null }> => {
    loadDone = new Promise<void>((resolve) => { loadExpired = resolve; });
    loading = true;
    try {
      await send("Emulation.setVirtualTimePolicy", { policy: "pauseIfNetworkFetchesPending", budget: budgetMs });
      return { ok: true, error: null };
    } catch (error) {
      loading = false;
      return { ok: false, error: (error as Error).message };
    }
  };

  /** Waits for the load budget to be used up; past `wallMs` it pauses time itself. `expired` says which happened. */
  const settleLoad = async (wallMs: number = LOAD_WALL_TIMEOUT_MS): Promise<{ expired: boolean }> => {
    if (!loading) return { expired: paused };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(true), wallMs); });
    const cut = await Promise.race([loadDone.then(() => false), timedOut]);
    clearTimeout(timer);
    if (!cut) return { expired: true };
    loading = false;
    await pause();
    return { expired: false };
  };

  const grantNow: Grant = async (ms) => {
    if (!paused) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<boolean>((resolve) => {
      onExpired = () => resolve(true);
      timer = setTimeout(() => resolve(false), wallTimeoutMs);
    });
    try {
      await send("Emulation.setVirtualTimePolicy", { policy: "advance", budget: ms });
    } catch (error) {
      void error; // the page went away or refused: nothing was granted
      clearTimeout(timer);
      onExpired = null;
      return false;
    }
    const ran = await expired;
    clearTimeout(timer);
    onExpired = null;
    if (!ran) {
      stats.grantTimeouts += 1;
      await send("Emulation.setVirtualTimePolicy", { policy: "pause" }).catch(() => undefined);
      return false;
    }
    stats.grants += 1;
    stats.grantedMs += ms;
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
      else if (loading) { loading = false; paused = true; loadExpired(); }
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
