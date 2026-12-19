/**
 * The worker's hard timeout and the answer a failed capture gets, guidepup-free so a test can run them (A11-724).
 * `server.ts` used to hold both inline, where only a live NVDA could reach them.
 */
import { captureFault, faultCode, FAULT } from "./capture-faults.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Untyped = any;

/** Races `promise` against the hard timeout: a capture still running after `ms` is abandoned with the `hard-timeout` fault. */
export function withHardTimeout(promise: Promise<Untyped>, ms: number): Promise<Untyped> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abandon = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(captureFault(FAULT.HARD_TIMEOUT, `capture exceeded the hard timeout of ${ms} ms and was abandoned`)),
      ms,
    );
  });
  return Promise.race([promise, abandon]).finally(() => clearTimeout(timer));
}

/**
 * What a failed capture answers: the error, its fault code, and every mark the capture made before it stopped (the worker's own array, so an
 * abandoned capture cannot take its evidence down with it), plus the phase it reached. Without the marks a hung capture names its symptom only.
 */
export function failureAnswer(error: unknown, marks: readonly Untyped[]) {
  const reached = marks.length ? marks[marks.length - 1] : null;
  return {
    error: String((error && (error as { message?: unknown }).message) || error),
    fault: faultCode(error),
    diagnostics: marks,
    reachedPhase: reached && reached.event,
  };
}
