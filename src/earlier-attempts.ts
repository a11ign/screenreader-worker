/**
 * A recovered capture keeps the marks of the attempt it threw away under its own name (A11-801).
 *
 * `captureWithLocalRecovery` runs a second attempt into the SAME marks array, so the record of a recovered capture held
 * both attempts in one `diagnostics` list, and every reader that takes the FIRST mark of an event (the exam's first
 * `documentReady`) read the discarded attempt: eight exam-5 pages recorded the title `Taskbar` that way, though the
 * evidence came from the second attempt. The failed attempt is moved, not deleted, so the fault stays on the record.
 * Guidepup-free.
 */
import { faultCode } from "./capture-faults.ts";

export type EarlierAttempt = { fault: string | null; error: string; diagnostics: object[] };

/** Marks a reader finds by event in the one list, so they stay where it looks (`authAcknowledgement`). */
const STAY_IN_DIAGNOSTICS = new Set(["authApplied"]);

/**
 * Moves the marks from index `from` onwards out of `marks` (the same array object, which the watchdog and `/progress`
 * hold) into an entry of `earlier`. Marks made before `from` (the desktop prepare) stay.
 */
export function setAsideFailedAttempt(
  marks: { event: string }[], from: number, error: unknown, earlier: EarlierAttempt[],
): void {
  const moved = marks.splice(from);
  marks.push(...moved.filter((mark) => STAY_IN_DIAGNOSTICS.has(mark.event)));
  earlier.push({
    fault: faultCode(error),
    error: String((error && (error as { message?: unknown }).message) || error),
    diagnostics: moved.filter((mark) => !STAY_IN_DIAGNOSTICS.has(mark.event)),
  });
}

/** The additive response field: absent when no attempt was set aside. */
export function earlierAttemptsField(earlier: readonly EarlierAttempt[]): { earlierAttempts?: EarlierAttempt[] } {
  return earlier.length ? { earlierAttempts: [...earlier] } : {};
}
