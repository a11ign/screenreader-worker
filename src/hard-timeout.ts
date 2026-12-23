/**
 * The worker's hard timeout and the answer a failed capture gets, guidepup-free so a test can run them (A11-724).
 * `server.ts` used to hold both inline, where only a live NVDA could reach them.
 */
import { captureFault, faultCode, FAULT } from "./capture-faults.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Untyped = any;

/**
 * Races `promise` against the hard timeout: a capture still running after `ms` is abandoned with the `hard-timeout` fault. `budgetMs` is
 * the whole budget the fault names, where `ms` is only what an earlier attempt left of it.
 */
export function withHardTimeout(promise: Promise<Untyped>, ms: number, budgetMs: number = ms): Promise<Untyped> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abandon = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(captureFault(FAULT.HARD_TIMEOUT, `capture exceeded the hard timeout of ${budgetMs} ms and was abandoned`)),
      ms,
    );
  });
  return Promise.race([promise, abandon]).finally(() => clearTimeout(timer));
}

/** What a retry that did not fit the budget adds to the failed capture's answer. */
type RetrySkipped = { elapsedMs: number; remainingMs: number };

/**
 * One hard-timeout budget covers a capture and its local retry, because the caller waits for one (A11-849). The retry repeats the same
 * work, so it fits only when at least as much time is left as the first attempt has used, plus `extraMs` it may take beyond that.
 */
export function retryBudget({ budgetMs, startedAtMs, nowMs, extraMs = 0 }: { budgetMs: number; startedAtMs: number; nowMs: number; extraMs?: number }) {
  const elapsedMs = Math.round(nowMs - startedAtMs);
  const remainingMs = Math.max(0, budgetMs - elapsedMs);
  return { fits: remainingMs >= elapsedMs + extraMs, elapsedMs, remainingMs };
}

/**
 * What a failed capture answers: the error, its fault code, and every mark the capture made before it stopped (the worker's own array, so an
 * abandoned capture cannot take its evidence down with it), plus the phase it reached. Without the marks a hung capture names its symptom only.
 * `retrySkipped` is there only when a recoverable fault came too late to retry. It is a field and not a mark, which would replace the phase.
 */
export function failureAnswer(error: unknown, marks: readonly Untyped[]) {
  const reached = marks.length ? marks[marks.length - 1] : null;
  const retrySkipped = (error as { retrySkipped?: RetrySkipped } | null | undefined)?.retrySkipped;
  return {
    ...(retrySkipped && { retrySkipped }),
    error: String((error && (error as { message?: unknown }).message) || error),
    fault: faultCode(error),
    diagnostics: marks,
    reachedPhase: reached && reached.event,
  };
}
