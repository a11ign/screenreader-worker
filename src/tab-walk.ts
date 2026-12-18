/**
 * The Tab walk's decisions, pure (A11-666): when a walk has left the page, when it has come round, and why
 * an empty walk is empty. `probeFocusOrder` (capture-probes.ts) keeps the loop and the presses and asks
 * these.
 *
 * No imports from the NVDA side, so a test can drive them without NVDA or Edge.
 */
import { FAULT } from "./capture-faults.ts";
import { FOCUS_CYCLE_CONFIRM, focusOrderCycled } from "./capture-pure.ts";

/** Presses Tab at most this many times. A safety cap only; a walk normally ends by leaving or cycling. */
export const MAX_TAB_STOPS = 150;
/** The same control announced this many times running means Tab stopped moving. */
export const TRAP_REPEATS = 2;

/**
 * Edge's own controls, as NVDA announces them after the page's last tab stop. Read from the fleet's committed
 * records (`records-1920x1080`, Edge 156): 24 captures walked into this toolbar. A SECOND COPY of a fact that
 * announcement-emulator's `measure.py` `BROWSER_UI` also states; `tab-walk.test.ts` pins each pattern against
 * a stop taken from those records.
 *
 * Each pattern takes Edge's full wording (the control's name AND its role AND its state), so a page's own
 * "Back" or "Close" button does not match. This is the BACKSTOP: CDP's `document.hasFocus()` decides, and
 * this list ends the walk only where that read failed.
 */
export const BROWSER_UI_PATTERNS: readonly { name: string; pattern: RegExp }[] = Object.freeze([
  { name: "search-tabs", pattern: /^Search tabs, button, focused/ },
  { name: "tab", pattern: /Memory usage - [\d.,]+ [KMG]B, tab, focused/ },
  { name: "new-tab", pattern: /^New Tab, button, focused, New tab \(Ctrl plus T\)/ },
  { name: "back", pattern: /^Back, button, focused, Press to go back \(Alt plus Left arrow\)/ },
  { name: "refresh", pattern: /^Refresh, button, focused,(?: collapsed,)? Refresh(?: this page, hold to see more options| \(Ctrl plus R\))/ },
  { name: "not-secure", pattern: /^Not secure, button, focused, collapsed/ },
  { name: "address-bar", pattern: /^Address and search bar, search landmark, focused/ },
  { name: "reading-mode", pattern: /^Enter Reading mode \(F 9\), button, focused/ },
  { name: "favourites", pattern: /^Add this page to favou?rites \(Ctrl plus D\), button, focused/ },
  { name: "profile", pattern: /^Profile \d+ Profile, button, focused, collapsed/ },
  { name: "settings", pattern: /^Settings and more \(Alt plus F\), button, focused/ },
  { name: "copilot", pattern: /^Chat, button, focused, Copilot \(Ctrl plus Shift plus \.\)/ },
  { name: "copilot-menu", pattern: /^Copilot menu, button, focused/ },
]);

/** The name of the Edge control a phrase announces, or null for a page stop. */
export function browserUiControl(phrase: string): string | null {
  return BROWSER_UI_PATTERNS.find(({ pattern }) => pattern.test(phrase))?.name ?? null;
}

export type WalkStop = "cycled" | "stalled" | "silent" | "deadline" | "cap" | "left-page" | "browser-lost";

/** What one Tab showed: the phrase, whether the page's document still holds focus, and the element's identity. */
export interface WalkObservation {
  phrase: string;
  /** `document.hasFocus()` on the page target; null when the CDP read failed. */
  inPage: boolean | null;
  /** `<frame path>|<backendNodeId>`; null when focus is inside a cross-origin frame or the read failed. */
  identity: string | null;
  /**
   * False when the page target could not be reached at all (A11-692), so NVDA was reading some other window.
   * True once the DevTools socket opened, even if the read then failed (`inPage: null`).
   */
  pageAnswered: boolean;
}

export interface WalkState {
  stops: string[];
  /** One entry per recorded stop, null where no exact identity could be read. */
  identities: (string | null)[];
  repeats: number;
}

export interface WalkStep {
  /** Whether this Tab's phrase is a stop of the page. */
  record: boolean;
  /** Set when the walk ends here. */
  end: WalkStop | null;
  /** Which signal ended a "left-page" walk. */
  leftPageBy?: "cdp" | "phrase";
}

