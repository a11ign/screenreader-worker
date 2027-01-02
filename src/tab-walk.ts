/**
 * The Tab walk's decisions, pure (A11-666): when a walk has left the page, when it has come round, and why
 * an empty walk is empty. `probeFocusOrder` (capture-probes.ts) keeps the loop and the presses and asks
 * these.
 *
 * No imports from the NVDA side, so a test can drive them without NVDA or Edge.
 */
import { FAULT, captureFault } from "./capture-faults.ts";
import {
  CAPTURE_HARD_TIMEOUT_DEFAULT_MS, DEFAULT_BUDGET_MS, FOCUS_CYCLE_CONFIRM, WORST_CASE_STARTUP_MS, focusOrderCycled,
} from "./capture-pure.ts";
import { pacedHeldMs, pacedWait } from "./own-nvda/pace.ts";
import type { ConfirmingSeams, StartConfirmed, StartSeams, WalkBounds, WalkLoop, WalkOutcome } from "./tab-walk.types.ts";

/** Presses Tab at most this many times. The walk's length is decided by the page and by this cap, never by the clock (A11-710). */
export const MAX_TAB_STOPS = 150;
/** What a full walk is given: the cap at 1.5 s a stop, above the slowest pace read on the fleet (1.35 s; docs/tab-walk-limits-a11-1071.md). */
export const FULL_WALK_MS = MAX_TAB_STOPS * 1_500;
/**
 * The longest one Tab press may take, the retry's included. The longest gap read between two presses of a walk that was moving was 2.3 s. On
 * the limit the capture FAILS (`FAULT.FOCUS_WALK_DEADLINE`): NVDA or the browser has stopped answering.
 */
export const STOP_LIMIT_MS = 30_000;

/** What the hard timeout leaves for closing the capture after the worst start-up, the whole budget and a full walk: 25 s. */
const LADDER_CLOSE_MS = CAPTURE_HARD_TIMEOUT_DEFAULT_MS - WORST_CASE_STARTUP_MS - DEFAULT_BUDGET_MS - FULL_WALK_MS;
/** What is left to close once the clock has stopped a walk. One press took at most 2.3 s of it when measured. */
export const WALK_CLOSE_MS = 10_000;
/** How much of the closing time a walk that began late may use: 15 s. */
export const LATE_WALK_MS = LADDER_CLOSE_MS - WALK_CLOSE_MS;

/**
 * When the clock stops the walk (A11-1071): the earliest of
 * - `FULL_WALK_MS` after the later of its start and the capture's deadline;
 * - `FULL_WALK_MS + LATE_WALK_MS` after the deadline, however late it began;
 * - `WALK_CLOSE_MS` before `abandonsAtMs`, when the worker will abandon this attempt. A retry has only what the first attempt left of the
 *   hard timeout, and a login wait moves the deadline later, so the deadline alone does not say when that is.
 * A walk that moves at 1.5 s a stop and begins by the deadline never meets it. A walk that does fails with its own code and marks. It is read
 * only before a press.
 */
export function walkLimitAt(walkStartedAt: number, captureDeadline: number, abandonsAtMs: number = Number.POSITIVE_INFINITY): number {
  return Math.min(
    Math.max(walkStartedAt, captureDeadline) + FULL_WALK_MS,
    captureDeadline + FULL_WALK_MS + LATE_WALK_MS,
    abandonsAtMs - WALK_CLOSE_MS,
  );
}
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

/** Unread stops in a row that end the walk: NVDA has stopped answering, and each wait costs a full read timeout (A11-726). */
export const UNREAD_RUN_LIMIT = 3;

export type WalkStop = "cycled" | "stalled" | "silent" | "cap" | "left-page" | "browser-lost" | "unanswered";

