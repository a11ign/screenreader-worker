// Which capture faults can the worker clear by itself, rather than failing the caller's case?
//
// Both faults below are the same underlying condition: a guest that has not finished settling, or an
// NVDA whose speech channel has died. capture-core already retries one of them for this reason --
// `startFreshWithRetry` retries `nvda.start`, reasoning that "one capture that takes eight seconds
// longer beats a run that loses its first case per worker".
//
// The MUTE case was left out of that bargain, so the first capture after a boot failed, and so did
// some proportion of the captures after it. The rate is stochastic and load-dependent: in a tight loop
// on a memory-pressured host, 5 of 30 captures went mute (lifespans 6, 5, 5, 9, 1), while across the
// corpus ~45% of NVDA instances survive all 25 reuses. Do not size anything on the 5-in-30 figure --
// it is the low tail. Confirmed causal either way: with `reuseScreenReader:false`, 8 of 8 ran clean.
// Before this retry existed, an identical 30-capture run died outright at capture 19.
//
// Why retrying here is not the loop that broke the pool: that loop restarted NVDA on a TIMER, while
// idle, with nothing wrong, at an unbounded rate, and NVDA answered by putting a modal dialog on the
// guest desktop. This restarts it at most ONCE, during a capture, only after that capture has already
// failed -- work the worker was going to do on the next request anyway. The only thing that changes is
// who pays for it.
//
// BROWSER_LOST (A11-692) is the third: a browser that stopped answering mid-walk is gone, and the retry launches
// a new one, so the page stays in the comparison instead of failing the caller's case.
//
// FOREIGN_WINDOW (A11-692, the Owner's decision on the ticket) is the fourth: another window held the foreground and the
// evidence is not the page's. A fresh NVDA does not move a window, but the retake does: it starts by minimising the
// foreign window and bringing the browser forward (`retakeFromForeignWindow`), and a window still there after that fails
// the retry too, which is the refusal that names it.
//
// FOCUS_WALK_DEADLINE (A11-710) is the fifth: the Tab walk reached its safety limit, so it is refused rather than recorded short.
// A fresh capture walks again.
//
// The hard timeout is deliberately absent. It has already spent its full budget, so retrying locally
// would double a request the caller has likely abandoned; the run classifies it transient and reissues
// it, which is the right place for a fault that expensive.
//
// The same budget covers the retry of a fault above (A11-849): a fault that comes after more than half of it
// is not retried, and the retry that does run gets only the time left.
import { FAULT, faultCode } from "./capture-faults.ts";

/** Faults a fresh screen reader fixes. Keyed on FAULT codes, never on message text — see capture-faults.ts. */
const RECOVERABLE = new Set([FAULT.SCREEN_READER_MUTE, FAULT.SCREEN_READER_START_FAILED, FAULT.BROWSER_LOST, FAULT.EDGE_FROZEN, FAULT.FOREIGN_WINDOW, FAULT.FOCUS_WALK_DEADLINE,
  // A11-1076 / A11-1073 / A11-1120: the capture is not of the page; a new browser and NVDA load and read it again.
  FAULT.PAGE_NOT_READ, FAULT.PAGE_NEVER_DREW, FAULT.PAGE_NEVER_ANSWERED,
  // Our NVDA (A11-814): a fresh one has a new socket and a free main thread. A key NVDA would not press stays refused.
  FAULT.OWN_NVDA_SOCKET_CLOSED, FAULT.OWN_NVDA_NO_SCRIPT_DONE, FAULT.OWN_NVDA_FROZEN, FAULT.OWN_NVDA_EVENTS_LOST,
  // A11-973: NVDA that never got into the page at its start; a fresh one asks Edge anew.
  FAULT.OWN_NVDA_NO_DOCUMENT,
  // A11-1046: a race at the start of NVDA and Edge; the retry starts both again.
  FAULT.READ_THROUGH_UIA]);

/**
 * @param {unknown} error
 * @returns {boolean}
 */
export function isLocallyRecoverable(error: unknown): boolean {
  // `faultCode` returns null for an error carrying none, and `Set.has(null)` is false — correct, but
  // saying so is clearer than relying on it, and it is what the types were objecting to.
  const code = faultCode(error);
  // A11-910: a browser window found at the start is this box's state, so the same box does not take the page again.
  const atStart = (error as { atStart?: unknown } | null)?.atStart === true;
  return code !== null && RECOVERABLE.has(code) && !atStart;
}