/** Is `identity` the first recorded stop's element? Unknown identities (null) never are. */
function returnedToFirst(state: WalkState, identity: string | null): boolean {
  const first = state.identities[0];
  return identity !== null && typeof first === "string" && identity === first;
}

export function newWalkState(): WalkState {
  return { stops: [], identities: [], repeats: 0 };
}

/**
 * Decide what one Tab means, and fold a recorded stop into `state`.
 *
 * Order matters: a browser that stopped answering first, then the page boundary (a browser-UI stop is never recorded, whatever else it looks like),
 * then silence, then a stall, then the cycle.
 */
export function nextWalkStep(state: WalkState, { phrase, inPage, identity, pageAnswered }: WalkObservation): WalkStep {
  // A browser that does not answer has no page to be in: whatever NVDA read is another window (A11-692).
  if (!pageAnswered) return { record: false, end: "browser-lost" };
  if (inPage === false) return { record: false, end: "left-page", leftPageBy: "cdp" };
  if (browserUiControl(phrase)) return { record: false, end: "left-page", leftPageBy: "phrase" };
  if (!phrase) return { record: false, end: "silent" };

  const sameElementAgain = identity !== null && identity === state.identities[state.identities.length - 1];
  if (!sameElementAgain && returnedToFirst(state, identity)) {
    // Back at the first element: the walk has seen every stop once. The returning stop is the first again.
    return { record: false, end: "cycled" };
  }

  const repeated = state.stops.length > 0 && (sameElementAgain || phrase === state.stops[state.stops.length - 1]);
  state.repeats = repeated ? state.repeats + 1 : 0;
  state.stops.push(phrase);
  state.identities.push(identity);
  if (state.repeats >= TRAP_REPEATS) return { record: true, end: "stalled" };
  // No exact identity to decide with (inside a cross-origin frame, after a failed read, or a first stop that had
  // none): fall back to words. The returning stop and the ones that confirm it are the second lap: drop them, so
  // the walk records one lap as an identity-ended walk does.
  const identityCannotDecide = identity === null || typeof state.identities[0] !== "string";
  if (identityCannotDecide && focusOrderCycled(state.stops)) {
    state.stops.length -= FOCUS_CYCLE_CONFIRM;
    state.identities.length -= FOCUS_CYCLE_CONFIRM;
    return { record: false, end: "cycled" };
  }
  return { record: true, end: null };
}

export type EmptyReason = "no-tabbable" | "left-page-at-once" | "silent" | "deadline";

/** Why a walk of 0 stops is empty. Null when the walk was not empty. */
export function emptyWalkReason(
  { stopCount, end, tabbableCount }: { stopCount: number; end: WalkStop; tabbableCount: number | null },
): EmptyReason | null {
  if (stopCount > 0) return null;
  if (tabbableCount === 0) return "no-tabbable";
  if (end === "left-page") return "left-page-at-once";
  if (end === "deadline") return "deadline";
  return "silent";
}

/** A calming error that says the page target could not be reached (`pageTarget()` in browser-session.ts). */
const UNREACHABLE_PAGE_ERROR = /CDP \/json\/list|CDP listed no page target/;

/**
 * Whether the Tab walk must refuse the capture (A11-692): the browser stopped answering, so what was read is
 * another window's. `calmingError` is the `before-tab-walk` calming's error; a calming that failed for another
 * reason keeps today's mark and walk. Null when the walk stands.
 */
export function walkRefusal(
  { end, calmingError, stops, lastPhrase }: { end: WalkStop | null; calmingError: string | null; stops: number; lastPhrase: string | null },
): { code: string; message: string } | null {
  if (end === "browser-lost") {
    return {
      code: FAULT.BROWSER_LOST,
      message: `the page's browser stopped answering during the Tab walk after ${stops} stop(s); NVDA was reading ${JSON.stringify(lastPhrase)}`,
    };
  }
  if (calmingError !== null && UNREACHABLE_PAGE_ERROR.test(calmingError)) {
    return {
      code: FAULT.BROWSER_LOST,
      message: `the page's browser did not answer before the Tab walk (${calmingError}), so NVDA would read another window`,
    };
  }
  return null;
}