/** What one Tab showed: the phrase, whether the page's document still holds focus, and the element's identity. */
export interface WalkObservation {
  phrase: string;
  /**
   * Why NVDA's read of this stop failed (A11-726); null when it was read. An unread stop is never a phrase: `""` would say the control
   * announces nothing, a finding against the page from a measurement not made.
   */
  unread?: string | null;
  /** `document.hasFocus()` on the page target; null when the CDP read failed. */
  inPage: boolean | null;
  /**
   * `|<host id>`, or `|<host id>><part id>` when the focus is on a part inside the host that the page's own scripts cannot see
   * (A11-1257), then `/<frame id>|…` in the same shape for each frame followed into (A11-1275, `nameStop`); null when it could
   * not be named exactly: a frame that could not be followed, or a failed read.
   */
  identity: string | null;
  /**
   * False when the page target could not be reached at all (A11-692), so NVDA was reading some other window.
   * True once the DevTools socket opened, even if the read then failed (`inPage: null`).
   */
  pageAnswered: boolean;
}

/** A stop whose read failed: how many read stops came before it, which element it was, and why it is unread. */
export interface UnreadStop { after: number; identity: string | null; reason: string }

export interface WalkState {
  stops: string[];
  /** Stops NVDA did not answer, in walk order; never part of `stops`. */
  unread: UnreadStop[];
  /** Unread stops in a row at this moment; a read stop resets it. */
  unreadRun: number;
  /** One entry per recorded stop, null where no exact identity could be read. */
  identities: (string | null)[];
  repeats: number;
  /** Set when a press passed `STOP_LIMIT_MS`: that press may still be running, and must send no further key (`stopIfAbandoned`). */
  abandoned?: boolean;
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
  return { stops: [], unread: [], unreadRun: 0, identities: [], repeats: 0 };
}

/**
 * Decide what one Tab means, and fold a recorded stop into `state`.
 *
 * Order matters: a browser that stopped answering first, then the page boundary (a browser-UI stop is never recorded, whatever else it looks like),
 * then a stop NVDA did not answer (A11-726: noted with its reason, never a phrase), then silence, then a stall, then the cycle.
 */
