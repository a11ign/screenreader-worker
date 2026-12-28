/**
 * The clock a test stands in for real time (A11-1086): the runner's fake timers, plus the two things the worker needs
 * that they do not reach. A test that waits out one of the code's own bounds uses this and not the real clock.
 *
 * In each test file that uses it (the factory of `rs.mock` must be synchronous):
 *
 *     import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
 *     rs.mock("node:timers/promises", () => ({ ...standInTimers }));
 *     standInTimers.useStandInClockForEachTest();
 *
 * A file whose code under test sleeps only through the global timers needs no `rs.mock`.
 */
import { afterEach, beforeEach, rs } from "@rstest/core";

/**
 * `run-on`: everything the test meets is fake, so the clock goes to the next timer as soon as the work at hand is done.
 * `real-pace`: something is real (Chromium, a socket). The clock keeps real speed, so a bound does not run out before
 * the answer can arrive; the test waits for the real event and then advances over the bound itself.
 */
export type Pace = "run-on" | "real-pace";

/** This many reads of one instant mean a loop is spinning on the clock, which then moves 1 ms. */
const SPIN_READS = 20;
const PACE_STEP_MS = 20;
/** Taken before any clock stands in, so that a real pause stays one. */
const realSetTimeout = globalThis.setTimeout;

/** Real time, under either clock: what a real browser or socket needs to answer. */
export function realPause(ms: number): Promise<void> {
  return new Promise<void>((resolve) => { realSetTimeout(resolve, ms); });
}

type TimerOptions = { signal?: AbortSignal; ref?: boolean };

const aborted = (signal: AbortSignal) =>
  Object.assign(new Error("The operation was aborted", { cause: signal.reason }), { name: "AbortError", code: "ABORT_ERR" });

/** `setTimeout` of `node:timers/promises`, on whatever the global timers are at the time of the call. */
export function setTimeout<T = void>(delayMs?: number, value?: T, options: TimerOptions = {}): Promise<T> {
  const { signal, ref = true } = options;
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) { reject(aborted(signal)); return; }
    const onAbort = () => { globalThis.clearTimeout(timer); reject(aborted(signal!)); };
    const timer = globalThis.setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(value as T); }, delayMs);
    if (!ref) timer.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** `setImmediate` of `node:timers/promises`, on whatever the global is at the time of the call. */
export function setImmediate<T = void>(value?: T): Promise<T> {
  return new Promise<T>((resolve) => { globalThis.setImmediate(() => resolve(value as T)); });
}

/**
 * The worker has loops that ask a fake which answers at once until `now()` passes a deadline. On a clock that stands
 * still they never end. `page-clock.ts` has the same rule for held pages.
 */
function moveOnWhenSpinning(owner: { now: () => number }): void {
  const read = owner.now.bind(owner);
  let last = -1, reads = 0;
  owner.now = () => {
    const now = read();
    if (now !== last) { last = now; reads = 0; } else if (++reads >= SPIN_READS) { reads = 0; rs.advanceTimersByTime(1); }
    return read();
  };
}

export function useStandInClock(pace: Pace = "run-on"): void {
  // Run on, `setImmediate` is faked too: a real one races the jumping clock, and a fake's answer could come after the bound.
  const immediates = pace === "run-on" ? ["setImmediate", "clearImmediate"] as const : [];
  rs.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance", ...immediates] });
  rs.setTickMode(pace === "run-on" ? { mode: "nextAsync" } : { mode: "interval", delta: PACE_STEP_MS });
  moveOnWhenSpinning(Date);
  moveOnWhenSpinning(performance);
}

/**
 * At real pace: move the clock over a bound in steps, with a real pause between them so that real answers arrive, until
 * `work` settles. The answer is `work`'s own. A `work` that never settles is left to the test's timeout.
 */
export async function advanceUntil<T>(work: Promise<T>, stepMs = 500): Promise<T> {
  let settled = false;
  const done = () => { settled = true; };
  work.then(done, done);
  while (!settled) {
    await rs.advanceTimersByTimeAsync(stepMs);
    await realPause(PACE_STEP_MS);
  }
  return work;
}

export function useRealClock(): void {
  rs.useRealTimers();
}

/** Every test of the calling file, or of its `describe`, on the stand-in clock, and the real one back after it. */
export function useStandInClockForEachTest(pace?: Pace): void {
  beforeEach(() => useStandInClock(pace));
  afterEach(() => useRealClock());
}
