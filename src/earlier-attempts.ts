/**
 * A recovered capture keeps the marks of the attempt it threw away under its own name (A11-801).
 *
 * `captureWithLocalRecovery` runs a second attempt into the SAME marks array, so the record of a recovered capture held
 * both attempts in one `diagnostics` list, and every reader that takes the FIRST mark of an event (the exam's first
 * `documentReady`) read the discarded attempt: eight exam-5 pages recorded the title `Taskbar` that way, though the
 * evidence came from the second attempt. The failed attempt is moved, not deleted, so the fault stays on the record.
 * Guidepup-free.
 */
import { FAULT, faultCode } from "./capture-faults.ts";
import { NO_DUMP, type CrashDump } from "./edge-crash-dump.ts";

export type EarlierAttempt = { fault: string | null; error: string; diagnostics: object[]; crash?: CrashDump };

/** What a lost browser's dump said (A11-1183), from the attempt's last `browserCrash` mark; a browser lost with none wrote none. */
function crashOf(marks: readonly { event: string }[]): CrashDump {
  const mark = marks.filter((m) => m.event === "browserCrash").at(-1) as CrashDump | undefined;
  if (!mark) return NO_DUMP;
  const { dump, exceptionCode, module, moduleVersion, offset } = mark;
  return { dump, exceptionCode, module, moduleVersion, offset };
}

/** Marks a reader finds by event in the one list, so they stay where it looks (`authAcknowledgement`). */
const STAY_IN_DIAGNOSTICS = new Set([
  "authApplied",
  // Proof a guard acted (`markGuardAction`), and that this capture already replaced a stale NVDA: it is once per capture.
  "browserEnded", "staleScreenReader",
]);

/**
 * Moves the marks in `[from, to)` out of `marks` (the same array object, which the watchdog and `/progress` hold) into
 * an entry of `earlier`. Marks before `from` (the desktop prepare) stay, and so do the retry's, from `to` on. Called once
 * the retry has ended, so the live record never shrinks while a capture runs.
 */
export function setAsideFailedAttempt(
  marks: { event: string }[], range: { from: number; to: number }, error: unknown, earlier: EarlierAttempt[],
): void {
  const moved = marks.splice(range.from, range.to - range.from);
  marks.splice(range.from, 0, ...moved.filter((mark) => STAY_IN_DIAGNOSTICS.has(mark.event)));
  const fault = faultCode(error);
  earlier.push({
    fault,
    error: String((error && (error as { message?: unknown }).message) || error),
    diagnostics: moved.filter((mark) => !STAY_IN_DIAGNOSTICS.has(mark.event)),
    ...(fault === FAULT.BROWSER_LOST ? { crash: crashOf(moved) } : {}),
  });
}

/** The additive response field: absent when no attempt was set aside. */
export function earlierAttemptsField(earlier: readonly EarlierAttempt[]): { earlierAttempts?: EarlierAttempt[] } {
  return earlier.length ? { earlierAttempts: [...earlier] } : {};
}