export function nextWalkStep(state: WalkState, { phrase, unread, inPage, identity, pageAnswered }: WalkObservation): WalkStep {
  // A browser that does not answer has no page to be in: whatever NVDA read is another window (A11-692).
  if (!pageAnswered) return { record: false, end: "browser-lost" };
  const left = leftPageBy(phrase, inPage);
  if (left) return { record: false, end: "left-page", leftPageBy: left };
  const unanswered = answeredStep(state, { phrase, unread, identity });
  if (unanswered) return unanswered;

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
  // No exact identity to decide with (inside a frame that could not be followed, after a failed read, or a first stop that had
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

/**
 * Which signal says a Tab left the page, or null: still in it. `inPage` is the browser's own answer; `phrase` is the backstop
 * for the browser's controls, as NVDA names them.
 */
export function leftPageBy(phrase: string, inPage: boolean | null): "cdp" | "phrase" | null {
  if (inPage === false) return "cdp";
  return browserUiControl(phrase) ? "phrase" : null;
}

/** A stop NVDA did not answer: listed apart from the read ones, ending the walk when it is the first element again (still listed) or the third in a row. */
function unreadStep(state: WalkState, identity: string | null, reason: string): WalkStep {
  // Listed first, whatever ends the walk: the cycle may end it, but never erases the measurement we failed to make.
  state.unread.push({ after: state.stops.length, identity, reason });
  if (returnedToFirst(state, identity)) return { record: false, end: "cycled" };
  state.unreadRun += 1;
  return { record: false, end: state.unreadRun >= UNREAD_RUN_LIMIT ? "unanswered" : null };
}

/** What NVDA's answer alone decides: an unread stop (A11-726), or silence. Null when the stop goes on to the cycle and stall decisions. */
function answeredStep(state: WalkState, { phrase, unread, identity }: Pick<WalkObservation, "phrase" | "unread" | "identity">): WalkStep | null {
  return typeof unread === "string" ? unreadStep(state, identity, unread) : readStep(state, phrase);
}

/** A stop that was read resets the unread run; silence ends the walk. Null when the stop goes on to the cycle and stall decisions. */
function readStep(state: WalkState, phrase: string): WalkStep | null {
  state.unreadRun = 0;
  return phrase ? null : { record: false, end: "silent" };
}

export type EmptyReason = "no-tabbable" | "left-page-at-once" | "silent" | "unanswered";

/** Why a walk of 0 stops is empty. Null when the walk was not empty. */
export function emptyWalkReason(
  { stopCount, end, tabbableCount }: { stopCount: number; end: WalkStop; tabbableCount: number | null },
): EmptyReason | null {
  if (stopCount > 0) return null;
  if (tabbableCount === 0) return "no-tabbable";
  if (end === "left-page") return "left-page-at-once";
  if (end === "unanswered") return "unanswered";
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

/** What `confirmLeftPage` read when the page's document lost focus mid-walk. */
export interface LeftPageEvidence {
  /** Tabbable, rendered elements after the last recorded stop in tab order; null when it could not be read. */
  tabbableAfter: number | null;
  /** `document.activeElement` (tag, role, name) and `document.visibilityState` at the `false` read; null when unreadable. */
  focus: { tag: string | null; role: string | null; name: string | null; visibility: string | null } | null;
}

export type WalkPress = WalkStep & { phrase: string; unread?: boolean };

/** The most tries a walk after a reload makes to confirm its start (A11-1220). */
export const START_TRIES = 3;

/** Everything the walk does to the world. A test scripts these; `walkTabOrder` (capture-probes.ts) wires the live ones. */
export interface WalkSeams {
  /** Tab once, then say what NVDA said and where focus is, folded into `state` by `nextWalkStep`. */
  press: (state: WalkState) => Promise<WalkPress>;
  now: () => number;
  /**
   * The walk's start, set at the last moment: blur whatever holds focus (a dialog or not) and put the sequential focus start at the top of the
   * document. Called once, immediately before the first Tab, with nothing awaited between the two (A11-724).
   */
  startAtDocument: () => Promise<DocumentStart>;
  /** After a first Tab that landed outside the page: bring the window forward, reset focus to the document start. */
  restartAtDocumentStart: () => Promise<void>;
  /** After the first recorded stop: was the walk begun inside the open modal dialog? */
  firstStopRead: () => Promise<boolean | null>;
  /** The page's own evidence for a CDP `left-page`: are there tabbable elements still ahead? */
  confirmLeftPage: (state: WalkState) => Promise<LeftPageEvidence>;
  /** Focus the last recorded stop and press Tab once more. */
  retryFromLastStop: (state: WalkState) => Promise<WalkPress>;
  /**
   * Given only for a walk after a reload (A11-1220): the reader's cursor may then be left mid-page, and its Tab goes on from the cursor, so the
   * start is confirmed before a stop is recorded.
   */
  confirmStart?: StartSeams;
}

/** What the walk's final reset found and left: who held focus when it ran (`heldBefore`) and who held it after (`heldAfter`; `null` is the document). */
export interface DocumentStart {
  reset: unknown;
  heldBefore: string | null;
  heldAfter: string | null;
}

export interface WalkResult {
  state: WalkState;
  /** `state.stops`, the recorded phrases. */
  stops: string[];
  stop: WalkStop;
  leftPageBy?: "cdp" | "phrase";
  lastPhrase: string | null;
  startCheck: { inPage: boolean | null; retried: boolean };
  walkBeganInside: boolean | null;
  /** Null when the walk did not have to confirm its start. */
  startConfirmed: StartConfirmed | null;
  /** How many of `pressTimes`, from the front, were tries at the start whose stops the walk did not keep. */
  rejectedPresses: number;
  /** `seams.now()` immediately before each Tab press the walk sent (the retry press included), so a dialog seen at time t is placed at a step (A11-743). */
  pressTimes: number[];
  /** `seams.now()` when the walk ended; `null` when it threw. */
  walkEndedAtMs: number | null;
  /** The final reset before the first Tab. `null` only when the walk made no press. */
  documentStart: DocumentStart | null;
  /** Why a CDP `left-page` ended the walk: how many tabbable elements were still ahead, and whether a retry was made. */
  leftPage?: LeftPageEvidence & { recovered: number; early: boolean };
}

/**
 * One walk of the tab order from the document start (A11-710). It ends at `cycled`, `stalled`, a confirmed `left-page`,
 * `silent`, `unanswered`, `browser-lost` or `cap`, and never because time ran out: when the clock has passed `limitAt` before a press, or a press
 * has not answered in `STOP_LIMIT_MS`, it THROWS `FOCUS_WALK_DEADLINE` and returns nothing, so no silently short `focusOrder` can be recorded.
 * A walk that has ended is returned whatever the clock says (A11-1071).
 *
 * A CDP `left-page` (`document.hasFocus()` false) is not always the page's end: on 18114 one pass lost focus after 17
 * stops where the other went on for 129. So it is confirmed before it ends the walk. No tabbable element ahead is a real
 * end, and so is a count that cannot be read (the last stop is in a frame or shadow root: a retry from there would start from
 * an unknown place). Otherwise the last stop is focused again and Tab pressed once more, once per walk; a second early leave ends it.
 * A browser-UI phrase (Edge's own toolbar spoke) is the page's real end and ends it at once.
 */
export async function runTabWalk(rawSeams: WalkSeams, limitAt: number, maxStops: number = MAX_TAB_STOPS): Promise<WalkResult> {
  const unwalked = newWalkState();
  const result: WalkResult = {
    state: unwalked, stops: unwalked.stops, startConfirmed: null, rejectedPresses: 0, stop: "cap", lastPhrase: null, startCheck: { inPage: null, retried: false }, walkBeganInside: null, documentStart: null,
    pressTimes: [], walkEndedAtMs: null,
  };
  const seams = withPressLimits(rawSeams, result.pressTimes);
  let recovered = 0;
  for (let i = 0; i < maxStops; i += 1) {
    if (seams.now() > limitAt) throw walkDeadlineFault(result.state.stops.length, maxStops);
    let step = await (i === 0 ? walkStart(seams, result, { limitAt, maxStops }) : seams.press(result.state));
    const { state } = result;
    if (i === 0 && !step.end) result.walkBeganInside = await seams.firstStopRead();
    if (endedByCdpLeftPage(step, state)) {
      const evidence = await seams.confirmLeftPage(state);
      const early = evidence.tabbableAfter !== null && evidence.tabbableAfter > 0;
      result.leftPage = { ...evidence, recovered, early };
      if (early && recovered === 0) {
        recovered = 1;
        await pacedWait(); // before the retry puts the focus back, not between that and its Tab
        step = await seams.retryFromLastStop(state);
        result.leftPage.recovered = step.end ? 0 : 1;
      }
    }
    if (!step.unread) result.lastPhrase = step.phrase;
    if (step.end) { result.stop = step.end; result.leftPageBy = step.leftPageBy; break; }
  }
  result.walkEndedAtMs = seams.now();
  return result;
}

/** The seams, with each Tab press (`press` and the retry's) stamped into `pressTimes` just before it is sent, and given `STOP_LIMIT_MS`. */
function withPressLimits(seams: WalkSeams, pressTimes: number[]): WalkSeams {
  const limited = (send: WalkSeams["press"]) => (state: WalkState) => {
    const stamped = () => {
      pressTimes.push(seams.now());
      const heldBefore = pacedHeldMs();
      return answeredInTime(send(state), state, pressTimes.length, () => pacedHeldMs() - heldBefore);
    };
    // A11-1126: a paced press is stamped when it is sent, not when its hold begins.
    const wait = pacedWait();
    return wait ? wait.then(stamped) : stamped();
  };
  return { ...seams, press: limited(seams.press), retryFromLastStop: limited(seams.retryFromLastStop) };
}

/**
 * `press`, or the walk's fault once `STOP_LIMIT_MS` has passed without its answer. A press that rejects later is already handled
 * by the race. What a paced capture held the press's keys (`heldMs`, A11-1126) is not counted.
 */
async function answeredInTime(press: Promise<WalkPress>, state: WalkState, pressNumber: number, heldMs: () => number): Promise<WalkPress> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let allowedMs = 0;
  const limit = new Promise<never>((_resolve, reject) => {
    const expire = () => {
      const more = heldMs() - allowedMs;
      if (more > 0) {
        allowedMs += more;
        timer = setTimeout(expire, more);
        return;
      }
      state.abandoned = true;
      reject(captureFault(FAULT.FOCUS_WALK_DEADLINE,
        `Tab press ${pressNumber} of the walk did not answer in ${STOP_LIMIT_MS} ms, after ${state.stops.length} recorded stop(s)`));
    };
    timer = setTimeout(expire, STOP_LIMIT_MS);
  });
  try {
    return await Promise.race([press, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** Called before each key a press sends: one the walk gave up on must not type into the screen reader of the capture after it. */
export function stopIfAbandoned(state: WalkState): void {
  if (state.abandoned) throw captureFault(FAULT.FOCUS_WALK_DEADLINE, "the Tab walk gave up on this press");
}

type StartAttempt = Awaited<ReturnType<typeof tryStart>>;

/**
 * The walk's first stop, within `limitAt` and `maxStops` of `bounds`, folded into `result`. Without `confirmStart` on `seams`, one Tab from
 * the document start. With it (A11-1220), each try puts the reader's cursor at the top before that Tab, and the start is confirmed when no tab
 * stop comes before the landing element, or when two tries in a row land on the same one. Two and not "the first tab stop": a reader may rightly
 * begin a little below it, and a cursor that was not reset moves on, so a wrong start does not repeat. Each try has a `WalkState` of its own;
 * only the last one's goes on into the walk.
 */
async function walkStart(seams: WalkSeams, result: WalkResult, bounds: WalkBounds): Promise<WalkPress> {
  const { confirmStart } = seams;
  if (!confirmStart) return firstTab(seams, result.state, result);
  return confirmedStart({ ...seams, confirmStart }, result, bounds);
}

/** `walkStart`'s tries, for `seams` that confirm the start, within `bounds`, until one is kept in `result`. */
async function confirmedStart(seams: ConfirmingSeams, result: WalkResult, bounds: WalkBounds): Promise<WalkPress> {
  const tries: StartAttempt[] = [];
  for (;;) {
    tries.push(await tryStart(seams, result, bounds));
    if (isLastTry(tries)) return keepLastTry(result, tries);
  }
}

/** One try: the cursor to the top, then the first Tab of `seams` into a walk of its own, its press stamped in `result`, unless `limitAt` of the bounds has passed (`maxStops` is named in that fault). */
async function tryStart(seams: ConfirmingSeams, result: WalkResult, { limitAt, maxStops }: WalkBounds) {
  if (seams.now() > limitAt) throw walkDeadlineFault(0, maxStops);
  const rejectedPresses = result.pressTimes.length;
  Object.assign(result, { startCheck: { inPage: null, retried: false } });
  const state = newWalkState();
  const said = await seams.confirmStart.cursorToTop();
  const step = await firstTab(seams, state, result);
  const identity = landedOn(state);
  const before = await seams.confirmStart.tabStopsBefore(identity);
  return { state, step, identity, rejectedPresses, record: { said, phrase: step.phrase, before } };
}

/** The last of `tries` confirms the start, is the `START_TRIES`th, or found the browser lost. */
function isLastTry(tries: readonly StartAttempt[]): boolean {
  return isAtStart(tries) || tries.length === START_TRIES || tries.at(-1)?.step.end === "browser-lost";
}

/** No tab stop comes before where the last of `tries` landed, or it landed where the one before it did. */
function isAtStart(tries: readonly StartAttempt[]): boolean {
  const last = tries.at(-1);
  return last?.record.before === 0 || (typeof last?.identity === "string" && last.identity === tries.at(-2)?.identity);
}

/** The walk goes on from the last of `tries`: its state and press become `result`'s, with what every try read. */
function keepLastTry(result: WalkResult, tries: readonly StartAttempt[]): WalkPress {
  const { state, step, rejectedPresses } = tries.at(-1) as StartAttempt;
  const startConfirmed = { confirmed: isAtStart(tries), tries: tries.map(({ record }) => record) };
  Object.assign(result, { state, stops: state.stops, rejectedPresses, startConfirmed });
  return step;
}

/** The identity of the element the first Tab of `state` landed on, read or unread. */
function landedOn(state: WalkState): string | null {
  return state.identities[0] ?? state.unread[0]?.identity ?? null;
}

/**
 * The smallest run of elements the walk of `identities` ended up repeating, when it made at least two full laps of it (A11-1220). A stop with no
 * identity matches none. It is a record only: it ends no walk and drops no stop, since going round is what a page that keeps focus in a dialog does.
 */
export function repeatingRun(identities: readonly (string | null)[]): WalkLoop | null {
  for (let length = 1; 2 * length <= identities.length; length += 1) {
    const run = runOfLength(identities, length);
    if (run.laps >= 2) return run;
  }
  return null;
}

/** The tail of `identities` that repeats every `length` stops: where it begins and how many full laps it makes. */
function runOfLength(identities: readonly (string | null)[], length: number): WalkLoop {
  let firstAt = identities.length - length;
  while (firstAt > 0 && identities[firstAt - 1] !== null && identities[firstAt - 1] === identities[firstAt - 1 + length]) firstAt -= 1;
  return { length, firstAt, laps: Math.floor((identities.length - firstAt) / length) };
}

/**
 * Why the walk is no reading of the page's tab order, or null when it is one: a Tab press in `swallowed` that failed in a walk whose `stop` says
 * it did not get round (A11-1122), or a start that `startConfirmed` says could not be confirmed (A11-1220).
 */
export function walkFailureMessage({ stop, swallowed, startConfirmed }: WalkOutcome): string | null {
  const [firstSwallowed] = swallowed;
  if (firstSwallowed !== undefined && stop !== "cycled") return firstSwallowed;
  if (!startConfirmed || startConfirmed.confirmed) return null;
  return `the walk's start was not confirmed after ${startConfirmed.tries.length} tries, so it may have begun mid-page`;
}

/** The walk's first Tab, asserted to land inside the page: when it does not, bring the window forward, reset and Tab again once. */
async function firstTab(seams: WalkSeams, state: WalkState, result: WalkResult): Promise<WalkPress> {
  const outside = (end: WalkStop | null) => end === "left-page" || end === "browser-lost";
  // The one place the walk's start is set, and the press is the very next statement: whatever a banner's timer or a focus trap did since the
  // probes ran is undone here (A11-724). No branch on a dialog.
  await pacedWait(); // A11-1126: a paced capture waits before the start is set, never after it
  result.documentStart = await seams.startAtDocument();
  let step = await seams.press(state);
  result.startCheck.inPage = !outside(step.end);
  if (!result.startCheck.inPage) {
    result.startCheck.retried = true;
    await pacedWait();
    await seams.restartAtDocumentStart();
    step = await seams.press(state);
    result.startCheck.inPage = !outside(step.end);
  }
  return step;
}

/** A CDP `left-page` after at least one recorded stop is the only ending that is confirmed before it ends the walk. */
function endedByCdpLeftPage(step: WalkStep, state: WalkState): boolean {
  return step.end === "left-page" && step.leftPageBy === "cdp" && state.stops.length > 0;
}

function walkDeadlineFault(stops: number, maxStops: number) {
  return captureFault(FAULT.FOCUS_WALK_DEADLINE,
    `the Tab walk reached its safety limit after ${stops} stop(s) of at most ${maxStops}; a walk the clock cut short is not recorded`);
}
