/**
 * capture-probes.ts — walk a live page by structural type and run the ~30 probes that observe how it
 * responds to interaction.
 *
 * Split out of `capture-core.ts`'s "Structural navigation + interaction phase" section, moved as ONE
 * unit rather than by individual probe: several probes here reference each other's lessons directly in
 * their own comments (`probeFocusContext`, `probeTypedFeedback`, `probeArrowNavigation`,
 * `probeDialogEscape` and `probeFocusReveal`/`walkToReveal` all cite a sibling's retry pattern, escape
 * handling, or walk-not-single-press fix), and separating them would make that cross-reference invisible
 * to whoever edits one next — the same shape CLAUDE.md records four times over for this file. `probeOrder`
 * and the sequencing in `probePasses`/`navigateByStructure` are equally load-bearing and untouched; this
 * is a movement of code, not a reordering.
 *
 * Depends on `capture-setup.ts` for the handful of primitives the browser/NVDA lifecycle also needs
 * (`withTimeout`, `errMsg`, `anchorToTop`, `waitForSpeechQuiet`, `refreshBrowseBuffer`, `reportedTitle`)
 * — imported rather than duplicated, so there is still exactly one definition of each. `capture-core.ts`
 * calls back in at exactly one place, `navigateByStructureThenAudit`, to run this whole phase; nothing
 * here calls back into `capture-core.ts`.
 */
import { actBoundMs, typeBoundMs } from "./page-clock-session.ts";
import {
  crossCheckStructure, dedupeKey, elementsListRowName, MIN_CONTROL_NAME_LEN, probeKindFor,
  sweepStepFromSpeech, focusWalkTruncated, sweepObservation, notObserved, failedObservation, walkError, type ProbeFailure, recordWhatWasAsked,
  focusInFrameOf, focusRestoreDecision, focusRestoredRecord, heldInFrame, heldInModal, recordNotRunInModal, sealedModalReason, type ModalHold,
  focusRevealVerdict, focusEventVerdict, censusGrowth, focusResetOutcome, titleSourceVerdict,
  activationBudgetMark, activationLeftTheSite, markLeftSite, notRunAfterLeaving, SWEPT_CHANNELS,
  pageSpeechAfter, isUnresolvedDocumentTitle, submittedVerdict,
  mayPressToClose, disclosureRestore, alreadyClosedAgain, leftOpenBeforeWalk,
  openVerdict, openRecord, notPressed, namesButton, formWalkEnd, type FormWalkTracker, isTheOpener, type OpenRecord, probeSequencePlan,
  preWalkDeadlines,
  formPressCount,
  readFocusAfterTab, routeChangeNavigated,
} from "./capture-pure.ts";
import {
  currentPageUrl, mediaCensus, formInputCensus, structuralCensus, domCensus, truncatedAnnouncements,
  restoreTopDocumentFocus,
  installFocusEventLog, collectFocusEventLog, resetFocusToDocumentStart, readOpenDialog, focusIsInsideOpenDialog, documentTitle,
  msSinceScroll, installPageStateWatch, restorePageAsLoaded, installSubmitEventLog, collectSubmitEventLog, pageExtent, navigateExisting, installDocumentWatches, collectDialogWatch, keepDialogWatchLog,
  focusedElementIdentity, tabbableCount, tabStopCount, bringPageToFront, calmPage, waitForScrollToSettle,
  installLiveTextLog, readLiveTexts, readLiveTextSnapshot, openPageSession, FOCUS_RESTORE_EXPRESSION, readLeftPageEvidence, refocusStop, enterSealedModal, readTabStopsBefore,
} from "./browser-session.ts";
import { restAfterScroll, restsFromNow, type RestTally } from "./press-rest.ts";
import { pacedWait } from "./own-nvda/pace.ts";
import { pressWaitRequest, restsBeforePress } from "./screen-reader-backend.ts";
import { startPressWait } from "./end-of-speech.ts";
import { checkSilence, heardByFixedWait, waitForAnnouncement as waitForLog, PRESS_WAIT, type PressLog } from "./press-answer.ts";
import { watchPageAfterPress } from "./page-after-press.ts";
import {
  guardedAdvance, decideEscape, fillInFocusMode, DEEP_ACTIVE_ELEMENT_EXPRESSION,
  type EscapeDecision, type FillSeams, type GuardedAdvance, type ModeMemory, type TypedLatch,
} from "./configured-walk-focus.ts";
import { currentModeOf, escapeHoldFor, focusRevealHeldForDialogAtStart, sealedModalName, type EscapeHoldReads } from "./pre-walk-dialog-state.ts";
import type { HoldAt } from "./pre-walk-dialog-state.types.ts";
import { ACTIVATION_P90_MS, SWEEP_STEP_BUDGET_MS, SWEEP_STEP_P90_MS, censusOfType, sweepBudget, sweepStepPlan, type SweepCensus, type SweepLabel, type SweepStepPlan } from "./sweep-budget.ts";
import {
  ensureBrowseMode, focusTypesIntoPage, modeAnnounced, NO_KEYBOARD, FOCUS_DESCRIPTOR_EXPRESSION, startInputWatch,
  unexpectedInput, pageTypedIntoMessage, typingFieldIdentity, focusMoveWatch, type FocusMove, type BrowseModeIo, type FocusDescriptor, type BrowseModeOptions, type InputWatch,
} from "./browse-mode-guard.ts";
import { MAX_REPRESSES, quickNavPresser, type KeyListener, type KeysCancelled, type PlaceVerdict } from "./quick-nav-press.ts";
import { proveAtEdge, proveOnTheWay, stepBack, type KnownPath, type Proof } from "./sweep-place.ts";
import { calmingIncomplete, newScrollSettleTally, recordScrollSettle, type ScrollSettleTally } from "./clean-capture.ts";
import { readFocusOrUnread } from "./focus-read.ts";
import { modeSoundQuestion, proveBrowseMode, type BrowseModeProofSeams, type ModeSoundSeams, type PageFocus, type ProbeExit } from "./browse-mode-proof.ts";
import { untilQueueFree } from "./guidepup-session.ts";
import { settledFocusExpression, type ReadSettledFocus, type SettledRead } from "./settled-focus.ts";
import { TRAP_REPEATS, newWalkState, nextWalkStep, emptyWalkReason, walkRefusal, runTabWalk, walkLimitAt, stopIfAbandoned, repeatingRun, walkFailureMessage, leftPageBy, type DocumentStart, type WalkSeams } from "./tab-walk.ts";
import type { BeginTry, StartIo, StartSeams } from "./tab-walk.types.ts";
import { captureFault, FAULT, faultCode } from "./capture-faults.ts";
import { withNewDocument } from "./route-document.ts";
import { sweepWithPageExtent } from "./sweep-page-extent.ts";
import { sameElement, watchMeeting, type MeetingResult } from "./sweep-meeting.ts";
import { readOnlyLine } from "./sweep-only-line.ts";
import { forwardWalkAfter, isLeafSweepType, shouldRecoverSilence, type ForwardWalk } from "./sweep-walk-plan.ts";
import { matchesFieldName, matchesWithin, fillActionFor } from "./field-match.ts";
import { setTimeout as sleep } from "node:timers/promises";
import {
  withTimeout, errMsg, anchorToTop, waitForSpeechQuiet, refreshBrowseBuffer, reportedTitle,
  NAV_TIMEOUT_MS, QUERY_TIMEOUT_MS, STATE_POLL_MS,
  // `nvda`/`ensureGuidepup` rather than `@guidepup/guidepup` directly (#1772): that package throws at
  // IMPORT where no screen reader exists, so importing it here statically crashed every consumer of this
  // file on any other host. `capture-setup.ts` already owns the one lazy-loaded binding; `nvda` is a live
  // `export let`, so it reflects whatever `ensureGuidepup()` fills in there.
  nvda, ensureGuidepup, modeSounds, refuseForeignWindow, waitForPageToSettle,
} from "./capture-setup.ts";
import { sweepGrowth } from "./sweep-growth.ts";
import { readFirstLink, type FirstLinkRead } from "./page-top.ts";
import { keyboardReturnMarker, markedReloadSeams, type AfterStep, type MarkStep } from "./keyboard-return-steps.ts";
import { emptyPageLeftBy, preparationFor, reloadBeforeWalk, reloadUnlessAsLoaded, tabbableAtLoadFrom, type WalkStartReload, type WalkStartReloadSeams } from "./walk-start-reload.ts";
import type { BufferQuietWait } from "./buffer-quiet.ts";
import type { ContextWalk, ContextWalkRequest, RevealDismissal, RevealDismissalRequest, RevealWalk } from "./capture-probes.types.ts";
import type { ScreenReaderSession } from "./screen-reader-session.ts";
import { BEFORE_FIRST_SWEEP, refreshBeforeSweeps, refreshNotConfirmed } from "./refresh-before-sweeps.ts";
import { mustLoadAfterPressing, mustReloadBeforePressing, pressStopsAt, runPressStep } from "./press-last.ts";

// JSON from the browser or the page (a CDP reply, a `page.evaluate` result, a request body): its shape is the other end's, and
// modelling it is a job of its own. Named once here so the boundary is greppable and `no-explicit-any` still bites everywhere else.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Untyped = any;

/**
 * The mark log, threaded through almost every function here. Aliased rather than re-described: this
 * file passes it to forty of them, and forty inline shapes is forty chances to disagree.
 */
type Diag = import("./capture-pure.ts").CaptureDiagnostics;

type CapturedStructure = { headings: string[], landmarks: string[], formFields: string[], graphics: string[], links: string[], lists: string[], tableCells: string[], frames: string[] };

type AnnouncedChange = { control: string, after: string, afterUnresolved?: boolean, restored?: boolean | null };

type CapturedInteraction = { controls: string[], stateChanges: AnnouncedChange[], formChanges: AnnouncedChange[], postSubmitFields: string[], focusOrder: string[], routeChange?: unknown, navigatedOnSubmit?: unknown, postSubmitNames?: string[], leftSite?: unknown };

/**
 * Whether this capture ASKED about a channel, and what it can support if it did — capture-protocol 9.
 *
 * Every channel except `media` is a bare array, and a bare array cannot say why it is empty. `media` has
 * been alone in getting this right for the whole project, with a comment saying so. Measured over 6,467
 * corpus captures: `formChanges` empty on 4,830 with **3,006 never asked**, `postSubmitFields` 55%, and
 * `tableCells` empty on 6,095 with NOT ONE where the tool could say the page has no table. Ten of the 28
 * model features read only such channels, so a `0` they treat as a fact about the page is usually a fact
 * about the request.
 *
 * A RELOCATION rather than new instrumentation: the probe flags decide what runs and `collectByType`
 * already records why every sweep stopped. Both went to `diagnostics`, a FORBIDDEN_INPUT_KEY — the
 * capture's own record of its method, filed as debugging output. This makes it evidence.
 *
 * ADDITIVE: every existing channel keeps its exact type, so the 28 files that read them are untouched and
 * an older consumer ignores this entirely — the same shape as `fault` and `captureId`.
 *
 * Named once because six sites write one — the eight-call-site lesson the browser preset records.
 */
type Observation = { asked: boolean, complete?: boolean, why?: string, activated?: number, insideModal?: string, heldBy?: string, failed?: ProbeFailure,
            stop?: { prev: string, next: string } };

/**
 * The round-trip ledger a sweep threads through every call. `count` is the trip total the capture has always
 * reported. The three milliseconds say what those trips cost: `performMs` is the NVDA keystroke, `logMs` every
 * `spokenPhraseLog` read, `quietMs` the silence waits `awaitLateSpeech` makes and the buffer
 * wait before an end anchor (A11-1013). `itemMs` is the `onItem` work a sweep
 * does between trips (the formField probe's activation and its speech waits), which the three trip buckets never
 * covered. The split is the instrument for #1685: a recapture reads which of the four a direction is made of.
 * The buckets are fractional milliseconds read from `performance.now()`, so a quick round is not rounded to zero.
 */
type Trips = { count: number, performMs: number, logMs: number, quietMs: number, itemMs: number };

/**
 * Runs one round and adds its wall-clock to one of the ledger's buckets, however the round ends. A round is a trip
 * or, for `itemMs`, the `onItem` work between trips; neither adds to `count`.
 */
export async function spendTrip<T>(trips: Trips, bucket: "performMs" | "logMs" | "quietMs" | "itemMs", round: () => Promise<T>): Promise<T> {
  const startedAt = performance.now();
  try {
    return await round();
  } finally {
    trips[bucket] += performance.now() - startedAt;
  }
}

/**
 * The two directions' splits, each the bucket deltas between two edges of the ledger: the start, the far end of
 * the backward walk, and the end. Pure, so the mapping from edge to direction is checked without running a sweep.
 */
export function splitByDirection(atStart: Trips, afterPrev: Trips, atEnd: Trips) {
  const between = (from: Trips, to: Trips) => ({ tripPerformMs: to.performMs - from.performMs,
    tripLogMs: to.logMs - from.logMs, tripQuietMs: to.quietMs - from.quietMs, tripItemMs: to.itemMs - from.itemMs });
  return { prevSplit: between(atStart, afterPrev), nextSplit: between(afterPrev, atEnd) };
}

/**
 * Runs the backward walk then the forward one, and takes the ledger's edges where they meet: before the first walk,
 * after it, and after the second. `onPrevDone` fires at the middle edge, so the caller can read what the backward walk
 * left behind before the forward walk pushes more into the same array. This is the seam `collectByType` runs through,
 * so a test can drive the real edge-taking with stub walks.
 */
export async function walkBothDirections<P, N>(trips: Trips, walks: {
  prev: () => Promise<P>, next: () => Promise<N>, onPrevDone: () => void,
}) {
  const atStart = { ...trips };
  const prevOutcome = await walks.prev();
  const afterPrev = { ...trips };
  walks.onPrevDone();
  const nextOutcome = await walks.next();
  const atEnd = { ...trips };
  return { prevOutcome, nextOutcome, ...splitByDirection(atStart, afterPrev, atEnd) };
}

/** What a walk ended on, as far as the walk decision reads it. */
type WalkEnd = { stop?: string, steps?: number } | undefined;

/**
 * Everything the walk decision touches, as one seam: the two walks, the three positionings and the row count. A test
 * passes stubs and drives `walkSweep`'s real decision (A11-695); `collectByType` passes the live presses.
 */
export type SweepWalks<P extends WalkEnd, N extends WalkEnd> = {
  type: string,
  prev: () => Promise<P>, next: (forward: ForwardWalk) => Promise<N>, found: () => number, onPrevDone: () => void,
  /** `Control+End`, then wait for the speech to settle. */
  anchorEnd: () => Promise<void>,
  /** `anchorToTop`: Escape, `Control+Home`, speech-quiet. */
  anchorTop: () => Promise<void>,
  /** From the top: step off the first element and back onto it (A11-810). False when the walk must go to the top again first. */
  readHead: () => Promise<boolean>,
  escape: () => Promise<void>,
  /** One backward step from the end, unrecorded: the caret then stands on the last element the backward walk read. */
  tailStep: () => Promise<void>,
  /** The walk presses controls as it reads (`onItem`, the press step), so rows can appear below the caret mid-walk: the forward walk stays whole. */
  activates?: boolean,
  /** The page's census says it may hold this type, so a walk that found nothing is asked again from the top (A11-1250). */
  mayHold?: boolean,
};

/**
 * The two walks of one sweep, decided by `sweep-walk-plan.ts`: a leaf sweep starts at the document's end, walks
 * backwards once, and follows with a tail check (or the first elements, when capped) instead of the whole page again.
 * A first-step silence is retried once after Escape and the end anchor.
 */
export async function walkSweep<P extends WalkEnd, N extends WalkEnd>(trips: Trips, walks: SweepWalks<P, N>) {
  const anchored = isLeafSweepType(walks.type);
  let silentRecovery: SilentRecovery | undefined;
  let forward: ForwardWalk = "fromHere";
  const walked = await walkBothDirections(trips, {
    prev: async () => {
      if (anchored) await walks.anchorEnd();
      let outcome = await walks.prev();
      // Only a sweep that anchored at the end: a container's caret was put at the top on purpose, and Escape on the
      // post-submit rescan could dismiss the very dialog it reads.
      if (anchored && shouldRecoverSilence({ prevStop: outcome?.stop, prevSteps: outcome?.steps, found: walks.found() })) {
        outcome = await retryAfterEscape(walks);
        silentRecovery = { tried: true, recovered: outcome?.stop !== "silent" || walks.found() > 0 };
      }
      forward = forwardWalkAfter({ type: walks.type, prevStop: outcome?.stop, anchoredAtEnd: anchored && !walks.activates,
        found: walks.found(), mayHold: walks.mayHold });
      return outcome;
    },
    onPrevDone: walks.onPrevDone,
    next: async () => {
      if (forward === "tail") { await walks.anchorEnd(); await walks.tailStep(); }
      if (forward === "fromTop") await startAtTop(walks);
      return walks.next(forward);
    },
  });
  return { ...walked, forward, anchored, silentRecovery };
}

type SilentRecovery = { tried: true, recovered: boolean };

/**
 * Puts the caret where the walk from the top starts. Quick navigation never reaches the element the caret is on, so the first
 * element is read by `readHead`. When it heard none, that step may have left the caret ON the first of the type, which the
 * walk would then skip: back to the top. Not after the deadline, when the walk takes no step.
 */
async function startAtTop(walks: Pick<SweepWalks<WalkEnd, WalkEnd>, "anchorTop" | "readHead">) {
  await walks.anchorTop();
  if (!(await walks.readHead())) await walks.anchorTop();
}

/** The one retry of a sweep that heard nothing at its first step: Escape, the end anchor, the backward walk again. */
async function retryAfterEscape<P extends WalkEnd>(walks: Pick<SweepWalks<P, WalkEnd>, "escape" | "anchorEnd" | "prev">): Promise<P> {
  await walks.escape();
  await walks.anchorEnd();
  return walks.prev();
}

/**
 * What a sweep carries. `trips` is REQUIRED and that is the point: adding it to `collectByType` and
 * spelling the context out at one call site instead of spreading it threw on the function's first line,
 * before any sweep ran, and returned `postSubmitFields: []` on all 2,122 captures with every check
 * green. A declared shape makes that a compile error rather than an empty field.
 */
type SweepContext = { out: string[], seenKeys: Set<string>,
            /** A11-1080: the row last handed to `onHeard` was taken back; the walk will hear it again. */
            onUnheard?: () => void,
            onItem?: ((phrase: string) => Promise<unknown> | unknown) | null,
            deadline: number, diag: Diag, label: string, trips: Trips,
  /** The press step walks the form fields as their sweep does, but is no sweep of the page: its own walk type and mark (A11-808). */
  walkAs?: string, markAs?: string,
            /** A11-969: further fields of the walk's mark, read when it is made. */
            markAlso?: () => object,
            observed?: Record<string, Observation>, observedAs?: string,
            trace?: string[], ended?: () => boolean,
            /** A11-710: how much of the capture's budget was held back from this sweep for the Tab walk; 0 when none was. */
            reservedMs?: number,
            /** A11-724: where the whole sweep budget ends; `deadline` is this type's own share of it, so a stop before `budgetEnd` is the share's. */
            budgetEnd?: number,
            /** A11-763: the most steps each direction may take, from the page's step plan; absent means `MAX_SWEEP_STEPS`. A lower cap ends as `budget`, not `cap`. */
            maxSteps?: number,
            /** A11-763: where a sweep under a step plan that still reached the clock is named, so the plan's mark can say so. */
            overrun?: string[],
            /** A11-804: the page's census count of this type, which shortens the run that proves the two walks met; absent when it could not be read. */
            census?: number | null,
            /** A11-1250: the census says the page may hold this type; see `censusMayHold`. */
            mayHold?: boolean,
            /** A11-804: told every announcement a step heard (after the echo check, before de-duplication) and the row count after it was recorded; true ends the walk as `met`. */
            onHeard?: (phrase: string, rows: number) => boolean,
            /** A11-810: steps of this direction already taken, which count against its cap: the first element, read before a walk from the top. */
            stepsTaken?: number,
            /** A11-918: how this walk finds its place again after the page moved the cursor; absent, the key is just pressed again. */
            place?: PlaceRule,
            /** A11-918: positions the cursor where this sweep started, for the second try after a lost place; `Control+End` when absent. */
            restart?: () => Promise<void> };

/** What the `sweep` mark says of the places a sweep lost to a cancelled key (A11-918). */
type PlaceTally = { regained: number, steps: number, sweptAgain: boolean, lost: boolean };

/** How one walk finds its place again. */
type PlaceRule = {
  tally: PlaceTally,
  /** Put the cursor where this walk was started from. Used when the walk has no item to find again, and only once. */
  position: () => Promise<PlaceVerdict>,
  /** Read back to the last item: `opposite` is the other direction's command, `atEdge` says the items start at the document's edge, `before` are items read before this walk. */
  regain?: { opposite: object, atEdge: boolean, before: readonly string[] },
};


// --- Tunables. Named so the timing/limits can be reasoned about and adjusted
// in one place rather than hunting for bare numbers in the control flow. ---
// What the captured evidence MEANS. Bump this by hand when a change alters the shape or
// semantics of the output -- a new field that a signal reads, a probe that announces differently,
// a navigation change that reorders what is heard.
//
// Deliberately separate from the worker's code hash (`/health.code`), which changes on every edit
// including comments. The hash is right for "is this worker running my code"; it is wrong for the
// capture cache, where it would invalidate all 1,061 pairs because someone reworded a comment.
// This constant is what the cache keys on, so it must move only when the evidence really changes.
//
// Bumping it forces a full recapture. That is the point.
//
// Full history of every bump and why: docs/capture-protocol-version-history.md. The
// pattern that repeats: additive alone does not excuse skipping a bump if the SAME page can now
// produce DIFFERENT evidence than before, and bundling an evidence change with a recapture already
// in flight is how this file's own rule pays for the fleet time once rather than twice.
/**
 * What `probeTypedFeedback` types. Six digits: enough to trip a length rule, keyboard-safe, and bound by
 * no quick-navigation script. Named because it is compared against the speech log to separate NVDA's echo
 * from the page's own announcement -- a literal here and a character class there would drift apart.
 */
// How far 3.2.1 walks the tab order looking for a control that changes context on focus.
//
// Bounded because every stop costs a title read, and unbounded would make a page with a long nav bar the
// most expensive capture in the corpus. Eight is past the furniture `page()` adds — a skip link and a
// six-item list — and into the page's own controls, which is where the criterion's failure lives.
const FOCUS_CONTEXT_STOPS = 8;

// Same budget and the same reason as FOCUS_CONTEXT_STOPS: far enough past a skip link and a nav list
// to reach the page's own controls, near enough that a page revealing nothing costs eight tabs.
const FOCUS_REVEAL_STOPS = 8;

const TYPED_PROBE_TEXT = "123456";

const ACT_TIMEOUT_MS = 5_000; // activating a control (Enter)

/**
 * Per-direction cap on a quick-nav sweep — sized for a REAL page, not a dataset page.
 *
 * Was 40, which is generous for the generated corpus (its largest page has 40 links by construction) and too
 * small for anything published: a real marketing page reported `link (cap)` in BOTH directions, having seen 48
 * links on a page whose initial HTML alone contains 57 `<a href>`. The tool then said "examination was
 * INCOMPLETE", which is honest but useless — a partial sweep means an absence of findings among the elements it
 * never reached is not evidence they are correct, so the page was sampled rather than validated. Validating the
 * whole page is the entire point of this product.
 *
 * The deadline, not this number, is what should end a sweep on a pathological page. This exists only so a
 * quick-nav that wraps forever cannot spin.
 *
 * Lowered from 250 to 150 (agent-org#1644, Lever B of #5654). At 250 this cap is the bound a worst page reaches:
 * on fleet captures at protocol 21 (ikea, not a runner) `formField` ended on `cap` in 4 of 5 `A-ikea` captures and
 * in all 3 `B-ikea`, spending 227-319 s of a 455-460 s page there. 150 is still above every real element count
 * recorded in this comment (48 links), so an ordinary page is not read less. A form whose fields lie past step 150
 * would be, and what that costs as evidence is NOT measured here: the recapture that measures it is agent-org#1695,
 * and this value stands until that reading says otherwise.
 */
export const MAX_SWEEP_STEPS = 150;

/**
 * How many times a silent sweep step waits for late speech before believing the page ran out.
 *
 * Three, and each wait is a speech-quiet poll rather than a fixed sleep. Bounded because a genuinely stuck
 * sweep must still end, and small because NVDA's real end-of-page answer is spoken ("no next heading") and
 * arrives on the first read — this only covers speech that was late, not speech that will never come.
 */
const SWEEP_SILENT_RETRIES = 3;

// --- Structural navigation + interaction phase ----------------------------

// Skim the page by element type (headings, landmarks, form fields) via NVDA
// quick-nav, and — while a control is under the cursor — operate it to capture
// the announcements only interaction reveals. Returns the structure model and
// the interaction model.
/**
 * THE DOM-ONLY EVIDENCE onto the result, and each census's diagnostics onto its own mark -- attributes no
 * screen reader can report, so the only fields in a capture NVDA could not have produced.
 *
 *   `media`       1.4.2 Audio Control: `autoplay` and `muted` have no accessibility-tree equivalent.
 *   `formInputs`  1.3.5 Identify Input Purpose (#170, `media`'s twin): each control's `autocomplete`
 *                 attribute. `[]` means the page has no form control. `total` sits BESIDE `count` on its mark
 *                 because `elements` is capped (`FORM_INPUT_CAP`), and a truncated list that reads as complete
 *                 is the defect one layer on. Both are numbers on a `formInputCensus` mark, which no census
 *                 reader takes element counts from (`censusElementCounts` and `censusFromDiagnostics` read
 *                 `structureCensus` only).
 *
 * Null means the census did not run, and the rules reading these make no claim on null -- a probe failure
 * must never become a silent pass. Assigned onto `result` rather than a new top-level field so each travels
 * with the rest of the evidence. `.elements` only -- `targetMatch`/`candidates`/`targetUrl`/`expectedUrl` are
 * diagnostic, not evidence, and go on the mark instead, exactly like `census`/`dom`.
 *
 * @param {Record<string, any>} result the structural pass's accumulator
 * @param {{ mediaRead: Record<string, any> | null, formsRead: Record<string, any> | null,
 *           readAt: Record<string, { readAt: { startedAtMs: number, tookMs: number } }> }} reads
 * @param {Diag} diag
 */
function recordDomOnlyEvidence(result: Record<string, Untyped>, { mediaRead, formsRead, readAt }: {
        mediaRead: Record<string, Untyped> | null; formsRead: Record<string, Untyped> | null;
        readAt: Record<string, { readAt: { startedAtMs: number; tookMs: number; }; }>;
    }, diag: Diag) {
  result.media = mediaRead?.elements ?? null;
  diag.mark("mediaCensus", mediaRead
    ? { count: mediaRead.elements?.length ?? null, targetMatch: mediaRead.targetMatch,
        candidates: mediaRead.candidates, targetUrl: mediaRead.targetUrl, expectedUrl: mediaRead.expectedUrl,
        ...readAt.media }
    : { error: "not counted", ...readAt.media });
  result.formInputs = formsRead?.elements ?? null;
  diag.mark("formInputCensus", formsRead
    ? { count: formsRead.elements?.length ?? null, total: formsRead.total, targetMatch: formsRead.targetMatch,
        candidates: formsRead.candidates, targetUrl: formsRead.targetUrl, expectedUrl: formsRead.expectedUrl,
        ...readAt.formInputs }
    : { error: "not counted", ...readAt.formInputs });
}

/**
 * Ask Chromium how much there WAS to find — the census, taken during `navigateByStructure` itself — then
 * mark it and cross-check it against the sweep.
 *
 * A sweep that under-reports reads exactly like a page with nothing on it, and until now nothing could
 * tell them apart: `structure.landmarks` misses a `<main>` wrapping the page on 2,063 of 2,064 corpus
 * captures, because quick navigation cannot reach a landmark containing the caret.
 *
 * The census is a completeness ORACLE and never evidence -- the announcements stay the evidence, and the
 * accessibility tree is barred from being a model feature. It runs on EVERY capture because it costs one
 * call on an already-open DevTools socket; asking NVDA's own Elements List for the same answer costs
 * ~11s, which is why that stays opt-in. It only ever adds a diagnostic, so no cached capture is
 * invalidated and no evidence field moves.
 *
 * **The three census calls THEMSELVES moved into `navigateByStructure`, 2026-09-06 — this function no
 * longer takes them.** They used to run here, after `navigateByStructure` had already returned, which put
 * them AFTER `probeRouteChange` — the one probe in that function that can leave the page under
 * measurement. On any real page whose route-change probe followed a real link (GOV.UK Design System's own
 * cookie-settings link, on both captures that found this), the census silently described wherever that
 * link led rather than the page under test: two pages differing by 11 headings and 136 links produced
 * byte-identical post-navigation censuses. See `known-gaps.md` §40 and `navigateByStructure`'s own comment
 * at the point they now run.
 */
/** @param {Record<string, any> & { diag: Diag, deadline: number }} options */
/** A11-1122: the page changed its live regions during the capture: how often, and how many texts its log dropped. */
async function markLiveText(diag: Diag): Promise<void> {
  const seen = await readLiveTextSnapshot(); // never throws: a mark about the page is no reason to fail a capture
  if (seen && seen.changes > 0) diag.mark("liveText", { changes: seen.changes, dropped: seen.dropped });
}

export async function navigateByStructureThenAudit(options: Record<string, Untyped> & { diag: Diag; deadline: number; checkReadDocument: () => Promise<void>; }) {
  // Called after `capture-setup.ts`'s own `bringUpCaptureEnvironment` in the real capture flow, which
  // already resolved `nvda` -- but this is this file's ONE entry point from `capture-core.ts`, so it
  // guards itself rather than trusting call order.
  await ensureGuidepup();
  // The audit ADDS to what the structural pass produced -- the cross-check marks below -- so the
  // accumulator is declared rather than inferred, for the same reason as the two inside
  // `navigateByStructure`: an inferred type makes adding evidence the error and dropping it the default.
  /** @type {{ structure: CapturedStructure, interaction: CapturedInteraction,
   *           observed: Record<string, Observation>, media?: Record<string, unknown>[] | null,
   *           formInputs?: Record<string, unknown>[] | null,
   *           census: Record<string, any>, dom: Record<string, any> | null,
   *           mediaCensus: Record<string, any> | null, formInputCensus: Record<string, any> | null,
   *           readAt: Record<"census"|"dom"|"media"|"formInputs",
   *                          { readAt: { startedAtMs: number, tookMs: number } }> }} */
  const result: {
      structure: CapturedStructure; interaction: CapturedInteraction;
      observed: Record<string, Observation>; media?: Record<string, unknown>[] | null;
      formInputs?: Record<string, unknown>[] | null;
      census: Record<string, Untyped>; dom: Record<string, Untyped> | null;
      mediaCensus: Record<string, Untyped> | null; formInputCensus: Record<string, Untyped> | null;
      readAt: Record<"census" | "dom" | "media" | "formInputs", { readAt: { startedAtMs: number; tookMs: number; }; }>;
  } = await navigateByStructure(options).finally(closePageGuard);
  await markLiveText(options.diag);
  const { census, dom, mediaCensus: mediaRead, formInputCensus: formsRead, readAt } = result;
  // BESIDE the tree census, never instead of it. The two answer different questions — what Chromium
  // EXPOSES versus what the markup CONTAINS — and it is their disagreement that is informative:
  // `dom.heading 40, census.heading 0` is a finding about the page, `0 and 0` is a finding about us.
  // Recorded as a diagnostic so it reaches the rules without ever reaching the model.
  // `readAt` BESIDE `atMs`, never instead of it -- #854. These three are read at the top of
  // `navigateByStructure` and marked here, after every sweep and probe has run, so `atMs` (stamped inside
  // `push`) reports the read ~310 s late: on 25 of 25 captures it landed within 60 ms of the file's LAST
  // mark, which is how "#699 isn't in any of them" was read off five captures it is in three of.
  // `atMs` keeps meaning what it has always meant -- a corrected `atMs` would make old and new records
  // look alike while meaning different things, and the consumer's gate is the PRESENCE of `readAt`.
  options.diag.mark("structureCensus", { ...census, ...readAt.census });
  // Marked even when NULL, because "the DOM was not counted" and "the DOM has none of these" must never
  // be the same silence — the rule `refreshBrowseBuffer` cost this project a whole corpus by breaking.
  options.diag.mark("domCensus", { ...(dom ?? { error: "not counted" }), ...readAt.dom });
  recordDomOnlyEvidence(result, { mediaRead, formsRead, readAt }, options.diag);
  // `"error" in census` rather than `!census.error`. Both are true at runtime, but only the first NARROWS
  // -- the success branch carries an index signature, so reading `.error` off it is legal and tells the
  // compiler nothing. This check is the one place that already handled the error branch correctly;
  // `waitForPageToSettle` did not, and read four absent counts as a settled page.
  if (census && !("error" in census)) {
    // A truncated announcement is not a count problem, so the count cross-check cannot see it: the sweep
    // finds the right NUMBER of controls and one of them is named "o". Only the page's real accessible
    // names can distinguish that from a control genuinely named "o".
    const truncated = truncatedAnnouncements(
      [...result.structure.formFields, ...result.structure.headings, ...result.structure.links],
      census.names,
    );
    // MARKED UNCONDITIONALLY, so "nothing was truncated" and "nothing checked it" stop being the same
    // silence. Writing the mark only when `truncated.length` made an absent mark ambiguous, and C6's
    // naming verdict read that absence as a clean bill of health — caught by `explain-capture.test.ts`,
    // which exists for exactly this shape. Same rule as `refreshBrowseBuffer` marking when it SKIPS.
    options.diag.mark("truncatedAnnouncements", { truncated, checked: true });
    options.diag.mark("structureCrossCheck", crossCheckStructure({
      sweep: {
        heading: result.structure.headings.length,
        landmark: result.structure.landmarks.length,
        link: result.structure.links.length,
        graphic: result.structure.graphics.length,
      },
      // The exact counts `crossCheckStructure` reads, named explicitly rather than spreading `census`
      // wholesale -- `census` also carries `graphicUnnamedDetail` (an array), `names` (strings) and now
      // `targetMatch` (a string), none of which fit `Record<string, number | undefined>`, and none of
      // which this comparison is about.
      //
      // #737: `graphicUnnamed` IS ONE OF THE NUMBERS THIS COMPARISON IS ABOUT, and its omission here was
      // the bug -- `census.distinct.graphic` counts each unnamed graphic individually (correct, #699), but
      // `crossCheckStructure` had no way to tell an unnamed element from a named one once it only received
      // the bare count, so it reported all 61 as "distinct NAMES" on calendly when only 23 of them have
      // one. `conformance.ts`'s `reachableCountOf` already subtracts this same field for the coverage
      // denominator; `authoritativeCount` below now does the identical subtraction for the cross-check's
      // own reported number, from the one place that has both counts.
      elementsList: { heading: census.heading, landmark: census.landmark, link: census.link,
        graphic: census.graphic, graphicUnnamed: census.graphicUnnamed, distinct: census.distinct },
    }));
  }
  return result;
}

/**
 * Walk the page by structure and return what NVDA announced, phase by phase.
 *
 * Reads as the order the phases must run in, and that order is load-bearing rather than incidental — each
 * phase below says which cursor state it leaves behind and therefore why it cannot move.
 */

/**
 * Assemble the interaction evidence, naming every field that survives.
 *
 * Extracted because the assembly is one job with one rule, and that rule is the reason it is written out
 * longhand rather than spread: this object is REBUILT from named fields, so anything set on `interaction`
 * and not listed here is silently dropped. `postSubmitFields` was empty on all 2,122 captures for a
 * related reason, and an omission here looks exactly like a page with nothing to report.
 *
 * @param {{ structure: CapturedStructure, interaction: {stateChanges: AnnouncedChange[],
 *           formChanges: AnnouncedChange[], navigatedOnSubmit?: unknown, postSubmitNames?: string[],
 *           formFill?: unknown, leftSite?: unknown},
 *           postSubmitFields: string[], focusOrder: string[], routeChange: unknown, dialogEscape: unknown,
 *           arrowNavigation: unknown, typedFeedback: unknown, focusContext: unknown,
 *           focusReveal: unknown, focusEvents: unknown }} ctx
 */
function interactionEvidence({
  structure, interaction, postSubmitFields, focusOrder, routeChange, dialogEscape, arrowNavigation,
  typedFeedback, focusContext, focusReveal, focusEvents,
}: {
        structure: CapturedStructure; interaction: {
            stateChanges: AnnouncedChange[];
            formChanges: AnnouncedChange[]; navigatedOnSubmit?: unknown; postSubmitNames?: string[];
            formFill?: unknown; leftSite?: unknown;
        };
        postSubmitFields: string[]; focusOrder: string[]; routeChange: unknown; dialogEscape: unknown;
        arrowNavigation: unknown; typedFeedback: unknown; focusContext: unknown;
        focusReveal: unknown; focusEvents: unknown;
    }) {
  return {
    controls: structure.formFields,
    stateChanges: interaction.stateChanges,
    formChanges: interaction.formChanges,
    postSubmitFields,
    focusOrder,
    // Absent unless asked for, exactly like the other opt-in evidence. Absent and "we navigated and nothing
    // was announced" must stay distinguishable: the second IS the 2.4.2 finding, and a field that is `null`
    // in both cases would make a page nobody probed look like a page that failed.
    ...(routeChange ? { routeChange } : {}),
    // Absent unless asked for, like every other opt-in field. Absent and "Escape was pressed and nothing
    // happened" must stay distinguishable: the second is the finding.
    ...(dialogEscape ? { dialogEscape } : {}),
    // Absent unless asked for. Absent and "we pressed an arrow and nothing moved" must stay
    // distinguishable: the second IS the 2.1.1 finding.
    ...(arrowNavigation ? { arrowNavigation } : {}),
    // Absent unless asked for. Absent and "we typed and the page said nothing" must stay distinguishable:
    // the second IS the 3.3.1 finding, and it is the whole reason this probe exists.
    ...(typedFeedback ? { typedFeedback } : {}),
    // Absent unless asked for. Absent and "we walked the tab order and the title never moved" must stay
    // distinguishable: the second is the CONFORMANT answer to 3.2.1, the first is no answer at all.
    ...(focusContext ? { focusContext } : {}),
    // 1.4.13. THIS LINE IS WHAT THE DOCSTRING ABOVE WARNS ABOUT, and it was missing for the probe's whole
    // life: the verdict was computed, written to its diagnostic mark, and dropped here, so
    // `interaction.focusReveal` was `undefined` on every capture and the signal reading it was BLIND on all
    // 18 cases. The mark said `revealed: true, dismissed: false` on the bad page and `dismissed: true` on
    // the good one -- the discrimination was real and never reached the channel. Same shape as
    // `postSubmitFields` empty on 2,122 captures, which is the example this function's own docstring gives.
    ...(focusReveal ? { focusReveal } : {}),
    // Absent unless asked for, like every other opt-in field. Absent and "we watched for F55 and never saw
    // it" must stay distinguishable — `focusEventVerdict` already keeps `checked: false` (no oracle) apart
    // from `scriptRemovedFocus: []` (oracle ran, saw nothing); dropping the field HERE would flatten that
    // distinction right back into the single silence this repeated lesson is about.
    ...(focusEvents ? { focusEvents } : {}),
    // Absent (rather than false) when the submit did not navigate, so "we did not check" and "it did not
    // navigate" stay distinguishable.
    // WHAT A CONFIGURED FORM ACTUALLY DID — filled, unbound, submitted (ADR 0024).
    //
    // Missing from this list on its first real run, and the symptom is the one this repo names most
    // often: the marks carried `filled: 1, submitted: true` while `interaction.formFill` came back NULL,
    // so the evidence existed in the debug channel and not in the channel a rule reads. `unbound` is the
    // half that matters most — a field the config named and the page did not offer may be a control with
    // no accessible name, which is the 4.1.2 finding the addressing scheme turns on, and dropping it here
    // would make a half-filled form indistinguishable from a filled one.
    ...(interaction.formFill ? { formFill: interaction.formFill } : {}),
    ...(interaction.navigatedOnSubmit ? { navigatedOnSubmit: interaction.navigatedOnSubmit } : {}),
    // Same rule, same reason: absent when no submit happened, so "no submit was probed" cannot be read as
    // "the page showed nothing after submitting". 3.3.1 depends on telling those apart.
    ...(interaction.postSubmitNames ? { postSubmitNames: interaction.postSubmitNames } : {}),
    // #1363: where the examination ENDED because an activation left the page's site. It must survive this
    // rebuild, or a capture would carry evidence up to the excursion with nothing saying that is where it stops.
    ...(interaction.leftSite ? { leftSite: interaction.leftSite } : {}),
  };
}

/**
 * A11-1046: `focusContext` and `focusReveal` move focus, so they run AFTER the scored walk and the probes that need its
 * focus. Each wants a page nothing has changed: 3.2.1 asks what the FIRST focus of a control does, and 1.4.13 needs a census
 * from before any focus. So each loads the page again, unless the page is still as its last load left it.
 */
async function runFocusReadings(ctx: Untyped, results: { focusContext: Untyped; focusReveal: Untyped }, mayLoadAndFocus: boolean) {
  const { interaction, deadline, diag, prepare, loadBeforeEveryProbe } = ctx;
  results.focusContext = ctx.probeFocusContext && mayLoadAndFocus
    ? await probeFocusContext({ interaction, deadline, diag, prepare, loadBeforeEveryProbe })
    : null;
  results.focusReveal = ctx.probeFocusReveal && mayLoadAndFocus
    ? await probeFocusReveal({ interaction, deadline, diag, prepare, loadBeforeEveryProbe })
    : null;
}

/**
 * The two position-dependent reading groups, and the press step after them, built as closures over one capture's accumulators.
 *
 * Extracted because they are one job -- deciding what each pass RUNS and in what order within itself --
 * and because `navigateByStructure` reads as a narrative of the phases, not of their contents. The
 * ordering inside each closure is load-bearing and commented where it bites.
 *
 * @param {any} ctx
 * @returns {{ runSweep: () => Promise<void>, runFocus: () => Promise<void>, runPress: () => Promise<void>, results: any,
 *             walk: { leftOpen?: string[] }, pressed: { leftOpen?: string[], notRun?: string } }}
 */
export function probePasses(ctx: Untyped): { runSweep: () => Promise<void>; runFocus: () => Promise<void>; runPress: () => Promise<void>; results: Untyped; walk: WalkRecord; pressed: Pressed; } {
  const { structure, interaction, observed, probeForms, probeTables, probeFocus,
    probeDialog, probeArrows, probeTyping, deadline, abandonsAtMs, diag, trips, site, sealed } = ctx;
  // A11-819: the probes of the focus pass that press a key or a control in the dialog do not run on a sealed capture.
  const mayPress = probeFocus && sealed === null;
  /** @type {{postSubmitFields: string[], focusOrder: string[], dialogEscape: any, focusReveal: any,
   *           arrowNavigation: any, typedFeedback: any, focusContext: any, focusEvents: any}} */
  const results: {
      postSubmitFields: string[]; focusOrder: string[]; dialogEscape: Untyped; focusReveal: Untyped;
      arrowNavigation: Untyped; typedFeedback: Untyped; focusContext: Untyped; focusEvents: Untyped;
  } = {
    postSubmitFields: [], focusOrder: [], dialogEscape: null, focusReveal: null, arrowNavigation: null, typedFeedback: null,
    focusContext: null, focusEvents: null,
  };
  // What the Tab walk was told about the page it walked (A11-589). Beside `results` and not in it: it describes the
  // walk and reaches `observed`, never `interaction`. Under `focus-first` nothing ran before the walk.
  const walk: WalkRecord = {};
  const { runPress, onStepPlan, pressed } = pressPass(ctx, results, walk);
  let swept = false;
  let typingRan = false;
  // A11-710, A11-724: the walk's time is held back ONCE, here, from one clock reading. The sweeps end at `sweepEnds`. A11-1046:
  // `focusContext` and `focusReveal` run after the walk, so `probesEnd` is only reported and they stop at the capture's deadline.
  const { sweepEnds, probesEnd } = preWalkDeadlines(deadline, { walkRuns: Boolean(probeFocus), walkFollowsSweeps: ctx.walkFollowsSweep !== false });
  const runSweep = async () => {
    swept = true;
    // A11-882: under `focus-first` the walk runs first. A sweep is key presses, and they would not reach the page.
    // A11-943: nor is an empty page swept as if it were the page.
    if (!pageTakesKeys(walk)) { walk.sweepsRefused = true; return; }
    // A11-913: under `focus-first` the typing probe ran already, and the sweeps must not read the digits it typed.
    // A11-1046: nor the focus the two probes after the walk left there.
    const digitsTyped = typingRan && results.typedFeedback?.typed !== false;
    if (digitsTyped || focusProbesRan(diag)) {
      walk.keysBlocked = await reloadBeforeSweeps({ diag, prepare: ctx.prepare ?? preparationFor(null), digitsTyped });
      if (walk.keysBlocked) { walk.sweepsRefused = true; return; }
    }
    const marksBefore = diag.entries.length;
    // A11-710: the Tab walk's time is held back from the sweeps; the mark says how much, so a sweep it cut is visible to the gate.
    diag.mark("sweepReserve", {
      reservedMs: deadline - sweepEnds, sweepEndsInMs: sweepEnds - Date.now(), probesEndInMs: probesEnd - Date.now(), captureEndsInMs: deadline - Date.now(),
    });
    // A11-661: the page's extent either side of the sweep, because NVDA's caret scrolls the page and one that loads more
    // as it is scrolled grows under the sweep. READINGS on one mark; the measure decides what growth means.
    await sweepWithPageExtent({
      read: pageExtent, now: () => diag.sinceStart(), ended: site.ended,
      mark: (event, detail) => diag.mark(event, detail),
      sweep: () => sweepEveryStructuralType({ structure, onStepPlan, activationsOn: Boolean(probeForms), probeTables, deadline: sweepEnds, reservedMs: deadline - sweepEnds, diag, trips, observed, ended: site.ended }),
    });
    // A11-782: which sweep changed the page. Counts only; `[]` is "checked, nothing changed".
    diag.mark("sweepGrowth", { sweeps: sweepGrowth(diag.entries.slice(marksBefore), site.ended() ? null : await censusWithin(SWEEP_GROWTH_READ_MS)) });
  };
  // THE DIALOG PROBE RIDES WITH THE FOCUS PROBE, and it took a capture to find out why.
  //
  // It sat after the sweep first, on the reasoning that `anchorToTop` presses Escape and would dismiss
  // what the probe exists to observe. True, and beside the point: a sweep is BROWSE MODE, which moves
  // NVDA's virtual caret and never DOM focus. `keyboard-trap-modal-cycle`'s guard fires on `focusin`, so
  // it never engaged, and the probe recorded Escape pressed on the document -- IDENTICALLY on the good
  // and bad variants. A probe that cannot express the fault is worthless, and this one could not.
  //
  // `probeFocusOrder` is the only probe here that moves real focus, so it is the only one that can put the
  // caret inside a dialog for Escape to leave. Riding with it also means the pair stays together under
  // `focus-first`, where the sweep has not run at all.
  const runFocus = async () => {
    if (site.ended()) { site.skipped.add("focus"); return; } // #1363: the focus pass would tab through the other site
    walk.leftOpen = swept && probeFocus ? leftOpenBeforeWalk(interaction.stateChanges) : undefined;
    const { focusOrder, focusEvents, emptyReason, beganInside, leftPage, notWalked, failed } = await probeFocusOrderWithEventLog({
      deadline, abandonsAtMs, diag, probeFocus, controlsOnPage: structure.formFields.length, leftOpen: walk.leftOpen,
      prepare: ctx.prepare ?? preparationFor(null),
    });
    results.focusOrder = focusOrder;
    walk.emptyReason = emptyReason;
    walk.failed = failed;
    walk.beganInside = beganInside;
    walk.notWalked = notWalked;
    results.focusEvents = focusEvents;
    // A11-882: BEFORE any probe below presses a key, and after the walk's own log is read, which a load would drop.
    const keysReachThePage = await keyboardAfterWalk({ leftPage, walk, diag, prepare: ctx.prepare, mayPress });
    // Gated on `probeFocus` as well as its own flag: Escape from wherever the browse caret happens to
    // rest measures the document, which is what the first version of this did.
    results.dialogEscape = probeDialog && keysReachThePage
      ? await probeDialogEscape({ interaction, deadline, diag })
      : null;
    // Same gate and same reason: an arrow pressed without DOM focus inside the widget navigates the
    // DOCUMENT, because browse mode owns the arrows. AFTER the dialog probe, which may have dismissed an
    // overlay -- arrows inside a widget the page has since closed measure nothing.
    results.arrowNavigation = probeArrows && keysReachThePage
      ? await probeArrowNavigation({ interaction, deadline, diag })
      : null;
    // LAST of the three that ride the focus probe, because it is the only one that CHANGES THE PAGE'S
    // CONTENT. Escape and an arrow leave the field as they found it; six digits do not, and a later probe
    // reading a form this one has filled in is measuring our own input.
    // LAST of the four that ride the focus probe, because it is the only one that CHANGES THE PAGE'S
    // CONTENT. Escape, an arrow and a Tab leave the field as they found it; six digits do not, and a later
    // probe reading a form this one has filled in is measuring our own input.
    typingRan = Boolean(probeTyping && keysReachThePage);
    results.typedFeedback = typingRan
      ? await probeTypedFeedback({ interaction, deadline, diag })
      : null;
    // Not `keysReachThePage`: a sealed capture presses no probe key, and these two still read it, holding their Escape.
    await runFocusReadings(ctx, results, Boolean(probeFocus) && !walk.keysBlocked && !walk.notWalked && !site.ended());
  };
  return { runSweep, runFocus, runPress, results, walk, pressed };
}

/** What the Tab walk tells `observed`. `beganInside`: its first Tab landed inside the open modal. */
type WalkRecord = {
  leftOpen?: string[] | undefined; emptyReason?: string | undefined; beganInside?: boolean | null | undefined;
  /** A11-882: why no key may be pressed after a walk that left the page. Absent when the walk stayed, or the page was put back. */
  keysBlocked?: string | undefined;
  /** A11-943: why the Tab walk was not run: the reloaded page stayed empty, so no key probe runs on it either. */
  notWalked?: string | undefined;
  /** A11-1122: a key of the Tab walk failed and it did not get round the page. */
  failed?: ProbeFailure | undefined;
  /** A11-882: the sweeps came after that walk and were not run. */
  sweepsRefused?: boolean | undefined;
};

/** What the press step tells `observed`: what was open when it re-read the fields, and why it offered none. */
type Pressed = { leftOpen?: string[]; notRun?: string; failed?: ProbeFailure };

/**
 * The press step (A11-808): LAST, after every reading, because a press changes the page. `formState` captures never run it.
 * `onStepPlan` is the sweep's plan, which caps the presses and which the press walk reads the same rows under.
 * A field sweep that was itself cut short did not read every field, so offering all it read does not mean none is left.
 *
 * @param {any} ctx `probePasses`' own, and `results`, which it fills with the post-submit re-read.
 */
function pressPass(ctx: Untyped, results: { postSubmitFields: string[]; dialogEscape: unknown; arrowNavigation: unknown; typedFeedback: unknown }, walk: WalkRecord) {
  const { structure, observed, interaction, activation, task, probeForms, deadline, diag, trips, site } = ctx;
  const pressed: Pressed = {};
  let stepPlan: SweepStepPlan | undefined;
  const onStepPlan = (plan: SweepStepPlan) => {
    stepPlan = plan;
    activation.capActivations(plan);
  };
  const runPress = async () => {
    const { notRun, postSubmitFields } = await runPressStep({
      fields: structure.formFields, gates: { probeForms, task }, captureDeadline: deadline,
      forceReload: mustReloadBeforePressing({ ...results, focusProbeLoaded: focusProbesRan(diag) }) || Boolean(walk.keysBlocked),
      offer: activation.onFormField, skipUnoffered: activation.skipUnoffered, leftSite: site.ended,
    }, {
      // A11-808's load, with its own mark. `force` says whether one is owed: a probe moved the page, or the keyboard left it.
      reload: (force) => loadBeforeProbe({
        event: "pressStartReload", owed: force, keysBlocked: Boolean(walk.keysBlocked),
        loadBeforeEveryProbe: ctx.loadBeforeEveryProbe, diag, prepare: ctx.prepare,
      }),
      walkFields: (stopsAt) => walkFieldsToPress({ offer: activation.onFormField, stopsAt, plan: stepPlan, diag, trips, ended: site.ended,
        fieldsLeft: () => activation.unoffered(structure.formFields) > 0 || Boolean(cutShortStop(observed.formFields)),
        failed: (failure) => { pressed.failed = failure; } }),
      reread: (rereadBy) => {
        // Read before the re-read, as `walk.leftOpen` is read before the walk: what the presses had left open by then.
        pressed.leftOpen = leftOpenBeforeWalk(interaction.stateChanges);
        return rescanFormFieldsAfterSubmit({ interaction, deadline: rereadBy, diag, trips });
      },
    });
    if (notRun) pressed.notRun = notRun;
    results.postSubmitFields = postSubmitFields;
    if (probeForms) diag.mark("formProbe", { activated: interaction.formChanges.length });
    if (site.ended()) site.skipped.add("postSubmit"); // #1363: the form to re-read is the other site's
  };
  return { runPress, onStepPlan, pressed };
}

/** Whether `focusContext` or `focusReveal` ran: their marks are written whether or not each loaded the page. */
function focusProbesRan(diag: Diag): boolean {
  return diag.entries.some((entry) => entry.event === "contextStartReload" || entry.event === "revealStartReload");
}

/** Why a probe's load is made without asking the page's watch (A11-1046); `null` where it is asked. */
function loadHeldBecause(diag: Diag, loadBeforeEveryProbe: boolean | undefined, keysBlocked: boolean): string | null {
  // A load is then what a press needs.
  if (keysBlocked) return "keys-blocked";
  if (loadBeforeEveryProbe) return "asked";
  // A capture that began in a dialog holds its Escape, so only a load is known to put NVDA back in browse mode.
  return focusRevealHeldForDialogAtStart(diag.entries) === null ? null : "dialog-at-start";
}

type ProbeLoad = { diag: Diag; prepare: (() => Promise<unknown>) | undefined; loadBeforeEveryProbe?: boolean | undefined };

/**
 * The load before a probe or before the presses, and its mark (A11-1046): `reloadUnlessAsLoaded` decides. The mark is written
 * either way, as the press step reads `contextStartReload` and `revealStartReload` as "a focus probe moved this page's focus".
 */
async function loadBeforeProbe({ diag, prepare, loadBeforeEveryProbe, event, owed = true, keysBlocked = false }: ProbeLoad & {
  event: string; owed?: boolean; keysBlocked?: boolean;
}) {
  const seams = dialogKeepingSeams(diag, prepare ?? preparationFor(null));
  const { reload, forced, said } = await reloadUnlessAsLoaded(tabbableAtLoadFrom(diag), seams, {
    ask: restorePageAsLoaded, heldBecause: loadHeldBecause(diag, loadBeforeEveryProbe, keysBlocked), owed,
  });
  diag.mark(event, { ...reload, forced, ...said });
  return reload;
}

/**
 * Load the page again, and put NVDA back where the sweeps start: browse mode, at the document's end. Answers why the
 * sweeps may not run, as `takeKeyboardBack` does.
 */
async function reloadBeforeSweeps({ diag, prepare, digitsTyped }: { diag: Diag; prepare: () => Promise<unknown>; digitsTyped: boolean }): Promise<string | undefined> {
  const reload = await reloadBeforeWalk(tabbableAtLoadFrom(diag), dialogKeepingSeams(diag, prepare), { force: true });
  diag.mark("sweepStartReload", reload);
  if (reload.error) return `the page could not be loaded again after the probes before the sweeps: ${reload.error}`;
  const marksBefore = diag.entries.length;
  if (await establishBrowseMode(diag)) return undefined;
  // It also answers false where it held its Escape for a dialog open at the start. NVDA may then be in focus mode only where
  // digits went into a field; after the focus probes alone, which restore browse mode themselves, the sweeps run (A11-1046).
  const caretPlaced = diag.entries.slice(marksBefore).some((entry) => entry.event === "establishBrowseMode");
  return caretPlaced && !digitsTyped ? undefined : NO_KEYBOARD;
}

/**
 * A11-1183, for finding causes only (`walk-return-loop.ts`): the Tab walk, and the keyboard's return where the walk left the page, through the
 * functions a capture uses. Answers the walk's own `stop` and the return's `by`, `null` where there was none.
 */
export async function walkAndReturn({ deadline, abandonsAtMs, diag, prepare, afterStep }: {
  deadline: number; abandonsAtMs?: number | undefined; diag: Diag; prepare: () => Promise<unknown>; afterStep?: AfterStep | undefined;
}): Promise<{ stop: string | null; by: string | null }> {
  await ensureGuidepup();
  const before = diag.entries.length;
  try {
    const { leftPage } = await probeFocusOrderWithEventLog({ deadline, abandonsAtMs, diag, probeFocus: true, controlsOnPage: 0, leftOpen: undefined, prepare });
    if (leftPage) await takeKeyboardBack({ diag, prepare, afterStep });
  } finally {
    closePageGuard();
  }
  const marks = diag.entries.slice(before) as { event?: string; stop?: string; by?: string | null }[];
  const last = (event: string) => marks.filter((mark) => mark.event === event).at(-1);
  return { stop: last("focusOrder")?.stop ?? null, by: last("keyboardReturn")?.by ?? null };
}

/** Whether the key probes may press. After a walk that left the page, takes the keyboard back first and records on `walk` when they may not. */
async function keyboardAfterWalk({ leftPage, walk, diag, prepare, mayPress }: {
        leftPage: boolean; walk: WalkRecord; diag: Diag; prepare: (() => Promise<unknown>) | undefined; mayPress: boolean;
    }) {
  if (leftPage) Object.assign(walk, await takeKeyboardBack({ diag, prepare: prepare ?? preparationFor(null) }));
  return mayPress && pageTakesKeys(walk);
}

/** Whether the walk left the page one that keys reach and that is worth reading: not after A11-882's loss or A11-943's empty page. */
const pageTakesKeys = (walk: WalkRecord) => !(walk.keysBlocked ?? walk.notWalked);

/**
 * A walk that left the page leaves the keyboard in the browser's own controls, where every later key goes (A11-882): the press
 * walk found 0 controls on a page with 12. Bring the window forward and load the page again, and where the page still does not
 * hold the keyboard, bring it forward once more.
 *
 * The window comes first because a load does not move the keyboard out of the toolbar. It looked as if it did while the NVDA+F5
 * guard of a reused window brought the page forward inside the load (`pressRefreshKey`); a capture's own window has no such key
 * (A11-1046). Brought forward first, the load is one nothing has focused.
 *
 * Marked `keyboardReturn`: `by` is `bringToFront` where bringing the window forward gave the keyboard back, `reload` where the
 * load did without it. `keysBlocked` says why no key may be pressed: the load failed and did not leave the page that was asked
 * for, or, with no such failure, the page does not say it holds the keyboard after all of it. The load's own error comes before
 * the keyboard (A11-1244): a crashed renderer holds none, and the crash is the reason.
 *
 * Every step is marked before it starts (`keyboardReturnStep`, A11-1183), so a browser that ends here names the call it ended in.
 */
async function takeKeyboardBack({ diag, prepare, afterStep }: { diag: Diag; prepare: () => Promise<unknown>; afterStep?: AfterStep | undefined }): Promise<Pick<WalkRecord, "keysBlocked">> {
  const step = keyboardReturnMarker(diag, afterStep);
  const holdsKeyboard = async (name: "keyboardAsked" | "keyboardAskedAgain" | "keyboardAskedLast") => {
    await step(name);
    return (await readFocusDescriptor().catch(() => null))?.hasFocus === true;
  };
  await step("windowToFront");
  await bringPageToFront();
  const broughtFirst = await holdsKeyboard("keyboardAsked");
  const seams = markedReloadSeams(dialogKeepingSeams(diag, prepare, step), step);
  const reload = await reloadBeforeWalk(tabbableAtLoadFrom(diag), seams, { force: true });
  const heldAtLoad = await holdsKeyboard("keyboardAskedAgain");
  let by: "reload" | "bringToFront" | null = null;
  if (heldAtLoad) by = broughtFirst ? "bringToFront" : "reload";
  else {
    await step("windowToFrontAgain");
    await bringPageToFront();
    if (await holdsKeyboard("keyboardAskedLast")) by = "bringToFront";
  }
  diag.mark("keyboardReturn", { by, reload });
  const isLoadTheReason = reload.reloaded || !by;
  if (isLoadTheReason && reload.error) return { keysBlocked: `the page could not be loaded again after the walk left it: ${reload.error}` };
  return by ? {} : { keysBlocked: NO_KEYBOARD };
}

/** A load removes the page's dialog watch and its log, and the sweeps and the Tab walk filled it: take the log first (A11-808). */
function dialogKeepingSeams(diag: Diag, prepare: () => Promise<unknown>, step?: MarkStep): WalkStartReloadSeams {
  return {
    ...walkStartReloadSeams(diag, prepare),
    navigate: async (url) => {
      await step?.("dialogLogTaken");
      const { entries, error, frames } = await collectDialogWatch();
      diag.mark("dialogWatchCarried", { entries, error: error ?? null, frames });
      await step?.("navigate");
      return navigateExisting(url);
    },
  };
}

/**
 * After the press step, load the page again when what it left would reach a later probe or the end-of-capture checks.
 * Answers why the page is not known to be as loaded, or `null`.
 */
async function loadAgainAfterPressing({ interaction, probeNavigation, formState, site, diag, prepare }: {
        interaction: { formChanges: unknown[]; unmeasuredPresses?: unknown[]; stateChanges: AnnouncedChange[] }; probeNavigation?: boolean | undefined;
        formState: unknown; site: { ended: () => boolean }; diag: Diag; prepare?: (() => Promise<unknown>) | undefined;
    }) {
  // A configured form has no press step, and a capture that left the site loads nothing more.
  if (formState || site.ended() || !mustLoadAfterPressing(interaction, probeNavigation)) return null;
  const seams = dialogKeepingSeams(diag, prepare ?? preparationFor(null));
  const reload = await reloadBeforeWalk(tabbableAtLoadFrom(diag), seams, { force: true });
  diag.mark("afterPressReload", reload);
  return reload.error ? `the page could not be loaded again after pressing: ${reload.error}` : null;
}

function whyNoRouteChange(reloadFailed: string | null, deadline: number): string | null {
  return reloadFailed ?? (Date.now() > deadline ? "the capture ran out of time before the route-change probe" : null);
}

/** A11-882: a key probe that was asked for and could not press must not read as asked and silent. */
function recordNotDone({ observed, walk, form, flags, entries = [], failures }: {
        observed: Record<string, Observation>; walk: WalkRecord; form: boolean;
        failures: Omit<Parameters<typeof recordProbeFailures>[0], "observed">;
        flags: Record<string, boolean | undefined>;
        entries: Parameters<typeof recordLandingsNotMade>[1] | undefined;
    }) {
  recordLandingsNotMade(observed, entries);
  // A11-943: recorded as not walked, never as a walk that found no tab stop.
  if (walk.notWalked) observed.focusOrder = notObserved(walk.notWalked);
  recordProbeFailures({ observed, ...failures });
  const why = walk.keysBlocked ?? walk.notWalked;
  if (!why) return;
  const asked = Object.keys(flags).filter((channel) => flags[channel]);
  for (const channel of [...asked, ...(form ? ["formChanges", "postSubmitFields"] : []), ...(walk.sweepsRefused ? SWEPT_CHANNELS : [])]) {
    observed[channel] = notObserved(why);
  }
}

/** The channels of the presses, where an error of ours can leave work undone (A11-1122). */
type PressChannel = "stateChanges" | "formChanges" | "postSubmitFields";

/** Keep the first error that stopped a press channel's work, for `observed`. */
function noteFailure(interaction: Record<string, Untyped>, channel: PressChannel, failure: ProbeFailure | undefined) {
  if (failure) (interaction.failures ??= {})[channel] ??= failure;
}

/**
 * Say in `observed` that our own error stopped the presses' work. `stateChanges` has an entry only then. A press walk
 * that failed leaves the form channels undone too, where `probeForms` asked for them.
 */
export function recordProbeFailures({ observed, interaction, pressFailed, walkFailed, walkedStops = 0, formsAsked, postSubmitFields }: {
  observed: Record<string, Observation>; interaction: Record<string, Untyped>; pressFailed: ProbeFailure | undefined;
  walkFailed?: ProbeFailure | undefined; walkedStops?: number;
  formsAsked: boolean; postSubmitFields: string[];
}) {
  if (pressFailed) {
    noteFailure(interaction, "stateChanges", pressFailed);
    if (formsAsked) for (const channel of ["formChanges", "postSubmitFields"] as const) noteFailure(interaction, channel, pressFailed);
  }
  // With no change recorded there was no submit to re-read after, and that is our error's doing too.
  if (!interaction.formChanges?.length) noteFailure(interaction, "postSubmitFields", interaction.failures?.formChanges);
  if (walkFailed) observed.focusOrder = failedObservation(observed.focusOrder, walkFailed, walkedStops > 0);
  const done: Record<PressChannel, number | undefined> = {
    stateChanges: interaction.stateChanges?.length, formChanges: interaction.formChanges?.length, postSubmitFields: postSubmitFields.length,
  };
  for (const [channel, failure] of Object.entries(interaction.failures ?? {}) as [PressChannel, ProbeFailure][]) {
    observed[channel] = failedObservation(observed[channel], failure, Boolean(done[channel]));
  }
}

/** `asked` alone would read as "the page changed no route" for a probe that never ran (A11-808). */
function recordRouteNotRun({ observed, probeNavigation, routeChange, site, why }: {
        observed: Record<string, Observation>; probeNavigation?: boolean | undefined; routeChange: unknown;
        site: { ended: () => boolean }; why: string | null;
    }) {
  if (probeNavigation && !routeChange && !site.ended() && why) observed.routeChange = notObserved(why);
}

function walkStartReloadSeams(diag: Diag, prepare: () => Promise<unknown>): WalkStartReloadSeams {
  return {
    tabbableCount, currentPageUrl, navigate: navigateExisting, settle: () => waitForPageToSettle(diag), prepare, calm: calmPage,
    installFocusListener: installFocusEventLog, installDialogWatch: installDocumentWatches, installPageWatch: installPageStateWatch, refreshBuffer: () => refreshBrowseBuffer(diag), sleep, now: Date.now,
  };
}

/** The stops that leave fields below them unread. `budget` and `cap` are not here: the sweep stopped at them too. */
const PRESS_WALK_CUT_SHORT = ["deadline", "error", "focusModeStuck", "browseModeNotEstablished", "placeLost", "silent"];

/** Of those, the ones `observed` must be told of here (A11-1219): the clock is `activationBudget`'s, and an error tells it already. */
const STOPS_OF_OURS = PRESS_WALK_CUT_SHORT.filter((why) => why !== "deadline" && why !== "error");

/** The stop of `walked`, in either direction, that left fields unread. */
function cutShortStop(walked: Observation | undefined): string | undefined {
  return [walked?.stop?.prev, walked?.stop?.next].find((why) => PRESS_WALK_CUT_SHORT.includes(String(why)));
}

/** A11-969: what the `pressWalk` mark adds of the rests taken during the walk; nothing for a capture that never rests. */
function restsMark(): (() => { rests: RestTally }) | undefined {
  if (!restsBeforePress()) return undefined;
  const rests = restsFromNow();
  return () => ({ rests: rests() });
}

/**
 * The form fields, walked once more from the document's end so that each can be pressed where the cursor stands on it.
 * Answers why the walk ended early, or `null`. A stop of ours is also told to `failed` (A11-1219), where `fieldsLeft` says a
 * field was never offered: a stop after the last one lost nothing, and a walk that left the site was ended by the page.
 */
export async function walkFieldsToPress({ offer, stopsAt, plan, diag, trips, ended, fieldsLeft, failed, walk = collectByType }: {
        offer: (phrase: string) => Promise<unknown>; stopsAt: number; plan: SweepStepPlan | undefined;
        diag: Diag; trips: Trips; ended: () => boolean; fieldsLeft: () => boolean; failed: (failure: ProbeFailure) => void; walk?: typeof collectByType;
    }) {
  const K = nvda.keyboardCommands;
  const observed: Record<string, Observation> = {}; // the walk's own: it is no channel of the capture
  try {
    await restoreTopDocumentFocus(); // the Tab walk and the probes after it can leave focus inside a frame or a dialog
    if (!(await establishBrowseMode(diag))) return NO_KEYBOARD;
    await walk({ prev: K.moveToPreviousFormField, next: K.moveToNextFormField }, {
      label: "press", walkAs: "formField", markAs: "pressWalk", markAlso: restsMark(), onItem: offer, deadline: stopsAt, diag, trips, ended, observed,
      ...(plan?.fromCensus ? { maxSteps: plan.caps.formField } : {}),
    });
    if (observed.press?.failed) {
      failed(observed.press.failed);
      return `the press walk failed: ${observed.press.failed.message}`;
    }
    const cut = cutShortStop(observed.press);
    tellOfStopOfOurs(observed.press, { ended, fieldsLeft, failed });
    return cut ? `the press walk ended early: ${cut}` : null;
  } catch (e) {
    diag.mark("pressWalkFailed", { error: errMsg(e) });
    failed({ step: "the press walk", message: errMsg(e) });
    return `the press walk failed: ${errMsg(e)}`;
  }
}

/** Tell `failed` of a stop of ours in `press`, unless `ended` or nothing is left: see `fieldsLeft`. */
function tellOfStopOfOurs(press: Observation | undefined, { ended, fieldsLeft, failed }: Pick<Parameters<typeof walkFieldsToPress>[0], "ended" | "fieldsLeft" | "failed">): void {
  const stopped = pressWalkStopped(press);
  if (stopped && !ended() && fieldsLeft()) failed(stopped);
}

/** The first direction of the press walk, as `press` records them, that a stop of ours ended, as `observed` says it. */
function pressWalkStopped(press: Observation | undefined): ProbeFailure | undefined {
  const [backward, forward] = [press?.stop?.prev, press?.stop?.next];
  const [direction, why] = STOPS_OF_OURS.includes(String(backward)) ? ["backward", backward] : ["forward", forward];
  return STOPS_OF_OURS.includes(String(why)) ? { step: `the press walk, ${direction}`, message: `ended early: ${why}` } : undefined;
}

/**
 * The three `pageTarget()`-dependent censuses, taken TOGETHER, before ANY probe in `navigateByStructure`
 * that can navigate the page away.
 *
 * **This used to run right before `probeRouteChange` alone — "the one probe below that can leave the page
 * under measurement" — and that reasoning was wrong, not just incomplete.** A real calendly capture
 * proved it: the opportunistic FORM probe (`onFormField` → `operateControl`, running INSIDE the sweep,
 * long before `probeRouteChange` gets a turn) activated calendly's own "Continue with Google" button,
 * which navigated the browser to `accounts.google.com`'s sign-in screen. The census — still called after
 * the whole sweep at the time — read THAT page: `heading:1, link:5`, Google's own text in `names`. NVDA's
 * sweep had already read the real page moments earlier (`structure.headings.length` was 44, identical to
 * a capture of the same URL where `probeForms` was off and nothing navigated), so the tool held CORRECT
 * evidence and a WRONG oracle to judge it by — `structureCrossCheck` computed the mismatch
 * (`sweepEntries: 44` against `oracleDistinctNames: 1`) and it went unread, this repository's own most
 * recorded shape: a diagnostic that observed something and could not report it. #685, #691.
 *
 * So the census now runs before `runProbeSequence` — before the sweep, before the focus probe, before
 * `probeRouteChange` — because "the one probe that can navigate" was never a fixed set; it is whichever
 * probes exist, and a future one is exactly as capable as the form probe already proved to be. This is
 * NOT an evidence change: `structuralCensus`/`domCensus`/`mediaCensus` read the accessibility tree and the
 * DOM over an already-open DevTools socket, never NVDA, and the page has already been waited for and
 * settled (`waitForPageToSettle`, `waitForDocument`, both well before `navigateByStructure` is ever
 * called) — so moving the read earlier changes WHEN a diagnostic snapshot is taken, not what a capture
 * hears. `CAPTURE_PROTOCOL_VERSION` is untouched.
 *
 * Originally moved here from the CALLER (`navigateByStructureThenAudit`), 2026-09-06, which used to take
 * these AFTER `navigateByStructure` had already returned — after `probeRouteChange` too. On any real page
 * whose route-change probe followed a real link rather than a same-page fragment, the census silently
 * described wherever that link led rather than the page under test: two GOV.UK Design System pages'
 * post-navigation censuses were byte-identical to each other despite differing by 11 headings and 136
 * links on the real page, both reading the site's own `/cookies` settings page reached by "View cookies,
 * visited, link" — the exact control `probeRouteChange` activates to test 2.4.2. `known-gaps.md` §40.
 * Extracted into its own function so the ordering guarantee is one call this file's own tests can name,
 * rather than a position inside a 90-line function nobody can pin.
 *
 * `probeRouteChange`'s own comment used to also claim "so navigating away costs nothing" — true of the
 * position-dependent probes it was reasoning about and false of these three. Do not add a future
 * navigating probe to `navigateByStructure` above this call without checking whether it can navigate.
 *
 * **`crossCheckAgainstElementsList` is a DIFFERENT case, and stays where it is.** It compares `structure`
 * counts (captured DURING the sweep) against NVDA's live Elements List, so it must run AFTER the sweep has
 * populated `structure` — it cannot move to the top the way the census did. It still must run before
 * `probeRouteChange`, which its own call site already guarantees; a sweep-time navigation reaching it too
 * is the narrower, `probeElementsList`-only risk `docs/probe-side-effects.md`'s audit already named and is
 * not what this fix closes.
 *
 * @param {Diag} diag the diagnostics recorder, for its clock only -- this function marks nothing
 * @returns {Promise<{ census: Record<string, any>, dom: Record<string, any> | null,
 *                      mediaCensus: Record<string, any> | null, formInputCensus: Record<string, any> | null,
 *                      readAt: Record<"census"|"dom"|"media"|"formInputs",
 *                                     { readAt: { startedAtMs: number, tookMs: number } }> }>}
 */
async function censusBeforeNavigating(diag: Diag): Promise<{
    census: Record<string, Untyped>; dom: Record<string, Untyped> | null;
    mediaCensus: Record<string, Untyped> | null; formInputCensus: Record<string, Untyped> | null;
    readAt: Record<"census" | "dom" | "media" | "formInputs", { readAt: { startedAtMs: number; tookMs: number; }; }>;
}> {
  // EACH READ CARRIES ITS OWN MOMENT, not one shared stamp: the three run in sequence over the same
  // socket, so `mediaCensus` describes a slightly later page than `census`, and one shared moment for all
  // three would be the same kind of approximation this row exists to remove.
  const censusAt = diag.sinceStart();
  const census = await structuralCensus();
  const domAt = diag.sinceStart();
  const dom = await domCensus();
  const mediaAt = diag.sinceStart();
  const media = await mediaCensus();
  // #170: 1.3.5's DOM census, at the same moment as 1.4.2's and for the same reason -- `autocomplete`, like
  // `autoplay`, is an attribute no screen reader can report, and a navigating probe must not have moved the
  // tab first.
  const formsAt = diag.sinceStart();
  const forms = await formInputCensus();
  // START and DURATION, because a read is an interval and only the pair says how wide it is. The
  // alternative -- recording the end and calling the read instantaneous -- is a claim in a comment, and
  // `markPageState`'s `tookMs` exists because this file already learned that a claim about cost has to be
  // a number on the mark.
  //
  // NESTED, NOT FLAT, and this is load-bearing rather than tidy. `censusElementCounts` and
  // `censusFromDiagnostics` build the element counts by taking EVERY numeric field on this mark except
  // `event` and `atMs` -- a denylist. A flat `readAtMs: 3200` would arrive as an element type named
  // `readAtMs` with 3,200 of them. `distinct` is nested for the same reason and has been since 2026-08-29.
  const readAt = {
    census: { readAt: { startedAtMs: censusAt, tookMs: domAt - censusAt } },
    dom: { readAt: { startedAtMs: domAt, tookMs: mediaAt - domAt } },
    media: { readAt: { startedAtMs: mediaAt, tookMs: formsAt - mediaAt } },
    formInputs: { readAt: { startedAtMs: formsAt, tookMs: diag.sinceStart() - formsAt } },
  };
  return { census, dom, mediaCensus: media, formInputCensus: forms, readAt };
}

/**
 * THE PER-FIELD ACTIVATION'S OWN BUDGET — #677 part 2.
 *
 * Since A11-808 the activations run in the press step, after every sweep and the Tab walk, so they starve no reading: the
 * budget is the step plan's count, and the capture's deadline behind it. The measurements below are why there is one.
 *
 * Before A11-808 `formField` was the third of eight sweeps and the only one carrying an `onItem`, and that `onItem`
 * activated a control and waited for speech. Measured over three real captures, taking 180 ms/trip (what
 * every OTHER sweep type costs) as the sweep's own price and attributing the excess:
 *
 *     calendly probeForms ON    18 fields   57.2 s    49.0 s to onItem   (86%)
 *     calendly probeForms OFF   46 fields  138.7 s   119.3 s to onItem   (86%)
 *     ikea                     100 fields  322.3 s   283.0 s to onItem   (88%)
 *
 * On IKEA that consumed the whole capture: `formField` stopped on `deadline` and the five sweeps after it
 * — `graphic`, `link`, `list`, `frame`, `postSubmit` — each returned `deadline` having examined nothing.
 * Two structural types out of eight, and `postSubmit` carries 3.3.1 and 4.1.3.
 *
 * **THE UNIT IS A FIVE-SECOND WAIT, NOT A MILLISECOND.** Dividing the attributed time by activations that
 * produced a record gives 4,451 / 4,588 / 8,845 ms each, against `PRESS_WAIT.waitMs` of 5,000: *"how long to
 * KEEP WAITING for an announcement that has not arrived yet"*. The cost is that wait, paid in full by
 * every control that announces nothing. So a budget buys a COUNT OF WAITS, and a reader who expects it to
 * buy proportional coverage will be surprised how few controls it covers.
 *
 * `probeForms` DOES NOT TURN THIS OFF and it is worth saying here, because the arithmetic above looks like
 * it exonerates the activation: with the flag off, `formField` still costs 1,285 ms/trip against 1,244 on.
 * The flag gates the SUBMIT probe only; `chooseProbe` still returns a disclosure probe, and 26 of them
 * fired in a `probeForms`-off capture. There is no no-activation arm in anything measured so far.
 *
 * IT WRITES ITS OWN MARK (`markInto`) rather than handing counts back for a caller to mark. Two reasons,
 * and the second is the real one: the counts are only final after the sweep, so a caller holding them has
 * to know when to ask; and `navigateByStructure` is at 90 physical lines, which `function-size.test.ts`
 * caps — a budget that costs its caller six lines to report is a budget that gets reported badly.
 *
 * MARKED ONLY WHEN A BUDGET WAS CONSULTED. A configured form activates exactly the control the author
 * named and keeps no budget, and a page with no form controls offered none: writing `fields: 0` for
 * either would claim a budget covered everything it was asked about. Absent and zero are different facts.
 *
 * @param {{ formState: unknown, probeForms: boolean | undefined, deadline: number,
 *           interaction: Record<string, any>, task: string | undefined, pageUrl?: string | null }} ctx
 * @returns {{ onFormField: (phrase: string) => Promise<unknown>, markInto: (diag: Diag) => void }}
 */
export function activationBudgetFor({ formState, probeForms, deadline, interaction, task, pageUrl = null }: {
        formState: unknown; probeForms: boolean | undefined; deadline: number;
        interaction: Record<string, Untyped>; task: string | undefined; pageUrl?: string | null;
    }): { onFormField: (phrase: string) => Promise<unknown>; capActivations: (plan: { activations: number }) => void; skipUnoffered: (phrases: readonly string[], why: string) => void; unoffered: (phrases: readonly string[]) => number; markInto: (diag: Diag) => void; } {
  // A11-763: under a step plan the budget is a COUNT, not a clock reading, so two passes of one page offer the same fields.
  let cap = (null as number | null);
  let stopsAt = (null as number | null);
  let startedAt = 0;
  let spentMs = 0;
  let allowed = 0;
  let skipped = 0;
  let notReached = 0;
  let notReachedWhy: string | undefined;
  const considered = new Set<string>();
  // ON THE FIRST FIELD, not when this function is built: `budgetMs` on the mark is the time the presses had.
  const start = () => {
    if (stopsAt !== null) return stopsAt;
    startedAt = Date.now();
    stopsAt = pressStopsAt(deadline);
    return stopsAt;
  };
  const unoffered = (phrases: readonly string[]) => phrases.filter((phrase) => !considered.has(dedupeKey(phrase))).length;
  return {
    unoffered,
    capActivations: (plan) => { cap = plan.activations; },
    // A11-808: the fields a press walk that was refused or cut short never reached. Said, never silent.
    skipUnoffered: (phrases, why) => {
      start();
      notReached += unoffered(phrases);
      notReachedWhy ??= why;
    },
    onFormField: (phrase: string) => {
      // A CONFIGURED form REPLACES the opportunistic probe rather than running beside it, so there is no
      // budget to keep: `runConfiguredForm` activates exactly the control the author named.
      if (formState) return Promise.resolve();
      // #1363: NOTHING MORE IS PRESSED once an activation left the page's site -- rehearsal 2 went on to press
      // Search, Subscribe and YouTube Home on youtube.com.
      if (interaction.leftSite) return Promise.resolve();
      considered.add(dedupeKey(phrase));
      // The plan's count, so two passes offer the same fields (A11-763), and the clock behind it: no press starts too late to end.
      const tooLate = Date.now() > start();
      if ((cap !== null && allowed >= cap) || tooLate) {
        skipped += 1;
        return Promise.resolve();
      }
      allowed += 1;
      const at = Date.now();
      // Timed in a `finally` so a probe that THROWS still charges the budget. A failing activation costs
      // the same wall clock as a working one, and not charging it would let a page of broken controls
      // spend the whole capture while the mark reported an untouched budget.
      const heard = changesCounted(interaction);
      return operateControl(phrase, { probeForms, deadline, interaction, task })
        .finally(() => { spentMs += Date.now() - at; })
        // #1363: ASKED AFTER EVERY ACTIVATION, whether the browser is still on the page's site.
        .then(() => recordIfLeftTheSite({ phrase, interaction, from: pageUrl, phase: "press", heard }));
    },
    markInto: (diag: Diag) => {
      if (stopsAt === null) return;
      diag.mark("activationBudget", { ...activationBudgetMark({
        budgetMs: Math.max(0, stopsAt - startedAt), spentMs, allowed, skipped, notReached, notReachedWhy }), ...(cap !== null ? { cap } : {}) });
    },
  };
}

/** The changes recorded, and the presses that happened and recorded none because they were not measured (A11-1049). */
function changesCounted(interaction: Record<string, Untyped>): number {
  return formPressCount(interaction as { formChanges: unknown[] }) + interaction.stateChanges.length;
}

/**
 * AFTER AN ACTIVATION, IS THE BROWSER STILL ON THE PAGE'S SITE? -- #1363.
 *
 * Asked only when the activation produced evidence (`heard` is the change count before it): an activation that
 * pressed nothing cannot have navigated, and the URL read is a CDP round trip. The answer is
 * `activationLeftTheSite`'s. When it is an excursion the record goes onto `interaction.leftSite`, and from then
 * on nothing more is pressed, the sweep stops and every later probe is skipped.
 *
 * @param {{ phrase: string, interaction: Record<string, any>, from: string | null,
 *           phase: "press" | "configuredForm" | "routeChange", heard?: number, kind?: string | null,
 *           announced?: string }} ctx — `announced` is for a press that records no change of its own
 */
export async function recordIfLeftTheSite({ phrase, interaction, from, phase, heard = -1, kind = null, announced = "" }: {
        phrase: string; interaction: Record<string, Untyped>; from: string | null;
        phase: "press" | "configuredForm" | "routeChange"; heard?: number; kind?: string | null; announced?: string;
    }) {
  if (interaction.leftSite) return;
  if (changesCounted(interaction) === heard) return;
  // An unmeasured press recorded no change, so what it heard is asked for here and nowhere else (A11-1049).
  const last = interaction.lastPressUnmeasured ? interaction.unmeasuredPresses.at(-1) : interaction.formChanges.at(-1);
  const own = last?.control === phrase ? last : null;
  const left = activationLeftTheSite({
    control: phrase, kind: own?.kind ?? kind, after: own?.after ?? announced, from, now: await currentPageUrl(), phase,
  });
  if (left) interaction.leftSite = left;
}

/**
 * `censusBeforeNavigating()` runs FIRST, before any probe below it — see that function's own header for
 * the calendly incident that put it here rather than just above `probeRouteChange`. The opportunistic
 * form probe (inside `runProbeSequence`, below) can navigate the page exactly like `probeRouteChange`
 * could, and it runs first, so "before the one probe that can navigate" has to mean before ALL of them.
 *
 * @param {{ deadline: number, diag: Diag, probeForms?: boolean, probeFocus?: boolean, probeTables?: boolean,
 *           probeNavigation?: boolean, probeElementsList?: boolean, probeOrder?: string,
 *           probeDialog?: boolean, probeArrows?: boolean, probeTyping?: boolean, probeFocusReveal?: boolean,
 *           probeFocusContext?: boolean,
 *           formState?: {state: string, submit: string, open?: string,
 *             fields: {field: string, within?: string, nth?: number}[]},
 *           task?: string }} ctx
 */
async function navigateByStructure({ deadline, abandonsAtMs, diag, checkReadDocument, probeForms, probeFocus, probeTables, probeNavigation,
  formState, probeDialog, probeArrows, probeTyping, probeFocusReveal, probeFocusContext: probeFocusContext_,
  probeElementsList, probeOrder, task, prepare, loadBeforeEveryProbe }: {
        prepare?: () => Promise<unknown>; loadBeforeEveryProbe?: boolean;
        deadline: number; abandonsAtMs?: number | undefined;  diag: Diag; checkReadDocument: () => Promise<void>;
        probeForms?: boolean; probeFocus?: boolean; probeTables?: boolean;
        probeNavigation?: boolean; probeElementsList?: boolean; probeOrder?: string;
        probeDialog?: boolean; probeArrows?: boolean; probeTyping?: boolean; probeFocusReveal?: boolean;
        probeFocusContext?: boolean;
        formState?: {
            state: string; submit: string; open?: string;
            fields: { field: string; within?: string; nth?: number; }[];
        };
        task?: string;
    }) {
  const reads = await censusBeforeNavigating(diag);
  // A11-819: the modal the entry put this capture inside, on a page it seals. Nothing in it is pressed.
  const sealed = sealedModalName(diag.entries);
  await installInputWatch(diag);
  // BOTH ACCUMULATORS ARE DECLARED, because both are filled in by probes that run later and elsewhere.
  // An inferred type here describes only the fields present at construction -- `never[]` for each array,
  // and no `navigatedOnSubmit`, `postSubmitNames` or `media` at all -- so every probe that adds evidence
  // reads as an error while the one that drops evidence reads as fine. That is backwards for a file whose
  // recorded defects are `postSubmitFields` empty on all 2,122 captures and a `media` field a rule reads.
  /** @type {{ stateChanges: AnnouncedChange[], formChanges: AnnouncedChange[], sweepLog: string[],
   *           navigatedOnSubmit?: unknown, postSubmitNames?: string[], postSubmitFields?: string[], leftSite?: { control: string } }} */
  const interaction: {
      stateChanges: AnnouncedChange[]; formChanges: AnnouncedChange[]; sweepLog: string[];
      navigatedOnSubmit?: unknown; postSubmitNames?: string[]; postSubmitFields?: string[]; leftSite?: { control: string; };
  } = { stateChanges: [], formChanges: [], sweepLog: [] };
  const site = await watchTheSite(interaction);
  const trips: Trips = { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 };
  const structure: CapturedStructure = {
    headings: [], landmarks: [], formFields: [], graphics: [], links: [], lists: [], tableCells: [],
    frames: [],
  };
  // WHAT THIS CAPTURE ASKED, beside what it heard -- capture-protocol 9. Declared here rather than
  // inferred, for the same reason `interaction` above is: an inferred type makes adding a channel the
  // error and dropping one the default, and a dropped channel is invisible because an absent observation
  // reads exactly like an unasked one.
  const observed: Record<string, Observation> = {};
  // A CONFIGURED form REPLACES the opportunistic probe rather than running beside it.
  //
  // `operateControl` activates whatever submit-like control the press step happens to walk past. With a
  // `formState` in hand that is actively wrong: it would press submit part-way through filling, so the
  // form would be submitted in a state the config does not describe and the evidence would be attributed
  // to a state that never existed. The configured pass fills every field first and then activates the
  // control the author NAMED.
  const activation = activationBudgetFor({ formState, probeForms, deadline, interaction, task, pageUrl: site.pageUrl });

  // THE TWO POSITION-DEPENDENT PROBES, SEQUENCED RATHER THAN HARD-CODED — see `probeSequence`.
  //
  // This is the pair whose order was declared LOAD-BEARING here, and `probeOrder` exists so a gate can
  // permute them and find out what that costs. `default` runs exactly what ran before, in the same order,
  // so no cached capture is affected.
  //
  // `controlsOnPage` is the sweep's own count, and it gates the confinement mark rather than the walk. Note
  // what permuting exposes: under `focus-first` the sweep has not run, so that count is 0 and the mark can
  // never say `confined`. That is temporal coupling between two probes that are supposed to be independent
  // observations, and making it visible is the point of the option.
  const { runSweep, runFocus, runPress, results, walk, pressed } = probePasses({
    structure, interaction, observed, activation, task, probeForms, probeTables, probeFocus,
    probeDialog, probeArrows, probeTyping, probeFocusReveal, probeFocusContext: probeFocusContext_, deadline, abandonsAtMs, diag, trips, site, sealed,
    walkFollowsSweep: probeSequence(probeOrder)[0] === "sweep", prepare, loadBeforeEveryProbe,
  });
  // The Elements List comparison is a reading, so it goes before the presses. It compares `structure` counts populated BY the
  // sweep against NVDA's live list, so it cannot move to the top with the census.
  const compare = async () => {
    // A11-819: the list is closed with Escape, so a sealed capture does not open it; `markReadInModal` says so.
    if (probeElementsList && !site.ended() && sealed === null && pageTakesKeys(walk) && !emptyPageLeftBy(diag)) await crossCheckAgainstElementsList({ structure, deadline, diag });
  };
  // A configured form presses only what its author named, so it has no press step.
  await runProbeSequence({ probeOrder, diag, runSweep, runFocus, observed, compare, ...(formState || sealed !== null ? {} : { runPress }) });
  activation.markInto(diag);
  // AFTER the sweep, because the sweep is what establishes where the fields are and reads them in browse
  // mode — and because filling changes the page, so a sweep afterwards would describe a document the
  // author's values had already altered.
  if (formState && !site.ended() && pageTakesKeys(walk)) await runConfiguredForm({ formState, probeForms, interaction, results, deadline, diag, trips, pageUrl: site.pageUrl });
  // READ AFTER THE PROBES RUN, and the order is the whole of it. Destructured before `runProbeSequence`
  // -- which is where the extraction first put it -- every field binds to its INITIAL value and the
  // capture reports empty interaction evidence on every page. That is `postSubmitFields: []` on all 2,122
  // captures, reproduced exactly: an empty field is not a malformed one, no count moves, and every gate
  // stays green. Caught by reading, because `capture-core` imports guidepup and no test can reach here.
  const { postSubmitFields, focusOrder, dialogEscape, arrowNavigation, typedFeedback,
    focusContext, focusReveal, focusEvents } = results;

  // A11-589, and HERE rather than after the route change: this is the last moment the browser is still on the
  // requested document, so the last at which its title can be trusted against the foreground window's. It also
  // keeps a link that opens a window of its own from refusing a capture whose other evidence is already read. A
  // window a probe BEFORE this point opened is refused like any other: NVDA has been reading it.
  await failIfPageTypedInto(diag);
  await refuseForeignWindow(diag);
  // A11-808: after the two checks on what the presses did, before what reads the page again.
  const loadFailed = await loadAgainAfterPressing({ interaction, probeNavigation, formState, site, diag, prepare });
  // A11-882: without the keyboard the route probe's keys would not reach the page either, for the same end as a failed load.
  const reloadFailed = loadFailed ?? walk.keysBlocked ?? emptyPageLeftBy(diag);
  // A11-750, moved here by A11-760: judge the document the probes READ, at the last moment it is still the requested one.
  // The route probe below leaves it on purpose; `routeChange` and `leftSite` record that.
  // Runs whether or not `probeNavigation` is set, and when an earlier activation already left the site.
  await checkReadDocument();
  const routeNotRun = whyNoRouteChange(reloadFailed, deadline);
  // LAST of the four [probes]: `probeRouteChange` is the only one that can leave the page under
  // measurement, activating a link to test 2.4.2. #1363: skipped once the site was left, and watched itself.
  const routeChange = probeNavigation && !site.ended() && !reloadFailed ? await probeRouteChange({ interaction, deadline, diag }) : null;
  await watchTheRouteChange({ routeChange, probeNavigation, interaction, site });
  recordWhatWasAsked({
    // EVERY probe flag, named. This call is the one that made `observed.focusContext` say `asked: false`
    // while the probe's own mark in the same capture said `focused: true` — the flag simply was not passed.
    // The list is hand-written, which is the "six hand-written hops" shape the manifest hop was fixed for;
    // it survives here because these are the DOCUMENTED interface and a reader should see them. The guard
    // is `record-what-was-asked.test.ts` — this comment used to name a test that checks something else.
    observed, probeForms, probeFocus, probeNavigation, probeDialog, probeArrows, probeTyping, probeFocusReveal,
    probeFocusContext: probeFocusContext_, interaction,
    // NOT a probe flag, and passed for exactly that reason — see `recordWhatWasAsked`.
    formState,
    leftOpen: walk.leftOpen, emptyReason: walk.emptyReason,
    postSubmitLeftOpen: pressed.leftOpen, pressNotRun: pressed.notRun,
  });
  recordRouteNotRun({ observed, probeNavigation, routeChange, site, why: routeNotRun });
  recordNotDone({ observed, walk,
    // The two channels about a form: a configured one is not filled, and unswept fields are none to press.
    form: Boolean(formState) || Boolean(probeForms && walk.sweepsRefused),
    flags: { dialogEscape: probeDialog, arrowNavigation: probeArrows, typedFeedback: probeTyping, focusContext: probeFocusContext_, focusReveal: probeFocusReveal }, entries: diag.entries, failures: { interaction, pressFailed: pressed.failed, walkFailed: walk.failed, walkedStops: results.focusOrder.length, formsAsked: Boolean(probeForms), postSubmitFields } });
  if (interaction.leftSite) markTheExcursion({ observed, leftSite: interaction.leftSite, diag, skipped: site.skipped });
  markReadInModal({ observed, sealed, walkBeganInside: walk.beganInside, diag,
    flags: { probeForms, formState, probeFocus, probeDialog, probeArrows, probeTyping, probeNavigation, probeElementsList } });

  return { structure, interaction: assembleAndMark({
    structure, interaction, postSubmitFields, focusOrder, routeChange, dialogEscape, arrowNavigation,
    typedFeedback, focusContext, focusReveal, focusEvents, diag,
  }), observed, ...reads };
}

/**
 * Say in `observed`, which consumers read, where a sealed capture read (A11-819): the transcript, the Tab walk that began
 * inside, and every step it was asked for and did not run. The sweeps say it themselves, as each one starts.
 */
function markReadInModal({ observed, sealed: modal, walkBeganInside, flags, diag }: {
  observed: Record<string, Observation>; sealed: string | null; walkBeganInside: boolean | null | undefined; diag: Diag;
  flags: { probeForms?: boolean | undefined; formState?: unknown; probeFocus?: boolean | undefined; probeDialog?: boolean | undefined;
    probeArrows?: boolean | undefined; probeTyping?: boolean | undefined; probeNavigation?: boolean | undefined; probeElementsList?: boolean | undefined };
}) {
  if (modal === null) return;
  observed.transcript = heldInModal({ asked: true }, { name: modal, inside: true });
  if (walkBeganInside === true) observed.focusOrder = { ...observed.focusOrder, insideModal: modal };
  const why = sealedModalReason(modal);
  const form = Boolean(flags.probeForms || flags.formState);
  const withFocus = (flag: boolean | undefined) => Boolean(flag && flags.probeFocus);
  // `stateChanges`: the press step opens disclosures with every probe off, so it is asked for unless a configured form replaces it.
  const asked: Record<string, boolean> = {
    stateChanges: !flags.formState, formChanges: form, postSubmitFields: form, dialogEscape: withFocus(flags.probeDialog), arrowNavigation: withFocus(flags.probeArrows),
    typedFeedback: withFocus(flags.probeTyping), routeChange: Boolean(flags.probeNavigation),
  };
  recordNotRunInModal(observed, asked, why);
  if (flags.probeElementsList) diag.mark("elementsList", { opened: false, skipped: why });
  diag.mark("sealedModalNotRun", { why, channels: Object.keys(asked).filter((channel) => asked[channel]) });
}

/**
 * Put focus back inside the sealing modal (A11-819): the Tab walk, `focus-first` or a frame restore may have moved it out.
 * `null` on a capture that is not sealed, or once no modal seals the page. A re-entry that failed, or a page that could not
 * be read, still holds the reading: it is not the page's, though nothing says it started inside.
 */
async function stayInSealedModal(where: string, diag: Diag): Promise<ModalHold | null> {
  const sealed = sealedModalName(diag.entries ?? []);
  if (sealed === null) return null;
  const entry = await enterAndMarkSealedModal(diag, "sealedModalReentry", { where });
  return entry.sealed === false ? null : { name: entry.name ?? sealed, inside: entry.entered };
}

/**
 * A11-819: move focus into a modal that seals the page, let NVDA finish saying so, and mark what came of it.
 * `sealedModal` is the capture's one entry, which the Escape hold reads; a later one is marked under another name.
 */
export async function enterAndMarkSealedModal(diag: Pick<Diag, "mark">, event: "sealedModal" | "sealedModalReentry", fields: Record<string, unknown> = {}) {
  const entry = await enterSealedModal();
  if (entry.moved) await waitForSpeechQuiet(`${event}Settle`);
  diag.mark(event, { ...fields, ...entry });
  return entry;
}

/**
 * WHAT A CAPTURE NEEDS TO NOTICE IT LEFT THE PAGE'S SITE (#1363): the page's own URL, read before any probe can
 * move it (`null` when the browser cannot say, which `leftTheOrigin` reads as unknown, never as left); whether
 * an activation has left it; and which later steps were skipped because one had.
 *
 * @param {{ leftSite?: unknown }} interaction
 * @returns {Promise<{ pageUrl: string | null, ended: () => boolean, skipped: Set<string> }>}
 */
async function watchTheSite(interaction: { leftSite?: unknown; }): Promise<{ pageUrl: string | null; ended: () => boolean; skipped: Set<string>; }> {
  return { pageUrl: await currentPageUrl(), ended: () => Boolean(interaction.leftSite), skipped: new Set() };
}

/**
 * `probeRouteChange` activates a link, so it is watched like every other activation (#1363) -- and when it was
 * skipped because an earlier activation had already left the site, that is recorded as well.
 *
 * @param {{ routeChange: unknown, probeNavigation?: boolean, interaction: Record<string, any>,
 *           site: { pageUrl: string | null, ended: () => boolean, skipped: Set<string> } }} ctx
 */
async function watchTheRouteChange({ routeChange, probeNavigation, interaction, site }: {
        routeChange: unknown; probeNavigation?: boolean; interaction: Record<string, Untyped>;
        site: { pageUrl: string | null; ended: () => boolean; skipped: Set<string>; };
    }) {
  if (probeNavigation && !routeChange && site.ended()) site.skipped.add("routeChange");
  if (!routeChange) return;
  const control = String((routeChange as { control?: unknown }).control ?? "");
  await recordIfLeftTheSite({ phrase: control, interaction, from: site.pageUrl, phase: "routeChange", kind: "route" });
}

/**
 * Put the excursion on the record (#1363): its own diagnostic mark, and every channel that never ran because of it
 * marked NOT OBSERVED with the reason, over whatever the probe flags alone wrote.
 *
 * @param {{ observed: Record<string, Observation>, leftSite: { control: string }, diag: Diag,
 *           skipped: Set<string> }} ctx
 */
function markTheExcursion({ observed, leftSite, diag, skipped }: {
        observed: Record<string, Observation>; leftSite: { control: string; }; diag: Diag;
        skipped: Set<string>;
    }) {
  diag.mark("leftSite", leftSite);
  markLeftSite(observed, leftSite, notRunAfterLeaving({ observed, skipped }));
}

/**
 * Build the interaction evidence and record what it came to — one phase, and the only one after the probes.
 *
 * Extracted when `navigateByStructure` went one line over its physical-line budget. That budget is a real
 * check rather than a formality: ESLint's `max-lines-per-function` runs with `skipComments: true`, so a
 * comment-dense function here can be twice its 70-line limit and still pass — and this file is deliberately
 * comment-dense, because almost every line records a screen-reader behaviour that cost something to learn.
 *
 * It is a phase and not a name restating its code: assembling the evidence and marking what was assembled
 * belong together, and `interactionEvidence` REBUILDS the object from named fields, so the mark is the only
 * record of what survived that rebuild. `postSubmitFields: []` on all 2,122 captures is what an unmarked
 * rebuild looks like.
 *
 * @param {{ structure: CapturedStructure, interaction: any, postSubmitFields: string[],
 *           focusOrder: string[], routeChange: unknown, dialogEscape: unknown, arrowNavigation: unknown,
 *           typedFeedback: unknown, focusContext: unknown, focusReveal: unknown, focusEvents: unknown,
 *           diag: Diag }} ctx
 */
function assembleAndMark({ structure, interaction, postSubmitFields, focusOrder, routeChange, dialogEscape,
  arrowNavigation, typedFeedback, focusContext, focusReveal, focusEvents, diag }: {
        structure: CapturedStructure; interaction: Untyped; postSubmitFields: string[];
        focusOrder: string[]; routeChange: unknown; dialogEscape: unknown; arrowNavigation: unknown;
        typedFeedback: unknown; focusContext: unknown; focusReveal: unknown; focusEvents: unknown;
        diag: Diag;
    }) {
  const result = interactionEvidence({
    structure, interaction, postSubmitFields, focusOrder, routeChange, dialogEscape, arrowNavigation,
    typedFeedback, focusContext, focusReveal, focusEvents,
  });
  diag.mark("interaction", {
    controls: result.controls.length,
    stateChanges: result.stateChanges.length,
    formChanges: result.formChanges.length,
    postSubmit: postSubmitFields.length,
    sweepLog: interaction.sweepLog,
  });
  return result;
}

/**
 * Submit the author's declared form, then re-read the fields — in that order, which is the whole of it.
 *
 * `rescanFormFieldsAfterSubmit` sits at the end of the press step (A11-808), and that is correct for the OPPORTUNISTIC
 * probe: by the step's end it has activated, so there is something to re-read. A configured
 * form is deliberately later — it fills every field first and only then presses the control the author
 * named, because pressing part-way through would attribute the evidence to a state that never existed. So
 * at the moment the opportunistic path re-reads, nothing of the configured form has been submitted.
 *
 * **Fixing the re-read's `probeForms` gate alone would not have been enough**, and that is worth stating
 * because it looks like it would: the remedy would then be correct, reachable, and applied at the wrong
 * MOMENT — a fourth shape of this repo's most expensive defect, after "wrong call site", "trigger never
 * set" and "one of several paths". `postSubmitFields` would still have been `[]` on every configured
 * capture, and `build-realism` masks 4.1.3 on exactly that.
 *
 * Guarded on the field being empty, so a capture that ran BOTH paths is never re-read twice.
 *
 * @param {{ formState: any, interaction: any, results: { postSubmitFields: string[] }, deadline: number,
 *           diag: Diag, trips: { count: number }, pageUrl?: string | null }} ctx
 */
export async function runConfiguredForm({ formState, probeForms, interaction, results, deadline, diag, trips, pageUrl = null }: {
        probeForms?: boolean | undefined; formState: Untyped; interaction: Untyped; results: { postSubmitFields: string[]; }; deadline: number;
        diag: Diag; trips: Trips; pageUrl?: string | null;
    }) {
  if (sealedModalName(diag.entries ?? []) !== null) return; // A11-819: it presses controls; `markReadInModal` says why
  if (probeForms) diag.mark("formProbe", { activated: interaction.formChanges.length });
  passTypedLatch.entries = null;
  passErrors.length = 0;
  passModeMemory.browseOn = null;
  const opening = formState.open
    ? await openBeforeFilling(formState.open, { interaction, deadline, diag })
    : undefined;
  const open = opening?.record;
  if (opening) {
    // #1363: the named control can leave the site too. No `heard`: opening adds no change to count.
    const { record, announced } = opening;
    await recordIfLeftTheSite({ phrase: record.control, interaction, from: pageUrl, phase: "configuredForm", announced });
    if (interaction.leftSite) return declineAfterOpening({ formState, interaction, diag, open: record });
  }
  const heard = changesCounted(interaction);
  await probeConfiguredForm({ formState, interaction, deadline, diag, open });
  noteConfiguredFailure(interaction, diag);
  // #1363: the configured submit can leave the site too, and then there is no form here to re-read.
  await recordIfLeftTheSite({ phrase: formState.submit, interaction, from: pageUrl, phase: "configuredForm", heard });
  if (interaction.leftSite) return;
  // Whether there was a press to read after is `rescanFormFieldsAfterSubmit`'s own question.
  if (results.postSubmitFields.length === 0) {
    // With `open:`, the guarded anchor (A11-852): a bare Escape here closes a panel that closes on Escape, and the fields
    // go with it. Without it the pass opened nothing, and the bare Escape still dismisses what the submit put in the way.
    const anchor = formState.open ? () => anchorForConfiguredPass("postSubmit", diag) : anchorToTop;
    results.postSubmitFields = await rescanFormFieldsAfterSubmit({ interaction, deadline, diag, trips, anchor });
  }
}

/**
 * Sweep every structural type by quick navigation, filling `structure` in place.
 *
 * ONE try/catch around all of them, deliberately: a failure part-way through keeps the types collected so far
 * and records the fault beside them. An empty field is legitimate evidence here — a page may genuinely have no
 * landmarks — so discarding the sweeps that DID work would lose real evidence to report a partial fault.
 */
/**
 * @param {{ structure: CapturedStructure,
 *           probeTables?: boolean, deadline: number, diag: Diag, trips: { count: number },
 *           observed: Record<string, Observation>, ended?: () => boolean }} ctx
 */
export async function sweepEveryStructuralType({ structure, onStepPlan = () => {}, activationsOn = false, probeTables, deadline, reservedMs = 0, diag, trips, observed, ended = () => false }: {
        structure: CapturedStructure;
        /** A11-763: told the plan before the first sweep, so the activation budget can take its count cap. */
        onStepPlan?: (plan: SweepStepPlan) => void; activationsOn?: boolean;
        probeTables?: boolean; deadline: number; reservedMs?: number; diag: Diag; trips: Trips;
        observed: Record<string, Observation>; ended?: () => boolean;
    }) {
  const K = nvda.keyboardCommands;
  // No anchor in this function, deliberately: `runProbeSequence` anchors the caret at the document's END before the first
  // probe (A11-693), so every sweep list starts from the same place. Before that, this relied on the read-through
  // leaving the caret at the bottom, which holds only when it ends `repeatBottom`; on a `wrap` the caret was
  // mid-page and differed between passes, rotating the list. Measured: anchorToTop costs ~3s -- two nvda.press calls at
  // roughly 1.3s each plus the settle -- making it the single largest item in a 13.4s capture,
  // where all six structural sweeps together cost 1.7s.
  //
  // It is redundant for COVERAGE by construction: collectByType sweeps BOTH directions precisely so it
  // reaches every element regardless of where the cursor starts, which is the job this anchor
  // was doing. (It is not redundant for ORDER, which is why the end anchor above exists.) With the caret at the
  // end, the backward sweep starts from there and walks up.
  //
  // If this regresses, the symptom is missing headings or landmarks on pages where the
  // read-through ended somewhere awkward -- capture-check asserts those counts on all 7 pages.
  //
  // A11-724: one budget for the seven sweeps, each taking its share of what is left when it starts (`sweep-budget.ts`).
  //
  // A11-763: each type's LENGTH is fixed in steps from the census taken now, before the first sweep, so two passes of one page read the same rows
  // whatever their pace; the clock is only a backstop (`useBackstopOnly`). Without a census the time shares above are what is left.
  const budget = sweepBudget(deadline);
  const census = await markPageState("sweep", diag);
  const plan = sweepStepPlan(census, MAX_SWEEP_STEPS, { activationsOn });
  if (plan.fromCensus) budget.useBackstopOnly();
  const overrun: string[] = [];
  const stepCtx = (label: SweepLabel) => (plan.fromCensus ? { maxSteps: plan.caps[label], overrun, ...censusOfType(label, census) } : {});
  const extraPlan = plan.fromCensus ? { caps: plan.caps, overrun, census } : undefined;
  if (plan.fromCensus) onStepPlan(plan);
  try {
    structure.headings = await collectByType(
      { prev: K.moveToPreviousHeading, next: K.moveToNextHeading }, { label: "heading", observedAs: "headings", onItem: null, deadline: budget.take("heading"), budgetEnd: deadline, reservedMs, diag, trips, observed, ...stepCtx("heading") });
    // INCOMPLETE BY CONSTRUCTION, and that is not fixable here. Quick navigation cannot reach a
    // landmark containing the caret -- NVDA searches by start position and needs a separate "up"
    // direction for enclosing items -- so a `<main>` wrapping the page is invisible to this sweep.
    // 2,063 of 2,064 corpus captures whose page has a `<main>` never name it. Anchoring makes it worse
    // (Ctrl+Home is still inside such a main; it turned ["form, Hire duration"] into []), and NVDA's
    // Elements List, which does list it, costs ~11s per capture. See docs/screenreader-coverage.md.
    //
    // An empty result therefore means "nothing reachable by quick-nav", NOT "the page exposes none".
    structure.landmarks = await collectByType(
      { prev: K.moveToPreviousLandmark, next: K.moveToNextLandmark }, { label: "landmark", observedAs: "landmarks", onItem: null, deadline: budget.take("landmark"), budgetEnd: deadline, reservedMs, diag, trips, observed, ...stepCtx("landmark") });
    // A11-724: LINKS next, before the form-field sweep. It ran fourth of seven behind a form-field and a graphic sweep that spent the budget, and ended
    // on the deadline with nothing found on every capture of v0.22.11. Its elements do not contain the headings' or the landmarks', so no anchor.
    Object.assign(structure, await sweepExtraTypes({ budget, reservedMs, diag, trips, label: "extra", observed, plan: extraPlan }, ["links"]));
    // Enumerate interactive controls with the form-field command ("F"), which
    // covers buttons, edits, checkboxes, combos and radios in one pass. (The NVDA
    // guide lists "F" and "B" as distinct co-equal commands; in our testing the
    // "B" button command under Guidepup missed some plain <button>s that "F"
    // reached, but that's a build-specific observation, not documented behaviour.)
    // It only reads (A11-808): the disclosure and (opt-in) form-submit probes walk these fields again in the press step.
    structure.formFields = await collectByType(
      { prev: K.moveToPreviousFormField, next: K.moveToNextFormField }, { label: "formField", observedAs: "formFields", ...stepCtx("formField"), onItem: null, deadline: budget.take("formField"), budgetEnd: deadline, reservedMs, diag, trips, observed, ended });
    diag.mark("structural", { headings: structure.headings.length, landmarks: structure.landmarks.length, formFields: structure.formFields.length, roundTrips: trips.count });
    // #1363: once an activation took the browser off the page's site, every sweep after this one would walk the
    // other site -- rehearsal 2's link sweep read youtube.com's. They are not run; `navigateByStructure` marks them.
    if (ended()) return;
    // Additive: graphics, links and lists by quick-nav, then a table walked cell by cell.
    // These fields are new, so no existing signal reads them and none can be broken by them.
    // `observed` threaded here too. Left out of this ONE call, `links`, `lists` and `graphics` were the
    // three channels with no observation at all -- and an absent observation reads exactly like an
    // unasked one, so the omission was invisible in the field built to make omissions visible. Found by
    // READING a real capture rather than by a green pipeline, which is this file's own rule.
    // A11-724: lists and frames, then graphics LAST: a page's graphics are the most numerous and the least informative, and they were what starved the rest.
    Object.assign(structure, await sweepExtraTypes({ budget, reservedMs, diag, trips, label: "extra", observed, plan: extraPlan }, ["lists", "frames", "graphics"]));
    // Table cells are OPT-IN, unlike the sweeps above, because they are not yet deterministic.
    //
    // Measured over 18 captures of one unchanged page across three workers: 4, 2, 4, 4, 1, 4, 4
    // cells and worse before the settle. The quick-nav sweeps in the same captures were rock
    // steady (graphics, links, lists, landmarks and formFields identical every time), so this is
    // specific to Ctrl+Alt+Arrow grid navigation and NVDA's speech log, not to the capture.
    // Priming into the grid, tolerating silence, and a 500 ms settle each helped and none of
    // them fixed it.
    //
    // A field that varies with timing is indistinguishable from a page that differs, which is
    // precisely the contamination this project exists to avoid -- so it stays off unless asked
    // for, and `docs/screenreader-coverage.md` says not to use it as dataset evidence yet.
    if (probeTables) {
      const modal = await stayInSealedModal("tableCells", diag);
      const table = await probeTableCells({ deadline, diag });
      structure.tableCells = table.cells;
      // `complete: false` AND IT IS TRUE, which is why this reverted after a moment's cleverness.
      //
      // The table probe walks a grid with Ctrl+Alt+Arrow and has no "no next heading" to exhaust, so my
      // first instinct was to omit the verdict rather than invent one. But the field does not mean "the
      // sweep exhausted", it means "an absence here can be read as the page having none" — and for this
      // channel it never can: measured over 18 captures of one unchanged page across three workers, the
      // cell count read 4, 2, 4, 4, 1, 4, 4. A probe whose output varies with timing cannot support an
      // absence claim on ANY capture, so `false` is the honest permanent answer rather than a placeholder.
      const walked = heldInModal({ asked: true, complete: false, stop: { prev: "n/a", next: "n/a" } }, modal);
      observed.tableCells = table.failed ? failedObservation(walked, table.failed, table.cells.length > 0) : walked;
    } else {
      // THE 100% CASE. `tableCells` is empty on 6,095 of 6,467 corpus captures and on NOT ONE of them can
      // the tool say the page has no table -- `probeTables` is opt-in, so the emptiness is about the
      // request and never about the page. Saying so is the whole point of this field.
      observed.tableCells = notObserved("probeTables is opt-in and this capture did not request it");
    }
  } catch (e) {
    diag.mark("structural", { error: errMsg(e) });
    // A11-1122: every sweep this kept from recording itself says so, or it would read as one never asked for.
    for (const channel of SWEPT_CHANNELS.filter((swept) => !(swept in observed) && (probeTables || swept !== "tableCells"))) {
      observed[channel] = failedObservation(undefined, { step: "the structural sweeps", message: errMsg(e) }, false);
    }
  } finally {
    // After the sweeps, so `overrun` is complete: the types that still reached the clock under the plan, which the gate report counts.
    diag.mark("sweepStepPlan", { fromCensus: plan.fromCensus, census, demand: plan.demand, caps: plan.caps, activations: plan.activations,
      totalSteps: plan.totalSteps, overrun, stepMs: SWEEP_STEP_P90_MS, activationMs: ACTIVATION_P90_MS, budgetMs: SWEEP_STEP_BUDGET_MS });
  }
}

/**
 * Re-read the form fields after a submit, so their now-persistent state reaches the evidence.
 *
 * Returns [] both when nothing was submitted and when a submit found nothing, which is correct: neither case
 * has post-submit state to judge, and `check-signals` is what decides which cases may legitimately be empty —
 * that decision needs the case definition, which this layer does not have.
 */
/**
 * @param {{ interaction: Record<string, any>, probeForms?: boolean, deadline: number,
 *           diag: Diag, trips: { count: number } }} ctx
 */
async function rescanFormFieldsAfterSubmit({ interaction, deadline, diag, trips, anchor = anchorToTop }: {
        interaction: Record<string, Untyped>; probeForms?: boolean; deadline: number;
        diag: Diag; trips: Trips; anchor?: () => Promise<void>;
    }) {
  const K = nvda.keyboardCommands;
  // After a form was submitted in place during the press step or the configured pass, re-scan the
  // form fields to capture their now-persistent state. An accessible form marks
  // the invalid field (aria-invalid + an associated error) so it announces
  // "invalid entry"/the error whenever the cursor lands on it; an inaccessible
  // one leaves the field unchanged. This is version-robust, unlike the transient
  // live-region text in formChanges.after (which some NVDA builds don't emit).
  let postSubmitFields: string[] = [];
  // GATED ON AN ACTIVATION HAVING HAPPENED, never on `probeForms`. This is the SECOND call site of the
  // defect fixed in `recordWhatWasAsked` the same day, and finding one and not the other is this repo's
  // most expensive recurring shape -- `anchorToTop`, `ensureSpeechChannel`, `waitForAnnouncement`.
  //
  // `capture-real-pages` sends `probeForms: false` with a `formState`: the configured pass fills the
  // page owner's declared values and presses the control they named, which submits the form. With the
  // old gate this re-read simply did not run, so `postSubmitFields` was `[]` on every configured capture
  // -- and `build-realism`'s `EVIDENCE_BY_CRITERION["4.1.3"]` is `postSubmitFields.length > 0`, so the
  // criterion stayed masked and `4.1.3: 0 of 37` would not have moved. The whole point of the configured
  // form is to move it.
  if (formPressCount(interaction as { formChanges: unknown[] }) > 0) {
    try {
      // Re-read the form fields' state after the submit. anchorToTop() handles
      // two NVDA facts that defeat a naive re-scan: an accessible form moves focus
      // to the invalid field (focus mode -> single-letter quick-nav is inert, so
      // Escape back to browse mode), and quick-nav skips the element the cursor
      // sits on (so Ctrl+Home anchors at the top and the sweep LANDS on each
      // field). An accessible form marks the invalid field (aria-invalid + an
      // associated error), announcing "invalid entry"/the error; an inaccessible
      // one does not. Version- and mode-robust, unlike the transient live-region
      // text in formChanges.after.
      // Not held for the start dialog (A11-820): the press step, after every reading. The configured pass passes its
      // own guarded `anchor`, which sends that Escape only when NVDA may be in focus mode (A11-852).
      await anchor();
      // `diag` and `trips` are NOT optional, even though nothing here reads them: collectByType
      // reads `ctx.trips.count` on its first line. Omitting them threw
      // "Cannot read properties of undefined (reading 'count')" on 604 captures of one corpus --
      // before a single sweep ran, so postSubmitFields came back [] on all 2,122. The throw was
      // caught and recorded in sweepLog, which nothing reads, so `validationErrorIsSilent` spent
      // that whole corpus on the fallback its own comment calls useless and 6 cases could not
      // discriminate. Guarded now by verify.corpus.test.ts, which fails on any sweepLog ERROR.
      const reread: Record<string, Observation> = {}; // the re-read's own: only its error goes to the channel
      postSubmitFields = await collectByType(
        { prev: K.moveToPreviousFormField, next: K.moveToNextFormField },
        { label: "postSubmit", onItem: null, deadline, diag, trips, restart: anchor, observed: reread });
      noteFailure(interaction, "postSubmitFields", reread.postSubmit?.failed);
    } catch (e) {
      // Also marked, not only logged. A probe that crashes must be visible in the evidence a
      // check can see -- sweepLog is a local record and was, on its own, indistinguishable from
      // a page that simply had nothing to announce.
      interaction.sweepLog.push(`postSubmit ERROR ${errMsg(e)}`);
      diag.mark("postSubmitFailed", { error: errMsg(e) });
      noteFailure(interaction, "postSubmitFields", { step: "the re-read after the submit", message: errMsg(e) });
    }
  }
  return postSubmitFields;
}

/**
 * Compare what the sweeps REACHED against what NVDA's Elements List says the page EXPOSES.
 *
 * Records a mark and changes no field. That is the point: the sweep's numbers stay as measured and the
 * comparison is evidence *about* them, because "quick navigation could not reach it" and "the page does not
 * have it" are different findings and correcting one with the other would erase the distinction.
 *
 * **BOTH HALVES OF THIS COMPARISON MUST DESCRIBE THE SAME PAGE, and until 2026-09-06 they did not have
 * to.** `structure` is captured during the sweep; the Elements List is read live, here. This call sat
 * AFTER `probeRouteChange` in `navigateByStructure`, so on a page whose first link navigated, the live
 * half described wherever that link led while the sweep half still described the page under test — the
 * exact defect `known-gaps.md` §40 found for the CENSUS and fixed by moving it, in the one call site that
 * fix did not reach. It now runs alongside `censusBeforeNavigating`, and that function's header carries
 * the rule for both.
 */
/** @param {{ structure: CapturedStructure, deadline: number, diag: Diag }} ctx */
export async function crossCheckAgainstElementsList({ structure, deadline, diag }: { structure: CapturedStructure; deadline: number; diag: Diag; }) {
  // THE CONSUMER SETS ITS OWN PRECONDITION (A11-747). NVDA+F7 opens the Elements List from browse mode. The
  // focus pass's walk can end on an editable and leave NVDA in focus mode, and with `probeDialog`,
  // `probeArrows` and `probeTyping` all off nothing between the walk and here gives the mode back. The walk
  // itself must not (see its return), so this is where it is established.
  await restoreBrowseMode("elementsList", diag, startDialogHold("elementsList", diag).shouldHold);
  const authoritative = await probeElementsListCounts({ deadline, diag });
  if (!authoritative) return;
  diag.mark("structureCrossCheck", crossCheckStructure({
    sweep: {
      heading: structure.headings.length,
      landmark: structure.landmarks.length,
      formField: structure.formFields.length,
    },
    elementsList: {
      heading: authoritative.heading,
      landmark: authoritative.landmark,
      // NVDA's "Form fields" list ALREADY includes buttons -- measured: a page with one input and
      // one button reports formField=2 and button=1, the same button in both. Adding them
      // double-counted it and reported a truncation that was not there.
      formField: authoritative.formField,
    },
  }));
}

/**
 * The baseline before an activation gets a much larger ceiling than the settle sites, because it is the
 * one call where giving up CORRUPTS evidence rather than merely costing time.
 *
 * Everywhere else an early return means a slightly noisy log. Here it means the PREVIOUS step's speech
 * becomes this activation's evidence — measured on `filter-status-silent-solar/bad`, whose entire finding
 * is that activating the filter announces nothing, and which recorded `after: "Energy results, document"`
 * on the one capture of five that followed a browser recycle.
 *
 * Raising a ceiling is free. `waitForSpeechQuiet` returns as soon as the log has been unchanged for
 * SPEECH_QUIET_WINDOW_MS, so a quiet guest still leaves in ~300 ms; only the path that was silently
 * failing pays anything, and it pays instead of lying.
 */
const BASELINE_QUIET_BUDGET_MS = 20_000;

/**
 * A11-1013: how long the buffer must be unchanged before a sweep's `Control+End`, and the most that is waited. 18129 shows
 * "Back to Top" after the footer as the page scrolls; our key came just after Chromium had counted it, landed before it, and
 * the first link up was read without "content info landmark". That NVDA's buffer was behind the page is likely, not proven.
 */
export const ANCHOR_QUIET = { quietMs: 100, ceilingMs: 500 };

/** The end anchor, once the buffer is quiet; guidepup cannot say when it is, and is not waited for. */
export async function anchorAtSettledEnd(session: Pick<ScreenReaderSession, "quietBuffer">, { trips, waits, pressEnd }: {
  trips: Trips, waits: BufferQuietWait[], pressEnd: () => Promise<void>,
}): Promise<void> {
  const { quietBuffer } = session;
  if (quietBuffer) waits.push(await spendTrip(trips, "quietMs", () => quietBuffer(ANCHOR_QUIET)));
  await spendTrip(trips, "performMs", pressEnd);
}

/** What `collectByType` reaches the page and NVDA through, as one seam so a test can run its real path (the sweep, the overrun, the mark) with scripted speech. */
export type CollectSeams = {
  pageState: typeof markPageState; sweepIo: typeof guardedSweepIo; installLiveTextLog: typeof installLiveTextLog; walk: typeof walkSweep;
  /** The screen reader and the key of the end anchor; the live ones when absent. */
  endAnchor?: { session: () => Pick<ScreenReaderSession, "quietBuffer">, pressEnd: () => Promise<void> };
};
const LIVE_END_ANCHOR: NonNullable<CollectSeams["endAnchor"]> = { session: () => nvda, pressEnd: () => pressCaretToEnd() };
const LIVE_COLLECT_SEAMS: CollectSeams = { pageState: markPageState, sweepIo: guardedSweepIo, installLiveTextLog, walk: walkSweep };

/** A11-763: a sweep under a step plan that still reached the clock is named, so the plan's mark can say the backstop was hit. */
export function noteOverrun({ overrun, label }: Pick<SweepContext, "overrun" | "label">, ...outcomes: ({ stop?: string } | undefined)[]) {
  if (overrun && outcomes.some((outcome) => outcome?.stop === "deadline")) overrun.push(label);
}

/** A11-763: the steps one direction may take, and why it ended when it took them all: a plan's cap below the ceiling is the page's step budget, and incomplete. */
function stepLimit(maxSteps: number | undefined) {
  const limit = Math.min(maxSteps ?? MAX_SWEEP_STEPS, MAX_SWEEP_STEPS);
  return { limit, endStop: limit < MAX_SWEEP_STEPS ? "budget" : "cap" };
}

/** A11-710: did a direction stop at a deadline that the Tab walk's reserve had moved earlier? */
function cutByReserve(reservedMs: number | undefined, deadline: number, budgetEnd: number | undefined, ...stops: (string | undefined)[]): boolean {
  return (reservedMs ?? 0) > 0 && stops.includes("deadline") && !cutByShare(deadline, budgetEnd, ...stops);
}

/** A11-724: did a direction stop at the type's OWN share of the sweep budget, with the budget's end still ahead? */
function cutByShare(deadline: number, budgetEnd: number | undefined, ...stops: (string | undefined)[]): boolean {
  return budgetEnd !== undefined && deadline < budgetEnd && stops.includes("deadline");
}

/** A11-810: what the walk from the top knows of the page's first element of the type, on the `sweep` mark. */
type Head = { head: "read" | "notFirst" | "unknown" | "line", headStop?: string, headError?: { step: number, message: string } };

/** One quick-navigation step, and whether it heard an element. A one-step walk ends `budget` whether it heard one or only NVDA echoing the key. */
async function oneStep(cmd: object, ctx: SweepContext, io: SweepIo): Promise<{ heard: boolean, stop: string, error?: string }> {
  let heard = false;
  const onHeard = (phrase: string, rows: number) => { heard = true; return ctx.onHeard?.(phrase, rows) ?? false; };
  const onUnheard = () => { heard = false; ctx.onUnheard?.(); }; // A11-1080: a row taken back was not heard
  const { stop, error } = (await sweepInDirection(cmd, { ...ctx, maxSteps: 1, onHeard, onUnheard }, io)) as { stop: string, error?: string };
  return { heard, stop: !heard && stop === "budget" ? "echo" : stop, ...(error ? { error } : {}) };
}

/**
 * A11-810: with the caret at the top, one step forward and one back. The step off records nothing; the step back hears the
 * page's first element only when that is of this type, and records it. `notFirst` only on NVDA's own "no previous".
 */
async function readFirstElement(commands: { prev: object, next: object }, ctx: SweepContext, io: SweepIo, { tally, anchorTop }: { tally: PlaceTally, anchorTop: () => Promise<void> }): Promise<Head> {
  // A11-918: after a cancelled key each step starts from where it did: the top, and for the step back, one step forward of it.
  const toTop: PlaceRule = { tally, position: async () => { await anchorTop(); return "ready"; } };
  const toOff: PlaceRule = { tally, position: async () => {
    await anchorTop();
    return await stepUnrecorded(commands.next, io) === null ? "ready" : "stop";
  } };
  const off = await oneStep(commands.next, { ...ctx, out: [], seenKeys: new Set(), onItem: null, onHeard: undefined, place: toTop }, io);
  if (!off.heard) return unknownHead(off);
  const back = await oneStep(commands.prev, { ...ctx, place: toOff }, io);
  if (back.heard) return { head: "read" };
  return back.stop === "exhausted" ? { head: "notFirst" } : unknownHead(back);
}

/** The two steps could not say, and why when one of them failed (A11-1122). */
const unknownHead = ({ stop, error }: { stop: string, error?: string }): Head =>
  ({ head: "unknown", headStop: stop, ...(error ? { headError: { step: 0, message: error } } : {}) });

const placeField = (place: PlaceTally, keys: KeysCancelled | null) =>
  ((keys?.count ?? 0) > 0 || place.regained + place.steps > 0 || place.lost ? { place } : {});
/** A11-1013: one wait for a quiet buffer before each `Control+End` of this walk; absent for guidepup, and where none was pressed. */
const anchorQuietField = (waits: BufferQuietWait[]) => (waits.length ? { anchorQuiet: waits } : {});
const sweptAgainTotals = ({ sweptAgain }: PlaceTally, { startedAt, trips }: { startedAt: number, trips: number }) =>
  (sweptAgain ? { totalMs: Date.now() - startedAt, totalTrips: trips } : {});

/** What the two tries of one sweep share: the guarded io (one presser, one tally) and the seams. */
type SweepShared = {
  commands: { prev: object; next: object }, sweepIo: SweepIo, sweepHold: ReturnType<typeof startDialogHold>,
  seams: CollectSeams, place: PlaceTally,
};
type KindWalk = Awaited<ReturnType<typeof walkKind>>;

const placeWasLost = ({ walked }: KindWalk) => [walked.prevOutcome?.stop, walked.nextOutcome?.stop].includes("placeLost");
const isComplete = ({ walked }: KindWalk) => sweepObservation(walked.prevOutcome, walked.nextOutcome).complete;

/**
 * A11-918: a walk that lost its place and could not have it again is walked once more from its start, with an empty list.
 * A second try that is not complete either keeps the longer list, with that try's own stops. A control is offered to
 * `onItem` once.
 */
async function walkKindTwiceIfLost(shared: SweepShared, ctx: Omit<SweepContext, "out" | "seenKeys">): Promise<KindWalk> {
  const offered: string[] = [];
  const onItem = ctx.onItem;
  const offer = onItem && ((phrase: string) => { offered.push(phrase); return onItem(phrase); });
  const first = await walkKind(shared, { ...ctx, onItem: offer });
  if (!placeWasLost(first) || sweepMustStop(ctx)) {
    noteOverrun(ctx, first.walked.prevOutcome, first.walked.nextOutcome);
    shared.place.lost = placeWasLost(first);
    return first;
  }
  shared.place.sweptAgain = true;
  const offerNew = onItem && ((phrase: string) => (offered.some((other) => sameElement(other, phrase)) ? undefined : onItem(phrase)));
  const second = await walkKind(shared, { ...ctx, onItem: offerNew }, { secondTry: true });
  // Either try's deadline is the plan's backstop being hit, kept or not.
  noteOverrun(ctx, first.walked.prevOutcome, first.walked.nextOutcome, second.walked.prevOutcome, second.walked.nextOutcome);
  const kept = isComplete(second) || second.out.length >= first.out.length ? second : first;
  shared.place.lost = placeWasLost(kept);
  return kept;
}

/** The rule of each walk of one try for finding its place again. `anchors` are read late: they are the walk's own. */
function placeRules({ commands, sweepIo, tally, ctx, type, anchors }: {
  commands: SweepShared["commands"], sweepIo: SweepIo, tally: PlaceTally, type: string,
  ctx: Pick<SweepContext, "onItem" | "restart">, anchors: () => { anchorEnd: () => Promise<void>, anchorTop: () => Promise<void> },
}) {
  const anchoredAtEnd = isLeafSweepType(type) && !ctx.onItem;
  const ready = async (position: () => Promise<void>): Promise<PlaceVerdict> => { await position(); return "ready"; };
  const rule = (position: () => Promise<PlaceVerdict>, regain?: PlaceRule["regain"]): PlaceRule => ({ tally, position, regain });
  const fromEnd = () => ready(anchors().anchorEnd);
  const tail = () => rule(async () => {
    await anchors().anchorEnd();
    return await stepUnrecorded(commands.prev, sweepIo) === null ? "ready" : "stop";
  });
  return {
    tailStep: () => rule(fromEnd),
    // A backward walk that a whole forward walk follows needs no place: that walk reads down through any gap.
    backward: () => (anchoredAtEnd ? rule(fromEnd, { opposite: commands.next, atEdge: true, before: [] }) : undefined),
    forward(walk: string, { prevStop, heardBackward, head }: { prevStop: string | undefined, heardBackward: string[], head: string[] }): PlaceRule {
      if (walk === "tail") return tail();
      if (walk === "fromTop") return rule(() => ready(anchors().anchorTop), { opposite: commands.prev, atEdge: true, before: head });
      // From where the backward walk ended: its last item is the first from the top only when it ran out there.
      const atEdge = prevStop === "exhausted";
      const position = () => ready(anchoredAtEnd ? anchors().anchorEnd : ctx.restart ?? anchors().anchorTop);
      return rule(position, { opposite: commands.prev, atEdge, before: atEdge ? heardBackward.slice(-1) : [] });
    },
  };
}

/**
 * One try at one kind: both directions, as `walkSweep` decides them, each with its rule for finding its place again.
 * A `secondTry` first puts the cursor where the first try started (`ctx.restart`, else `Control+End`).
 */
async function walkKind({ commands, sweepIo, sweepHold, seams, place }: SweepShared, ctx: Omit<SweepContext, "out" | "seenKeys">, { secondTry = false } = {}) {
  const out: string[] = [];
  const seenKeys: Set<string> = new Set();
  const sweepCtx = { ...ctx, out, seenKeys };
  const startedAt = Date.now();
  const before = ctx.trips.count;
  let prevCount = 0, afterPrev = startedAt, tripsPrev = 0;
  // WHERE THE BACKWARD WALK ENDED. Both directions push into one `out`, so the array is
  // reverse(everything before the caret) followed by (everything after it, in document order) -- and
  // without this index the two halves are indistinguishable and the array is NOT reading order.
  //
  // 2.4.3 compared tab order against it as though it were. Measured on check-for-flooding 2026-08-24,
  // `structure.formFields` is exactly REVERSE document order, and the rule reported a focus-order failure
  // on 25 of 35 conformant real pages. The capture already knew this and threw it away.
  //
  // Additive: `out` itself is unchanged, so every cached capture stays valid and no protocol bump is
  // needed. A capture without this mark cannot support an order claim, and `addBrokenFocusOrder` makes
  // none -- absence must not be read as "the array happens to be in order".
  // The ledger's ms buckets are snapshotted at each edge inside walkBothDirections, so each split is its own delta.
  // A11-804: every announcement the backward walk heard, repeats included (the rows have lost them), for the forward walk to find its way back to.
  let heardBackward: string[] = [];
  let watch: ReturnType<typeof watchMeeting> | undefined;
  let first: Head | undefined;
  let headPhrase: string | undefined;
  let prevStop: string | undefined;
  // A place lost by a key outside a recorded walk (the tail step, the first element): the forward walk ends on it.
  let lostUnrecorded = false;
  const swallowed: string[] = [];
  const anchorWaits: BufferQuietWait[] = [];
  const { session, pressEnd } = seams.endAnchor ?? LIVE_END_ANCHOR;
  const type = ctx.walkAs ?? ctx.label;
  const rules = placeRules({ commands, sweepIo, tally: place, ctx, type, anchors: () => walks });
  type Direction = Awaited<ReturnType<typeof sweepInDirection>>;
  const walks: SweepWalks<Direction, Direction> = {
    type,
    prev: async () => {
      heardBackward = []; // a silence recovery walks backward again
      // A11-918: a second try starts where the first did. A leaf sweep's walk anchors itself.
      if (secondTry && !isLeafSweepType(type)) await (ctx.restart ?? walks.anchorEnd)();
      const outcome = await sweepInDirection(commands.prev, {
        ...sweepCtx, onHeard: (phrase) => { heardBackward.push(phrase); return false; },
        onUnheard: () => { heardBackward.pop(); },
        place: rules.backward(),
      }, sweepIo);
      prevStop = outcome.stop;
      return outcome;
    },
    next: async (forwardWalk) => {
      const head = first?.head === "read" && headPhrase !== undefined ? [headPhrase] : [];
      const outcome = await sweepInDirection(commands.next, {
        ...sweepCtx, place: rules.forward(forwardWalk, { prevStop, heardBackward, head }),
        ...(forwardWalk === "fromTop" ? { onHeard: watch?.hear, onUnheard: watch?.unhear, stepsTaken: first?.head === "read" ? 1 : 0 } : {}),
      }, sweepIo);
      return lostUnrecorded ? { ...outcome, stop: "placeLost" as const } : outcome;
    },
    readHead: async () => {
      // Before the step back: the meeting reads a forward step's index as its position on the page.
      watch = watchMeeting({ backward: heardBackward, census: ctx.census ?? null, rowsAtStart: out.length });
      const hear = watch.hear;
      first = await readFirstElement(commands, { ...sweepCtx, onUnheard: watch.unhear, onHeard: (phrase, rows) => { headPhrase = phrase; return hear(phrase, rows); } },
        sweepIo, { tally: place, anchorTop: walks.anchorTop });
      lostUnrecorded ||= first.headStop === "placeLost";
      // After the deadline the walk takes no step, so there is nothing to go back to the top for.
      return first.head === "read" || first.headStop === "deadline";
    },
    found: () => out.length,
    // Counted in the ledger's `performMs`, the wait before the end anchor in `quietMs`, so each direction's split still adds up.
    anchorEnd: () => anchorAtSettledEnd(session(), { trips: ctx.trips, waits: anchorWaits, pressEnd }),
    anchorTop: () => spendTrip(ctx.trips, "performMs", () => anchorToTop(sweepHold.shouldHold)),
    escape: () => spendTrip(ctx.trips, "performMs", async () => { await sweepHold.pressUnlessHeld(pressEscape); }),
    tailStep: () => spendTrip(ctx.trips, "performMs", async () => {
      const stop = await stepUnrecorded(commands.prev, sweepIo, rules.tailStep(), swallowed);
      lostUnrecorded ||= stop === "placeLost";
    }),
    activates: Boolean(ctx.onItem), mayHold: ctx.mayHold,
    onPrevDone: () => {
      prevCount = out.length;
      afterPrev = Date.now();
      tripsPrev = ctx.trips.count - before;
    },
  };
  // The ledger's ms buckets are snapshotted at each edge inside walkBothDirections, so each split is its own delta.
  const walked = await seams.walk(ctx.trips, walks);
  // A11-804: a forward walk from the top that met the backward one drops the rows it re-read; one that did not keeps them and marks the possible repeats.
  const meeting: MeetingResult | undefined = watch?.settle(out);
  const only = await readOnlyLine({ type, walked, headStop: first?.headStop, rows: out.length, census: ctx.census ?? null }, {
    mustStop: () => sweepMustStop(ctx),
    anchorTop: walks.anchorTop,
    spoken: () => sweepIo.spokenPhraseLog(ctx.label),
    pressReadLine: (failures) => stepUnrecorded(nvda.keyboardCommands.readLine, sweepIo, undefined, failures),
  });
  if (only?.row) {
    out.push(only.row);
    first = { head: "line" };
  }
  if (only?.unread) walked.nextOutcome = { ...walked.nextOutcome, ...only.unread } as Direction;
  return { out, walked, meeting, first, anchorWaits, swallowed, startedAt, afterPrev, endedAt: Date.now(), prevCount, tripsPrev, trips: ctx.trips.count - before };
}

// Collect every element of one type, sweeping both directions (Guidepup has no
// "move to top") so every element is reached regardless of cursor position. An
// empty list means the page exposes none of that type, even if it looks like it
// does. `onItem` fires when the cursor lands on a new element.
/**
 * @param {{ prev: object, next: object }} commands
 * @param {Omit<SweepContext, "out" | "seenKeys">} ctx
 */
export async function collectByType(commands: { prev: object; next: object; }, ctx: Omit<SweepContext, "out" | "seenKeys">, seams: CollectSeams = LIVE_COLLECT_SEAMS) {
  // WHICH DOCUMENT IS THIS SWEEP ABOUT TO WALK? — #758.
  //
  // Two fingerprints per capture (one before each probe) bracket EIGHT sweeps, so a capture that
  // navigates mid-run can be seen to have moved and not to have moved anywhere in particular. Measured on
  // calendly: `pageState(sweep)` said `calendly.com/` and `pageState(focus)` said
  // `accounts.google.com/v3/signin/identifier`, with six sweeps in between and nothing saying which of
  // them walked which page.
  //
  // HERE, not at the call sites, and that is the whole reason it is one line: `sweepEveryStructuralType`,
  // `sweepExtraTypes` and `rescanFormFieldsAfterSubmit` all reach the page through this function, so one
  // mark covers eight sweeps and there is no second place to forget. A remedy applied at one call site
  // when the behaviour reaches several is this repository's most expensive recurring shape.
  //
  // `sweep:<label>` rather than a new mark type: `probeStates` already groups `pageState` by
  // `beforeProbe` and compares them with `FINGERPRINT_KEYS`, so this answers per sweep with no new
  // comparator and no second spelling of the key list.
  const scopeAt = await seams.pageState(`sweep:${ctx.label}`, ctx.diag);
  // A11-702: browse mode with focus out of any field is checked, and marked, BEFORE this sweep's first key.
  const sweepIo = await seams.sweepIo(`sweep:${ctx.label}`, ctx.diag);
  const sweepHold = housekeepingHold(`sweep:${ctx.label}`, ctx.diag);
  await seams.installLiveTextLog();
  const startedAt = Date.now();
  const before = ctx.trips.count;
  const place: PlaceTally = { regained: 0, steps: 0, sweptAgain: false, lost: false };
  const shared = { commands, sweepIo, sweepHold, seams, place };
  let keysCancelled: KeysCancelled | null = null;
  const kept = await walkKindTwiceIfLost(shared, ctx).finally(async () => { keysCancelled = (await sweepIo.endKeyCancel?.()) ?? null; });
  const { out, prevCount, afterPrev, endedAt, tripsPrev, trips, meeting, first, anchorWaits } = kept;
  const { prevOutcome, nextOutcome, prevSplit, nextSplit, forward, anchored, silentRecovery } = kept.walked;
  ctx.diag.mark(ctx.markAs ?? "sweep", {
    type: ctx.label,
    ...ctx.markAlso?.(),
    found: out.length,
    prevMs: afterPrev - kept.startedAt,
    nextMs: endedAt - afterPrev,
    prevTrips: tripsPrev,
    nextTrips: trips - tripsPrev,
    // A11-918: the whole sweep's, a lost first try included, when it was walked again.
    ...sweptAgainTotals(place, { startedAt, trips: ctx.trips.count - before }),
    // WHAT EACH DIRECTION'S TIME WENT ON, in the four buckets `spendTrip` fills: the three round trips and `tripItemMs`,
    // the `onItem` work between them. The four add up to roughly the direction's `prevMs`/`nextMs`; what they do not
    // cover is the step's own parsing, which no bucket times. A recapture reads these before
    // choosing a cut: a trip that is mostly `Quiet` is the silence wait, which #1643 ruled is not to be cut, a trip
    // that is mostly `Perform` or `Log` is the one the cut could touch, and a large `Item` is the formField probe.
    prevSplit, nextSplit,
    settleWaits: sweepIo.settleWaits?.(), // A11-913: within the two splits, the waits for a scroll to rest
    keysCancelled, // A11-915: `null` when the page had no key listener (the input watch did not install)
    // A11-918: present only when a key was cancelled or a place was had again or lost. `regained`: places had again;
    // `steps`: the unrecorded keys that took; `sweptAgain`: the kind was walked a second time; `lost`: the list kept
    // still lost its place, so it is incomplete.
    ...placeField(place, keysCancelled),
    // WHY each direction stopped. Without this, an empty sweep and a truncated one are the same
    // observation -- and telling a phantom from a real element needs to know whether the sweep ran
    // out of elements, went silent, or hit the step cap.
    prevStop: prevOutcome?.stop, nextStop: nextOutcome?.stop,
    // A11-1122: what the error was, on a direction that ended on one, and what a step outside the walk swallowed.
    ...errorFields(prevOutcome, nextOutcome, kept.swallowed),
    // A11-710: this sweep stopped at the deadline the Tab walk's reserve moved earlier, so it is incomplete BECAUSE of the reserve.
    cutByReserve: cutByReserve(ctx.reservedMs, ctx.deadline, ctx.budgetEnd, prevOutcome?.stop, nextOutcome?.stop),
    // A11-724: this sweep stopped at its own share of the sweep budget, so the types after it still had their time.
    cutByShare: cutByShare(ctx.deadline, ctx.budgetEnd, prevOutcome?.stop, nextOutcome?.stop),
    prevStopPhrase: prevOutcome?.stopPhrase, nextStopPhrase: nextOutcome?.stopPhrase,
    prevCount,
    // A11-695: which forward walk ran (`tail`: one to three steps from the end; `fromTop`: a capped sweep's first
    // elements; `fromHere`: from wherever the caret was), whether the sweep started at the document's end, and, only
    // when the first step heard nothing, whether Escape and the end anchor recovered it.
    forward, anchored, silentRecovery,
    ...anchorQuietField(anchorWaits),
    // A11-804: present only when `forward` is `fromTop`. `met`: the forward walk reached the backward walk's rows and stopped (`nextStop: "met"`), so no gap lies
    // between them; `run`: the steps that proved it, or 0; `rowsRemoved`: rows the run had recorded, which the backward half already holds; `maybeRepeated`:
    // indexes into `phrases` of forward rows that match a backward step, empty when `met`. When `met` is false the gap lies between the last row of the list
    // and row `prevCount - 1`. A form-field sweep keeps `fromHere` after a `budget` stop by decision.
    meeting,
    // A11-810: `head`, and with `unknown` its `headStop`, present only when `forward` is `fromTop`. `read`: the page's first element is of this type and is in
    // the list; `notFirst`: it is not of this type; `unknown`: the two steps could not say, so it may be missing.
    ...first,
    // WHAT THIS SWEEP WAS SEALED INSIDE, if anything -- #897. `exhausted` is NVDA's own "no next link",
    // and inside an open modal it is true about the dialog rather than the page: on
    // `runs/781-r1-hubspot.json/capture-1` the `landmark` sweep ended on "Hub Bot, dialog" and the three
    // sweeps after it found 12 chat-widget controls, 2 avatars and 1 link against a census of 79, each
    // reporting `exhausted` and each correct about where it was.
    //
    // `undefined` when the census could not be read at all, and `null` when it was read and there was no
    // modal -- a distinction this project pays for whenever it is collapsed. A reader must be able to tell
    // "no dialog" from "nobody asked".
    scope: scopeAt ? { openDialog: scopeAt.openDialog ?? null } : undefined,
    phrases: out.slice(),
  });
  // BESIDE the mark, not instead of it. The mark goes to `diagnostics`, which is a FORBIDDEN_INPUT_KEY --
  // so the capture's own record of how it swept is classified as debugging output and cannot reach a
  // consumer. This lifts the same fact to a first-class field. A relocation, not new instrumentation.
  // Keyed by the CHANNEL it fills (`headings`), not by the sweep's diagnostic label (`heading`). The mark's
  // `type` is existing evidence and must not move: renaming it to line the two up would change every
  // capture's diagnostics to save one lookup.
  //
  // `focusInFrame` (#953) rides on the same record: where focus sat when this sweep started, from the census
  // read above. HERE for the same reason as that read -- every sweep reaches the page through this function.
  recordObserved(ctx, { prevOutcome, nextOutcome, scopeAt, modal: sweepIo.modal, keysCancelled, found: out.length });
  return out;
}

/** What `observed` says of one sweep: how both directions ended, and each thing that makes it not the page's whole evidence. */
function recordObserved(ctx: Pick<SweepContext, "observed" | "observedAs" | "label">, { prevOutcome, nextOutcome, scopeAt, modal, keysCancelled, found }: {
  prevOutcome: WalkEnd; nextOutcome: WalkEnd; scopeAt: Untyped; modal?: ModalHold | null | undefined; keysCancelled: KeysCancelled | null; found: number;
}): void {
  if (!ctx.observed) return;
  const channel = ctx.observedAs ?? ctx.label;
  const swept = { ...sweepObservation(prevOutcome, nextOutcome), ...focusInFrameOf(scopeAt) };
  // #972: a sweep that STARTED inside a frame walked the frame, so it is not the page's evidence however
  // cleanly NVDA ran out -- marked incomplete, naming what held it. After a restore this is the backstop.
  const held = heldInModal(heldInFrame(swept, focusInFrameOf(scopeAt)), modal);
  // A11-915: a key cancelled after its step was read leaves a row that cannot be trusted, also when it was the last step.
  const observation = keysCancelled?.late ? { ...held, complete: false } : held;
  const failed = sweepFailure(channel, prevOutcome, nextOutcome);
  ctx.observed[channel] = failed ? failedObservation(observation, failed, found > 0) : observation;
}

/** The first direction that ended on an error, as `observed` says it (A11-1122). */
function sweepFailure(channel: string, prevOutcome: WalkEnd, nextOutcome: WalkEnd): ProbeFailure | undefined {
  const [direction, error] = walkError(prevOutcome) ? ["backward", walkError(prevOutcome)] : ["forward", walkError(nextOutcome)];
  return error && { step: `the ${channel} walk, ${direction}, after ${error.step} steps`, message: error.message };
}

function errorFields(prevOutcome: WalkEnd, nextOutcome: WalkEnd, swallowed: string[]) {
  const [prevError, nextError] = [walkError(prevOutcome), walkError(nextOutcome)];
  return { ...(prevError ? { prevError } : {}), ...(nextError ? { nextError } : {}), ...(swallowed.length ? { swallowed } : {}) };
}

// ---- A11-702: a capture never types into the page ---------------------------------------------------------

/** One CDP socket for the capture's guard reads; opened on first use, closed by `closePageGuard`. */
let guardSession: ReturnType<typeof openPageSession> | null = null;
let typingWindowDepth = 0;
/** The capture's input watch; null until installed, and when it could not be. */
let inputWatch: InputWatch | null = null;

/** The guard's reads never throw synchronously: a missing session is a rejected read, which every caller already handles. */
function guardEvaluate(expression: string): Promise<Untyped> {
  try {
    guardSession ??= openPageSession();
    return guardSession.evaluate(expression);
  } catch (error) {
    return Promise.reject(error);
  }
}

/** End the capture's guard socket and forget its typing window. */
function closePageGuard() {
  guardSession?.close();
  guardSession = null;
  typingWindowDepth = 0;
  inputWatch = null;
}

async function readFocusDescriptor(): Promise<FocusDescriptor> {
  const value = await guardEvaluate(FOCUS_DESCRIPTOR_EXPRESSION);
  return value && typeof value === "object" ? value as FocusDescriptor : null;
}

/** Run `work` with the input watch told that the worker is typing ON PURPOSE. Nested windows share the outer label. */
async function withTypingWindow<T>(label: string, work: () => Promise<T>, watch: TypingWatch | null = inputWatch): Promise<T> {
  // A11-915: a key this window sends must reach the page. If the listener cannot be disarmed, the work does not start.
  await watch?.setKeyCancel?.(false);
  if (typingWindowDepth === 0) watch?.setWindow(label);
  typingWindowDepth += 1;
  try {
    return await work();
  } finally {
    typingWindowDepth -= 1;
    if (typingWindowDepth === 0) watch?.setWindow(null);
  }
}

type TypingWatch = Pick<InputWatch, "entries" | "setWindow"> & Partial<Pick<InputWatch, "setKeyCancel">>;

/** How long the window waits for characters the page has not reported: a `maxlength` or `number` field takes fewer. */
const TYPED_ARRIVAL_MS = 1000;
const TYPED_ARRIVAL_POLL_MS = 25;

/** Wait until the watch holds `count` entries, or `boundMs` has passed. */
async function untilReported(watch: TypingWatch, count: number, boundMs: number): Promise<void> {
  const deadline = Date.now() + boundMs;
  while (watch.entries().length < count && Date.now() < deadline) await sleep(TYPED_ARRIVAL_POLL_MS);
}

/**
 * Type `text` into the focused field, and keep the typing window open until the page has reported it (A11-913).
 * `type` returns before the last `input` event is reported, and a report that arrives after the window closed is
 * counted as a key the capture did not mean to send. `heard` runs inside the window too.
 */
export function typeInWindow<T>(text: string, { type, heard }: { type: () => Promise<unknown>; heard: () => Promise<T> },
  watch: TypingWatch | null = inputWatch, boundMs: number = TYPED_ARRIVAL_MS): Promise<T> {
  return withTypingWindow("typing", async () => {
    const before = watch?.entries().length ?? 0;
    await type();
    const result = await heard();
    if (watch) await untilReported(watch, before + text.length, boundMs);
    return result;
  }, watch);
}

/** Where the speech log stood when the current browse-mode check began. */
let spokenBaseline: number | null = 0;

/** The mode NVDA announced since the check began (a default NVDA gives it as a sound, so usually `null`). Presses nothing. */
async function liveSpokenMode(): Promise<"browse" | "focus" | null> {
  if (spokenBaseline === null) return null; // the baseline could not be read: no veto, rather than reading the whole capture's speech
  const log = (await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, "browseModeCheck")) || [];
  return modeAnnounced(log.slice(spokenBaseline).map((phrase: unknown) => String(phrase)));
}

/**
 * `readSettled` is the focus read before a key. A fake without it is read at once. `readDocumentOrigin` is
 * `performance.timeOrigin`, `null` in a fake without it.
 */
type GuardIo = BrowseModeIo & {
  readSettled?: ReadSettledFocus; readDocumentOrigin?: () => Promise<number | null>;
  /** The page's key listener (A11-915); `null` or absent when there is none, and then keys are pressed unguarded by it. */
  keys?: KeyListener | null;
  /** A11-1243: what holds the Escape of a re-check mid-walk. The sweeps' own is not a probe's, which is the default. */
  holdOf?: HoldAt;
};

async function readDocumentOrigin(): Promise<number | null> {
  const origin = await guardEvaluate("performance.timeOrigin");
  return typeof origin === "number" ? origin : null;
}

async function readSettledFocus(previous: string | null, always: boolean): Promise<SettledRead | null> {
  guardSession ??= openPageSession();
  const reply = await guardSession.send("Runtime.evaluate",
    { expression: settledFocusExpression(previous, always), returnByValue: true, awaitPromise: true });
  return (reply?.result?.value as SettledRead | undefined) ?? null;
}

const LIVE_BROWSE_MODE_IO: GuardIo = {
  readFocus: readFocusDescriptor,
  blur: async () => { await guardEvaluate(FOCUS_RESTORE_EXPRESSION); },
  escape: pressEscape,
  spokenMode: liveSpokenMode,
  readSettled: readSettledFocus,
  readDocumentOrigin,
  get keys() { return inputWatch; }, // installed after this object is made, and per capture
};

/** The start-dialog rule (`pre-walk-dialog-state.ts`) at `where`, over `reads`, marked `escapeHeld` on `diag` each time it holds. */
function startDialogHold(where: string, diag: Diag, reads: EscapeHoldReads = liveEscapeReads()) {
  // `?? []`: a test's diag may only `mark`, and a capture with no record of a start dialog holds nothing.
  return escapeHoldFor(diag.entries ?? [], reads, (fields) => diag.mark("escapeHeld", { where, ...fields }));
}

/**
 * A11-1243: the hold of the sweeps and the Tab walk's start (`where`, marked on `diag`), whose Escape only puts NVDA back in
 * browse mode: the start-dialog rule over `readFocus`, and held from an NVDA that is in browse mode already, unless a probe
 * left a modal open.
 */
function housekeepingHold(where: string, diag: Diag, readFocus: () => Promise<FocusDescriptor> = readFocusDescriptor) {
  const browse = { current: currentModeOf(nvda), closesProbeModal: true };
  return startDialogHold(where, diag, { ...liveEscapeReads(readFocus), browse });
}

/**
 * The hold of a probe's own check, after its restore or before its key (`where`, marked on `diag`, reading `readFocus`): the
 * start-dialog rule alone. Its Escape is sent in browse mode too, where it may close what the probe opened.
 */
const probeHold: HoldAt = (where, diag, readFocus) => startDialogHold(where, diag, liveEscapeReads(readFocus));

/** The live page reads of the start-dialog rule. */
function liveEscapeReads(readFocus: () => Promise<FocusDescriptor> = readFocusDescriptor): EscapeHoldReads {
  return { readOpen: readOpenDialog, readFocus };
}

/** `ensureBrowseMode` against the live NVDA and page, marked as `browseModeCheck` EVERY time. */
export async function checkBrowseMode(where: string, diag: Diag, io: BrowseModeIo = LIVE_BROWSE_MODE_IO): Promise<boolean> {
  return (await runBrowseModeCheck(where, diag, io)).established;
}

async function runBrowseModeCheck(where: string, diag: Diag, io: BrowseModeIo,
  { holdReadFocus = io.readFocus, holdOf = housekeepingHold, ...options }: BrowseModeOptions & { holdReadFocus?: BrowseModeIo["readFocus"]; holdOf?: HoldAt } = {}) {
  spokenBaseline = io.spokenMode === liveSpokenMode
    ? await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, "browseModeCheck").then((log: unknown[] | null) => (log || []).length, () => null)
    : 0;
  const hold = holdOf(where, diag, holdReadFocus);
  const check = await ensureBrowseMode({ ...io, holdEscape: hold.shouldHold }, undefined, options);
  diag.mark("browseModeCheck", { where, ...check });
  return {
    established: check.established, escapeHeld: hold.held() > 0, keyboardLost: check.why === NO_KEYBOARD,
    field: typingFieldIdentity(check.focusWas),
  };
}

/**
 * MAY THE NEXT QUICK-NAVIGATION KEY BE PRESSED (A11-702, A11-913)? One focus read that lets the page react to the last
 * key first; when focus types, the full check, read again after the page has had the same chance to take focus back.
 *
 * A11-820: a check that HELD its Escape does not allow the key. The field the page focused put NVDA in focus mode, and
 * a blur to the document may not leave it.
 */
function keyGuard(where: string, diag: Diag, io: GuardIo) {
  let scroll: string | null = null;
  const moves = focusMoveWatch(); // A11-1080: every read feeds it, those inside a check too
  const waits: SettleWaits = { waits: 0, totalMs: 0, maxMs: 0 };
  const seen = (focus: FocusDescriptor) => { moves.see(focus); return focus; };
  const read = async (always: boolean): Promise<FocusDescriptor> => seen(await readUnseen(always));
  const readUnseen = async (always: boolean): Promise<FocusDescriptor> => {
    if (!io.readSettled) return io.readFocus().catch(() => null);
    const settled = await io.readSettled(scroll, always).catch(() => null);
    scroll = settled?.scroll ?? null;
    countWait(waits, settled?.waitedMs ?? 0);
    return settled?.focus ?? null;
  };
  type MayPress = { allowed: boolean; checked: boolean; cursorMoved: boolean; stray: FocusMove | null; field?: string | null };
  const mayPress = async (): Promise<MayPress> => {
    const focus = await read(false);
    const found = focusTypesIntoPage(focus);
    if (found === "clear") {
      const stray = moves.take();
      return { allowed: true, checked: false, cursorMoved: stray !== null, stray };
    }
    // The start dialog's hold keeps the read made AT ONCE: it asks where the Escape would land now (A11-820), and a
    // field the dialog takes back a moment later must not be what lets that Escape through to close it.
    const again = await runBrowseModeCheck(`${where}:keyBlocked`, diag, { ...io, readFocus: () => read(true) },
      { holdReadFocus: io.readFocus, holdOf: io.holdOf ?? probeHold });
    // A field with the focus took NVDA's cursor with it (A11-918), and a frame we cannot see into is taken to have done the
    // same (A11-980). A read that failed says nothing about where the focus is, so it is no sign of that.
    const toField = found === "types" || focus?.crossOrigin === true;
    // A field or a frame has its own way back, and its rows stay (A11-918, A11-980); only a move to neither is `stray`.
    const move = moves.take();
    const stray = toField ? null : move;
    return { allowed: again.established && !again.escapeHeld, checked: true, cursorMoved: toField || stray !== null, stray, field: again.field };
  };
  /** A11-1080: has the page moved the focus since the last key's read? Kept for the next `mayPress`, which answers it. */
  const movedSince = async (): Promise<FocusMove | null> => (focusTypesIntoPage(await read(false)) === "clear" ? moves.peek() : null);
  /** The focus is where our own doing put it, or a way back follows anyway: whatever moved it is no news. */
  const accept = () => { moves.take(); };
  return Object.assign(mayPress, { waits: () => ({ ...waits }), read, seen, movedSince, accept });
}

/** What one sweep paid for its settled reads: how many waited, and for how long. */
type SettleWaits = { waits: number; totalMs: number; maxMs: number };

function countWait(into: SettleWaits, ms: number) {
  if (ms <= 0) return;
  into.waits += 1;
  into.totalMs += ms;
  into.maxMs = Math.max(into.maxMs, ms);
}

/**
 * The sweep's io with the guard attached: the full check once, before the sweep's first key; then, before each key,
 * ONE focus read. A sweep whose check failed refuses every key. A key whose focus read finds focus on a field (the
 * page moved it mid-sweep) runs the full check again and presses only if that establishes.
 *
 * A refused key stops THIS sweep only: a later check sees focus already clear and cannot tell.
 *
 * A11-915: a key the page's listener cancels runs the full check, leaving focus mode whatever focus reads, and is
 * pressed again (`quick-nav-press.ts`). A held Escape, as above, means it is not.
 */
export async function guardedSweepIo(where: string, diag: Diag, io: GuardIo = LIVE_BROWSE_MODE_IO): Promise<SweepIo> {
  // A11-819: before the check, so a field the page focused is left first. Not in `runBrowseModeCheck`: a re-check mid-sweep
  // must still hold its Escape and refuse the sweep's keys, which moving focus off the field would hide.
  const remedyHeld = sealedModalName(diag.entries ?? []) !== null;
  const modal = await stayInSealedModal(where, diag);
  const mayPress = keyGuard(where, diag, { ...io, holdOf: housekeepingHold });
  // A11-1080: this check's reads are what a later read is compared with, so focus that is there at the start is no move.
  let established = await checkBrowseMode(where, diag, { ...io, readFocus: async () => mayPress.seen(await io.readFocus()) });
  let rebase = false;
  let moved = false;
  let strayMove: FocusMove | null = null;
  // A11-1080: a key given up because the page kept moving the focus to no field is a place lost, not browse mode.
  let strayOnly = false;
  let gaveUpToMoves = false;
  let lostTo: string | null = null; // the field the latest check mid-sweep found, if it found one (A11-981)
  const recheck = async () => {
    const again = await runBrowseModeCheck(`${where}:keyCancelled`, diag, { ...io, readFocus: () => mayPress.read(true) },
      { holdReadFocus: io.readFocus, leaveFocusMode: true });
    lostTo = again.field;
    mayPress.accept(); // the way back follows the cancelled key, whatever these reads saw
    return again.established && !again.escapeHeld;
  };
  const presser = io.keys ? quickNavPresser(io.keys, recheck) : null;
  return {
    ...LIVE_SWEEP_IO,
    ...(presser && {
      press: async (send: () => Promise<unknown>, beforeRepeat: () => Promise<PlaceVerdict | void>, cursorMoved?: boolean) => {
        // A11-918: a walk that stops because its place is lost says nothing about browse mode, so the second try may press.
        let walkStopped = false;
        let movedAgain = false;
        const pressed = await presser.press(send, async () => {
          const verdict = await beforeRepeat();
          walkStopped ||= verdict === "stop";
          movedAgain = verdict === "moved";
          return verdict;
        }, cursorMoved);
        gaveUpToMoves = !pressed && movedAgain && strayOnly;
        established &&= pressed || walkStopped || gaveUpToMoves;
        return pressed;
      },
      endKeyCancel: presser.finish,
      pressOnce: presser.pressOnce,
    }),
    consumeMoved: () => { const was = moved; moved = false; return was; },
    consumeStrayMove: () => { const was = strayMove; strayMove = null; return was; },
    movedSince: mayPress.movedSince,
    lostToMoves: () => (presser ? gaveUpToMoves : strayOnly),
    acceptFocus: async () => { await mayPress.read(false); mayPress.accept(); },
    remedyHeld,
    modal,
    settleWaits: mayPress.waits,
    consumeRebase: () => { const was = rebase; rebase = false; return was; },
    lostTo: () => lostTo,
    beforeKey: async () => {
      if (!established) return false;
      const { allowed, checked, cursorMoved, field, stray } = await mayPress();
      strayMove = stray;
      strayOnly = stray !== null;
      if (checked) lostTo = field ?? null;
      established = allowed;
      rebase ||= checked;
      moved ||= cursorMoved;
      return allowed;
    },
  };
}

/** Install the input watch before the first sweep. Marked either way: not watched is not the same as not typed. */
export async function installInputWatch(diag: Diag): Promise<void> {
  try {
    guardSession ??= openPageSession();
    inputWatch = await startInputWatch({ send: guardSession.send, onEvent: guardSession.onEvent, dropped: guardSession.dropped });
    diag.mark("inputWatch", { installed: true, framesNotWatched: inputWatch.framesNotWatched });
  } catch (error) {
    inputWatch = null;
    diag.mark("inputWatch", { installed: false, why: errMsg(error) });
  }
}

/** Read the watch and fail the capture when anything was typed outside a typing window. */
async function failIfPageTypedInto(diag: Diag): Promise<void> {
  if (!inputWatch) { diag.mark("pageTypedInto", { checked: false, why: "the input watch was not installed" }); return; }
  const entries = unexpectedInput(inputWatch.entries());
  diag.mark("pageTypedInto", { checked: true, entries });
  if (entries.length) throw captureFault(FAULT.PAGE_TYPED_INTO, pageTypedIntoMessage(entries));
}

/**
 * Ways back to browse mode, cheapest first, tried in order when a sweep hears its own keystroke.
 *
 * Escape is NVDA's own route out (`script_disablePassThrough`, flagged `ignoreTreeInterceptorPassThrough`
 * so it is reachable from focus mode). It is not always enough: on apache.org, whose search panel behaves
 * like an embedded document, the caret sits in a different tree interceptor and Escape reaches the page
 * rather than the mode. NVDA+Control+Space — `moveToContainingBrowseModeDocument`, "moves the focus out of
 * the current embedded object and into the document that contains it" — is the remedy for that case.
 *
 * Neither is trusted; both are tested by whether the next step still echoes.
 */
const BROWSE_MODE_REMEDIES = [
  () => withTimeout(nvda.press("Escape"), NAV_TIMEOUT_MS, "escapeFocusMode"),
  () => withTimeout(
    nvda.perform(nvda.keyboardCommands.moveToContainingBrowseModeDocument), NAV_TIMEOUT_MS, "leaveEmbedded"),
];

/**
 * A cheap fingerprint of THE PAGE, taken before each probe — determinism-plan D7.
 *
 * `domCensus` is sampled ONCE per capture, before every probe, so nothing can see the page move underneath
 * them. It does move: the sweep's disclosure probe ACTIVATES a control, and `gate:probe-order` measured what
 * that costs on `nls.uk/join/`:
 *
 *     default      focusOrder 10 stops   "close search, button, expanded"     <- the sweep opened it
 *     focus-first  focusOrder 150 stops  "skip to main content, link"         <- nothing had touched it
 *
 * The sweep changed the page for the next probe, and no amount of restoring NVDA's state undoes a click. The
 * disclosure probe now presses a second time (A11-589), which is not proof: `restored` says which did not close,
 * and the other activations are not undone at all.
 * CLAUDE.md already knew this as an anecdote — "sportengland's search panel was expanded for the sweep and
 * collapsed for the focus probe… A capture is not an instant" — and this is what makes it checkable.
 *
 * COUNTS ONLY, and cheap on purpose: one `Runtime.evaluate` that is already written. The question is not
 * "what is on the page" but "is this the same page the last probe saw", and a changed tab-stop or control
 * count answers it. A fingerprint expensive enough to skip is one that gets skipped.
 *
 * @param {string} beforeProbe which probe is about to run
 * @param {Diag} diag
 */
async function markPageState(beforeProbe: string, diag: Diag) {
  const startedAt = Date.now();
  const dom = await domCensus().catch(() => null);
  // Marked even when NULL. "The page was not counted" and "the page has none of these" must never be the
  // same silence — the rule that cost this project a whole corpus.
  //
  // `tookMs` because #758 adds one of these per SWEEP, and this fingerprint's own header claims it is
  // cheap. A claim in a comment cannot be checked; a number on the mark can, from the next capture,
  // without a benchmark. `sweep` is already the largest phase of a real page (#397) and a fingerprint
  // that made it larger would be the next thing worth a row.
  diag.mark("pageState", { beforeProbe, tookMs: Date.now() - startedAt, ...(dom ?? { error: "not counted" }) });
  // RETURNED as well as marked, so the sweep can carry its own scope rather than being joined to this
  // mark by position -- #863's finding, where a walk's document lived on a separate mark and the two were
  // related only by ordering. `beforeProbe` keys this one by NAME, which is better, but a verdict and the
  // scope it is about belong on one record: a reader of `sweep` should not have to know `pageState` exists.
  // No second read and no extra round trip; this is the same `dom` already fetched above.
  return dom;
}

/** The most the census after the sweeps may take: the walk's reserved time is not spent on a diagnostic. */
const SWEEP_GROWTH_READ_MS = 3_000;
/** `domCensus`, or `null` when it fails or is not back in `ms`. */
const censusWithin = (ms: number) => Promise.race([domCensus().catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), ms).unref())]);

/** What `runProbeSequence` does to NVDA and the page, as one seam, so a test can record the order without a screen reader. */
export type ProbeSequenceIo = {
  establishBrowseMode: (diag: Diag) => Promise<unknown>;
  anchorCaretAtEnd: (before: string, diag: Diag) => Promise<void>;
  markPageState: (beforeProbe: string, diag: Diag) => Promise<Record<string, Untyped> | null>;
  restoreFocusBeforeSweeps: (state: Record<string, Untyped> | null, firstStep: string, diag: Diag) => Promise<string | null>;
};

// A function expression is not hoisted: the four functions it names are, so this is safe above their declarations.
const LIVE_PROBE_SEQUENCE_IO: ProbeSequenceIo = {
  establishBrowseMode: (diag) => establishBrowseMode(diag),
  anchorCaretAtEnd: (before, diag) => anchorCaretAtEnd(before, diag),
  markPageState: (beforeProbe, diag) => markPageState(beforeProbe, diag),
  restoreFocusBeforeSweeps: (state, firstStep, diag) => restoreFocusBeforeSweeps(state, firstStep, diag),
};

/**
 * Run the two position-dependent probes, each from a KNOWN-GOOD STARTING POINT — determinism-plan D3.
 *
 * *Continuous Delivery*'s remedy for order-dependence, which `capture-core.ts` used to declare as a
 * constraint to respect: steps whose order does not matter, each begun from a defined state.
 *
 * THE STATE IS ESTABLISHED BETWEEN PROBES, NOT BEFORE THE FIRST. That is why this costs nothing on the
 * default path and invalidates no cached capture: nothing runs before the first step, so there is no state
 * to restore, and the work is paid only where a probe genuinely follows another.
 *
 * Measured by `gate:probe-order` before this existed, capturing `image-missing-alt-behind-consent/good`
 * with the focus walk first:
 *
 *     headings 5 -> 0    landmarks 2 -> 0    links 6 -> 1    graphics 1 -> 0    formFields 4 -> 1
 *
 * The sweep saw ONLY the consent banner. The page — and the 1.1.1 defect that case exists to demonstrate —
 * vanished, because the focus walk left NVDA confined and in focus mode and the sweep could no longer
 * navigate. Three of three pages differed; the property this plan is built on was simply not true.
 *
 * THE PRESS STEP IS LAST IN BOTH ORDERS (A11-808), after `compare`, the reading that follows the two probes. It
 * establishes its own starting state, after the reload it may need. `probeOrder` names it, which is how the evidence
 * reader knows that what was pressed was pressed after every reading.
 *
 * @param {{ probeOrder: string | undefined, diag: Diag,
 *           runSweep: () => Promise<void>, runFocus: () => Promise<void>,
 *           compare?: () => Promise<void>, runPress?: () => Promise<void>,
 *           observed?: Record<string, any> }} ctx
 */
export async function runProbeSequence({ probeOrder, diag, runSweep, runFocus, compare, runPress, observed }: {
        probeOrder: string | undefined; diag: Diag;
        runSweep: () => Promise<void>; runFocus: () => Promise<void>;
        compare?: () => Promise<void>; runPress?: () => Promise<void>;
        observed?: Record<string, Untyped>;
    }, io: ProbeSequenceIo = LIVE_PROBE_SEQUENCE_IO) {
  const sequence = probeSequence(probeOrder);
  diag.mark("probeOrder", { order: [...sequence, ...(runPress ? ["press"] : [])].join(","), requested: probeOrder ?? "default" });
  let restoredFrom: string | null = null;
  const plan = probeSequencePlan(sequence);
  for (const [i, step] of sequence.entries()) {
    if (plan[i] === "establish-browse-mode") await io.establishBrowseMode(diag);
    // BEFORE each probe, so two probes' evidence can be told apart from two probes' PAGES. D3 restores what
    // the screen reader carries between probes; this records what the PAGE carried, which D3 cannot fix: a
    // control an earlier probe activated may not have been put back.
    const state = await io.markPageState(step, diag);
    // #972: THIS reading is where #953 found focus already inside the chat widget's frame, before any probe.
    if (i === 0) restoredFrom = await io.restoreFocusBeforeSweeps(state, step, diag);
    // AFTER the restore. When a restore ran, `establishBrowseMode` has already put the caret at the end: no second press.
    if (plan[i] === "anchor-caret" && restoredFrom === null) await io.anchorCaretAtEnd(step, diag);
    await (step === "sweep" ? runSweep() : runFocus());
  }
  // On the FIRST sweep's own record (headings leads `sweepEveryStructuralType`), with `left` read from that
  // sweep's own census -- so whether the restore held costs no second read.
  if (restoredFrom !== null && observed?.headings) {
    observed.headings = { ...observed.headings, focusRestored: focusRestoredRecord(restoredFrom, observed.headings) };
  }
  await compare?.();
  await runPress?.();
}

/**
 * Before the sweeps, return focus to the top document if it sits inside a frame nothing of ours put it in
 * (`focusRestoreDecision`, #972). Marks `focusRestore` EVERY time -- `attempted: false` with why, or
 * `attempted: true` with the frame and whether the page took the blur -- so "no restore was needed" and
 * "nobody checked" never read the same.
 *
 * After a restore, `establishBrowseMode`: the caret may still sit in the frame's own tree interceptor, and
 * `moveToContainingBrowseModeDocument` is the between-probe remedy for exactly that.
 *
 * @param {Record<string, any> | null} state the census read before the first probe
 * @param {string} firstStep @param {Diag} diag
 * @returns {Promise<string | null>} the frame focus was taken out of, or null when no restore was attempted
 */
async function restoreFocusBeforeSweeps(state: Record<string, Untyped> | null, firstStep: string, diag: Diag): Promise<string | null> {
  const decision = focusRestoreDecision(state, firstStep);
  if (!decision.restore) {
    diag.mark("focusRestore", { attempted: false, why: decision.why });
    return null;
  }
  const outcome = await restoreTopDocumentFocus();
  const established = await establishBrowseMode(diag);
  // A11-997: the other way to the first sweep, so it asks for the buffer too. Not established, it only marks the skip.
  if (!established) await askForBufferAgain(false, diag);
  else if (refreshNotConfirmed(diag.entries ?? [])) await anchorCaretAtEnd(firstStep, diag);
  diag.mark("focusRestore", { attempted: true, from: decision.from, blurred: outcome?.blurred ?? null });
  return decision.from;
}

/**
 * Put NVDA back in browse mode before the next probe reads the page — a PRECONDITION, not a recovery.
 *
 * `BROWSE_MODE_REMEDIES` already existed and is reused rather than respelled, but it was applied REACTIVELY:
 * "tried in order when a sweep hears its own keystroke". That needs the sweep to hear something it can
 * recognise as an echo, and `gate:probe-order` measured the case where it hears nothing at all — headings
 * 5 -> 0, links 6 -> 0, graphics 1 -> 0. A sweep that finds NOTHING has no phrase to detect an echo from,
 * and "this page has no headings" and "we could not ask" become the same evidence, which is the one thing
 * this project's capture layer may never allow.
 *
 * NOTHING IS PRESSED, and `false` is answered, when the document does not hold the keyboard (A11-882): a key would go to the browser.
 *
 * Otherwise BOTH RUNGS, unconditionally, because neither is trusted and there is nothing to test them against here.
 * Escape is NVDA's own route out, held where NVDA says it is in browse mode already (A11-1243); `moveToContainingBrowseModeDocument` is the remedy for a caret sitting in
 * a separate tree interceptor, which is what a dialog produces. The reactive path tests each by whether the
 * next step still echoes; a precondition has no next step yet, so it applies the ladder and MARKS it.
 *
 * Marked whether or not it changed anything, because "did not need to" and "never ran" are otherwise the
 * same silence — `refreshBrowseBuffer` guarded on a flag nothing ever set and returned early on every
 * capture ever taken, while three `capture:check` runs passed and would have vouched for it.
 *
 * @param {Diag} diag
 */
async function establishBrowseMode(diag: Diag): Promise<boolean> {
  // FIRST: blur a focused field and read focus (NVDA's spoken mode can only veto). Escape alone, in a search field, clears it (A11-702).
  const { keyboardLost } = await runBrowseModeCheck("establishBrowseMode", diag, LIVE_BROWSE_MODE_IO, { requireKeyboard: true });
  if (keyboardLost) return false; // A11-882: every remedy below is a key, and it would go to the browser's own controls
  const [escapeFocusMode, ...others] = BROWSE_MODE_REMEDIES;
  const hold = housekeepingHold("establishBrowseMode", diag);
  const escaped = await hold.pressUnlessHeld(() => escapeFocusMode().catch(() => undefined));
  for (const remedy of others) await remedy().catch(() => undefined);
  // AND THE CARET, because a known state is a MODE AND A POSITION — but the position has to be the one the
  // PIPELINE ALREADY ESTABLISHES, not one chosen by intuition. `Control+Home` was tried first and made
  // things WORSE, which is what identified the real rule.
  //
  // QUICK NAVIGATION CAN NEVER REACH THE ELEMENT THE CARET OCCUPIES, in either direction. So every caret
  // position costs exactly one element of whatever type sits under it, and the only safe position is one
  // that is not an element of any swept type. Measured:
  //
  //   Control+Home   caret lands on the h1 (document start IS the h1) -> h1 lost on ALL THREE pages,
  //                  including one that had been agreeing
  //   default order  caret sits at the BOTTOM after the read-through -> the backward sweep reaches the h1
  //                  from below, and nothing is lost
  //
  // The default order does not work by design here; it works because the read-through leaves the caret past
  // the last heading. `readWithRetry` runs before every probe, and the sweep's own comment states the
  // convention: "The read-through leaves the cursor at the bottom, and the backward sweep starts from there
  // and walks up." So the known-good position is THE END, and restoring it makes both orders converge on
  // the state the pipeline already had rather than on a new one.
  await pressCaretToEnd();
  diag.mark("establishBrowseMode", { applied: others.length + (escaped ? 2 : 1), caretAnchored: true });
  return hold.held() === 0; // `false` when the Escape was held for a dialog: NVDA may then still be in focus mode
}

/** The caret half of `establishBrowseMode`: `Control+End`, then wait for the speech to settle. */
async function pressCaretToEnd() {
  await withTimeout(nvda.press("Control+End"), NAV_TIMEOUT_MS, "anchorCaret").catch(() => undefined);
  await waitForSpeechQuiet("browseModeSettle");
}

/** Escape, which NVDA reads as "leave focus mode"; a failed press is not evidence of anything, so it is not thrown. */
async function pressEscape() {
  await withTimeout(nvda.press("Escape"), NAV_TIMEOUT_MS, "sweepEscape").catch(() => undefined);
}

/**
 * One unrecorded step of a sweep's command, then the speech settles, so the next walk's first read starts after it. Its key
 * is guarded as a recorded step's is (A11-915). A cancelled key is sent again only from where `place` puts the cursor, once
 * (A11-918); `placeLost` when it is cancelled again.
 */
async function stepUnrecorded(command: object, io: SweepIo, place?: PlaceRule, swallowed?: string[]): Promise<"placeLost" | "refused" | null> {
  if (await keyRefused(io, "tailStep")) return "refused";
  let positioned = false;
  let lost = false;
  const again = async (): Promise<PlaceVerdict> => {
    if (!place) return "ready";
    lost = positioned;
    if (lost) return "stop";
    positioned = true;
    const verdict = await place.position();
    if (verdict === "ready") place.tally.regained += 1;
    return readAgainUnlistened(io, "tailStep", verdict);
  };
  const send = () => io.perform(command, "tailStep").catch((e) => { swallowed?.push(errMsg(e)); });
  const pressed = await pressKey(io, send, again, Boolean(io.consumeMoved?.()));
  await waitForSpeechQuiet("tailStepSettle");
  if (lost) return "placeLost";
  return pressed ? null : "refused";
}

/** Press a quick-navigation key through the sweep's key listener when it has one. `false`: the sweep must stop. */
async function pressKey(io: SweepIo, send: () => Promise<unknown>, beforeRepeat: () => Promise<PlaceVerdict>, moved = false): Promise<boolean> {
  if (io.press) return io.press(send, beforeRepeat, moved);
  if (moved && !(await placeHadUnlistened(beforeRepeat))) return false;
  await send();
  return true;
}

/**
 * A11-980: with no listener the focus read before a key is all that keeps it out of a field, and getting the place back
 * comes between the two. So the focus is read again: `moved` when the page took it on the way, `stop` when the key is refused.
 */
async function readAgainUnlistened(io: SweepIo, label: string, verdict: PlaceVerdict): Promise<PlaceVerdict> {
  if (io.press || verdict !== "ready") return verdict;
  if (await keyRefused(io, label)) return "stop";
  return io.consumeMoved?.() ? "moved" : "ready";
}

/**
 * A11-980: with no listener no key is cancelled, but the page can still move the cursor, so the place is had before the
 * one send. `moved` again on the way back tries again, at most `MAX_REPRESSES` times.
 */
async function placeHadUnlistened(beforeRepeat: () => Promise<PlaceVerdict>): Promise<boolean> {
  for (let repeats = 0; repeats <= MAX_REPRESSES; repeats += 1) {
    const verdict = await beforeRepeat();
    if (verdict !== "moved") return verdict === "ready";
  }
  return false;
}

/**
 * Put the caret at the document's end BEFORE THE FIRST PROBE (A11-693), and nothing else. The mode remedies are
 * not applied: `moveToContainingBrowseModeDocument` is a toggle (see `restoreBrowseMode`), and the read-through
 * has just left NVDA in browse mode.
 *
 * Why: `collectByType` lists reverse(everything before the caret) then everything after it, so the order of
 * `structure.*` depends on where the caret is when the sweep starts. Only a read-through that ends `repeatBottom`
 * leaves it at the end; on a `wrap` it is mid-page and differs between passes (vitacost: heading `prevCount` 89
 * on one pass, 70 on the other, so 23 rows read in a different order).
 *
 * A11-997: between leaving focus mode and Control+End, NVDA's buffer is asked for again if it never confirmed one.
 *
 * @param {string} before the first step @param {Diag} diag
 */
async function anchorCaretAtEnd(before: string, diag: Diag) {
  const check = await runBrowseModeCheck(BEFORE_FIRST_SWEEP, diag, LIVE_BROWSE_MODE_IO);
  const replaced = await askForBufferAgain(check.established && !check.escapeHeld, diag);
  // The new document has taken the focus again, so it is left again before the key.
  if (replaced) await checkBrowseMode(BEFORE_FIRST_SWEEP, diag);
  await pressCaretToEnd();
  diag.mark("caretAnchored", { before, via: "Control+End" });
}

/** A11-997: `refresh-before-sweeps.ts` against the live NVDA and page. */
function askForBufferAgain(browseModeEstablished: boolean, diag: Diag) {
  return refreshBeforeSweeps({
    entries: diag.entries ?? [], // a test's diag may only `mark`
    browseModeEstablished,
    readingMode: nvda.readingMode && (() => withTimeout(nvda.readingMode!.current(), NAV_TIMEOUT_MS, "readingMode")),
    refresh: () => refreshBrowseBuffer(diag, { where: BEFORE_FIRST_SWEEP }),
    reinstallListeners: () => reinstallPageListeners(diag),
    mark: (event, fields) => diag.mark(event, fields),
  });
}

/** What `capture-core.ts` puts back after a first refresh that replaced the document: the same two, under the same marks. */
async function reinstallPageListeners(diag: Diag) {
  if (diag.entries.some((entry) => (entry as { event?: string }).event === "focusEventListenerEarlyInstall")) {
    diag.mark("focusEventListenerEarlyInstall", await installFocusEventLog());
  }
  diag.mark("dialogWatchInstall", await installDocumentWatches());
}

/**
 * Record one announcement, unless this sweep has already seen it.
 *
 * De-duplication is by announcement, so two elements announced identically collapse to one entry. That is the
 * right behaviour for evidence — the same phrase twice is not two findings — but it means the collected COUNT
 * is distinct announcements rather than elements reached, which is why the coverage report says so explicitly.
 */
/**
 * `onItem` runs inside `spendTrip(trips, "itemMs")`, so its time is in a bucket and the split covers the direction. It is
 * timed only when it runs: a de-duplicated phrase returns before it, and adds nothing.
 *
 * @param {string} phrase
 * @param {Pick<SweepContext, "out" | "seenKeys" | "onItem" | "trips">} ctx
 */
export async function collectPhrase(phrase: string, { out, seenKeys, onItem, trips }: Pick<SweepContext, "out" | "seenKeys" | "onItem" | "trips">) {
  const key = dedupeKey(phrase);
  if (seenKeys.has(key)) return;
  seenKeys.add(key);
  out.push(phrase);
  if (onItem) await spendTrip(trips, "itemMs", async () => onItem(phrase));
}

/**
 * Try the next remedy for a stuck focus mode. Returns false when they are exhausted.
 *
 * Extracted alongside `awaitLateSpeech` because `sweepInDirection` had grown past three separate budgets —
 * complexity, nesting depth and the 90-physical-line limit — and both blocks are "what we do when a step goes
 * wrong", which is a different level of abstraction from walking the page. The reasoning stays at the call site
 * where the symptom is visible.
 *
 * Not held for the start dialog (A11-820): it follows a heard echo, so focus mode is proven and NVDA consumes the Escape.
 */
/** @param {number} attempt */
async function applyBrowseModeRemedy(attempt: number, held = false) {
  if (held || attempt > BROWSE_MODE_REMEDIES.length) return false;
  await BROWSE_MODE_REMEDIES[attempt - 1]().catch(() => undefined);
  return true;
}

/**
 * A sweep step said nothing. Wait for late speech and re-read, rather than pressing again.
 *
 * LATE SPEECH IS NOT THE END OF THE PAGE. `silent` meant "no new speech, therefore the cursor did not move",
 * and the sweep returned on it immediately. That is sound on an idle guest and wrong on a busy one: NVDA's
 * speech can arrive after the poll, and the cost is a silently truncated sweep. Measured on a real page,
 * headings came back 3 when the accessibility tree held 10, with `nextStop: silent` — evidence lost with no
 * error anywhere, which is the failure this project forbids above all others.
 *
 * The decisive argument for retrying is that NVDA ANNOUNCES the real end of the page: a quick-nav with nowhere
 * to go says "no next heading", which the `exhausted` branch catches. Silence is therefore not the normal
 * terminus at all, so treating it as one resolves an ambiguity the wrong way — the same mistake as stopping on
 * a single repeated phrase, made with a different signal.
 *
 * Re-READS at the same log offset; it never re-issues the navigation command. Pressing again would advance the
 * cursor, so a step whose speech was merely late would SKIP an element — a hole in the middle of a sweep, which
 * is worse than a short one because nothing reports it.
 *
 * ONE JSDoc BLOCK. This was briefly two adjacent ones, and only the last attaches -- so the `@returns`
 * silently did not apply and the caller went back to reading an inferred union on which no field was safe.
 * A second block is not an error anywhere; it is simply ignored.
 *
 * @param {{ step: import("./capture-pure.ts").SweepStep, prev: string, repeats: number,
 *           label: string, trips: { count: number } }} state
 * @returns {Promise<import("./capture-pure.ts").SweepStep>}
 *   the recovered step, or a step carrying a `stop` if speech never arrived
 */
async function awaitLateSpeech({ step, prev, repeats, label, trips }: {
        step: import("./capture-pure.ts").SweepStep; prev: string; repeats: number;
        label: string; trips: Trips;
    }): Promise<import("./capture-pure.ts").SweepStep> {
  for (let retry = 0; retry < SWEEP_SILENT_RETRIES; retry += 1) {
    await spendTrip(trips, "quietMs", () => waitForSpeechQuiet(`${label}SilentRetry`));
    trips.count += 1;
    const log = (await spendTrip(trips, "logMs", () => withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, label))
      .catch(() => [])) || [];
    const again = sweepStepFromSpeech({ log, seen: step.seen, prev, repeats });
    // Anything other than silence is a real answer — "no next heading", a channel reset — and belongs to the
    // caller unchanged. Only continued silence is worth another wait.
    if (again.stop !== "silent") return again;
  }
  return { stop: "silent", seen: step.seen, silentRetries: SWEEP_SILENT_RETRIES };
}

/**
 * The two NVDA calls whose results decide whether a step moved. `io` defaults to `LIVE_SWEEP_IO`, so the
 * sweep runs against NVDA unchanged; a test passes a fake and drives `sweepInDirection` through the real
 * `collectPhrase` call site, which it could not reach otherwise. The silent-retry wait and the focus-mode
 * remedies still reach NVDA directly: they run only on the paths a deterministic fake does not take.
 */
type SweepIo = {
  perform: (cmd: object, label: string) => Promise<unknown>,
  spokenPhraseLog: (label: string) => Promise<string[] | undefined>,
  /** What the page's live regions were seen to say; read only for a step with two or more new entries. */
  liveTexts?: () => Promise<string[]>,
  /**
   * Called before EVERY quick-navigation key (A11-702). `false` refuses the sweep: nothing is pressed and the sweep
   * ends `browseModeNotEstablished`. Absent in a fake that does not care.
   */
  beforeKey?: (label: string) => Promise<boolean>,
  /** True once after `beforeKey` spoke (a mode re-check): the sweep re-reads its speech-log baseline so that speech is not a step's. */
  consumeRebase?: () => boolean,
  /** A11-915: send the key with the page's listener armed, repeating a cancelled one. `false`: the sweep must stop. */
  press?: (send: () => Promise<unknown>, beforeRepeat: () => Promise<PlaceVerdict | void>, moved?: boolean) => Promise<boolean>,
  /** A11-918: one armed send that is not repeated, for the keys that read back to a lost place. */
  pressOnce?: (send: () => Promise<unknown>) => Promise<"ready" | "cancelled" | "stop">,
  /** A11-918: true once after `beforeKey` found the focus on a field or in a cross-origin frame: the cursor went with it. */
  consumeMoved?: () => boolean,
  /** A11-1080: what the latest `beforeKey` saw of the page moving the focus to what is no field or frame, once. */
  consumeStrayMove?: () => FocusMove | null,
  /** A11-1080: has it done so since the latest key's read? Asked where no further key would ask. */
  movedSince?: () => Promise<FocusMove | null>,
  /** A11-1080: a key was not pressed only because the page kept moving the focus to what is no field. */
  lostToMoves?: () => boolean,
  /** A11-1080: we moved the focus ourselves (a press): read it again and count no move. */
  acceptFocus?: () => Promise<void>,
  /** A11-981: WHICH field the latest browse-mode check mid-sweep found, so a second loss to it can be told. */
  lostTo?: () => string | null,
  /** A11-915: disarm the listener and say what it cancelled. Absent when the page has none. */
  endKeyCancel?: () => Promise<KeysCancelled>,
  /** A11-913: what the reads before this sweep's keys waited for the page. */
  settleWaits?: () => SettleWaits,
  /** A11-819: a sealed capture. The browse-mode remedy is an Escape, so a sweep that echoes its key ends `focusModeStuck` without it. */
  remedyHeld?: boolean,
  /** A11-819: the sealing modal that held this sweep. */
  modal?: ModalHold | null,
};
const LIVE_SWEEP_IO: SweepIo = {
  perform: (cmd, label) => withTimeout(nvda.perform(cmd as Untyped), NAV_TIMEOUT_MS, label),
  spokenPhraseLog: (label) => withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, label),
  liveTexts: readLiveTexts,
};

/** Why the sweep must not take its next step: the budget (`sweepMustStop`), or the guard refusing the key. `null`: take it. */
async function stopBeforeStep(ctx: { deadline: number; ended?: () => boolean }, io: SweepIo, label: string) {
  return sweepMustStop(ctx) ?? ((await keyRefused(io, label)) ? "browseModeNotEstablished" as const : null);
}

/** A mode re-check made NVDA speak ("Browse mode") before this key: start the step's speech delta after it. */
async function rebaselineAfterGuard(io: SweepIo, label: string, seen: number): Promise<number> {
  return io.consumeRebase?.() ? speechLogLength(io, label, seen) : seen;
}

/** Where the speech log stands now; `seen` when it cannot be read. */
async function speechLogLength(io: SweepIo, label: string, seen: number): Promise<number> {
  return ((await io.spokenPhraseLog(label).catch(() => undefined)) ?? []).length || seen;
}

/** A11-702: true when the sweep's guard says this key must not be pressed. A throwing guard refuses: it could not say. */
async function keyRefused(io: SweepIo, label: string): Promise<boolean> {
  return io.beforeKey ? !(await io.beforeKey(label).catch(() => false)) : false;
}

/** The page's live-region texts for a step that spoke `newEntries` times; `[]` for one entry (the element) or no seam. */
async function liveTextsForStep(io: SweepIo, newEntries: number): Promise<string[]> {
  if (newEntries < 2 || !io.liveTexts) return [];
  return io.liveTexts().catch(() => []);
}

/**
 * @param {object} cmd
 * @param {SweepContext} ctx
 * @param {SweepIo} io
 */
// eslint-disable-next-line complexity -- A11-804's one hook (the walks have met) is the 16th branch of a walk loop that was at the limit; moving the check out would separate it from the step that heard the phrase
export async function sweepInDirection(cmd: object, { label, out, seenKeys, onItem, deadline, trips, ended, maxSteps, onHeard, onUnheard, stepsTaken = 0, place }: SweepContext, io: SweepIo) {
  // Movement is decided by "did NVDA say anything NEW?", never by "did lastSpokenPhrase change?".
  //
  // The old test was unsound in the one case that matters. When a quick-nav jump does not move and
  // NVDA says nothing at all, `lastSpokenPhrase` keeps returning an OLDER phrase -- and because that
  // phrase was compared against a seed carried over from the previous sweep, it differed, passed
  // every guard, and was recorded as an element that does not exist. That produced a phantom
  // landmark on a page where NVDA's own Elements List reports "1 of 1", and the phantom changed the
  // evidence text enough to flip a conformant page's score across a threshold.
  //
  // A log delta cannot be fooled by history: a stale phrase is, by definition, not in it. Note the
  // asymmetry that makes this the right test -- silence is unambiguous evidence of not moving, while
  // an unchanged phrase is ambiguous between "did not move" and "moved to something announced the
  // same way".
  //
  // `prev` still guards genuine repetition, but starts EMPTY: seeding it across sweeps is what made
  // a stale phrase look like news.
  let prev = "";
  // Threaded through so the repeat threshold is CONSECUTIVE. Resetting it on every step would make three-in-a-
  // row unreachable and restore the one-repeat behaviour this replaced.
  let repeats = 0;
  let recoveries = 0;
  // Read once, then advance as we go, so this costs the same two round trips per step as the
  // lastSpokenPhrase version it replaces. `trips` therefore stays comparable across the change.
  trips.count += 1;
  let seen = ((await spendTrip(trips, "logMs", () => io.spokenPhraseLog(label))
    .catch(() => [])) || []).length;
  const { limit, endStop } = stepLimit(maxSteps);
  // A11-918: every announcement this walk heard, in order, which is what it reads back through to find its place.
  const heard: string[] = [];
  const keeper = placeKeeper({ cmd, place, heard, label, trips, deadline, ended, limit, io });
  const doubt = rowDoubt({ out, seenKeys, heard, onUnheard, pressed: Boolean(onItem) });
  let sentAt = 0;
  const send = () => { sentAt = Date.now(); return io.perform(cmd, label); };
  for (let i = stepsTaken; i < limit; i++) {
    // Running out of budget and finding nothing more are DIFFERENT observations, and both used to
    // fall through to `stop: "cap"` below -- so a sweep that never got to ask reported the same
    // reason as one that walked the whole page. Measured on a rescaled page (40 links, 40 list
    // items): links came back 27/34/33/26 and lists came back 0 four times out of four, with zero
    // worker faults. A `lists: 0` that actually means "the budget was already spent by the links
    // sweep" is the conflation this project forbids -- absence must never be reported as a finding.
    // #1363 added `leftSite` to this check: the activation this sweep just made took the browser off the page's
    // site. Stop with what was read ON the page -- a throw would lose it -- recorded incomplete rather than done.
    // A11-702: after the budget checks, a key sent while focus is in an editable field is typed into the page. Refuse rather than press.
    const mustStop = await stopBeforeStep({ deadline, ended }, io, label);
    if (mustStop) return { stop: mustStop, steps: i, stopPhrase: prev };
    seen = await rebaselineAfterGuard(io, label, seen);
    if (!doubt.settle(io.consumeStrayMove?.() ?? null, sentAt)) return { stop: "placeLost" as const, steps: i, stopPhrase: prev };
    const readAgain = doubt.resumeAt();
    if (readAgain !== null) { i = readAgain; prev = ""; repeats = 0; keeper.mayStartOver(); }
    // Declared: written in a `try` and again in a conditional, so inference gives up across both.
    let step: import("./capture-pure.ts").SweepStep;
    try {
      trips.count += 2;
      // A11-915: a cancelled key is pressed again within this step, and speech before the repeat is no step's.
      // A11-918: and before the repeat the walk goes back to its place.
      const moved = Boolean(io.consumeMoved?.());
      const pressed = await spendTrip(trips, "performMs", () => pressKey(io, send, async () => {
        const verdict = await readAgainUnlistened(io, label, await keeper.restore());
        seen = await speechLogLength(io, label, seen);
        return verdict;
      }, moved));
      if (!pressed) return { stop: keeper.stopped() ?? gaveUpStop(io), steps: i, stopPhrase: prev };
      const log = (await spendTrip(trips, "logMs", () => io.spokenPhraseLog(label))) || [];
      // Two or more new entries is the only step a live region can have changed: one entry is the element.
      step = sweepStepFromSpeech({ log, seen, prev, repeats, liveTexts: await liveTextsForStep(io, log.length - seen) });
    } catch (error) {
      // Same asymmetry: a round trip that threw is not evidence the page ran out of elements.
      return { stop: "error", steps: i, stopPhrase: prev,
        error: String((error as Error)?.message ?? error) };
    }
    seen = step.seen;
    if (step.stop !== "silent") repeats = step.repeats ?? 0; // silence breaks no run: the late phrase may be the same again
    // Late speech is not the end of the page — see `awaitLateSpeech`.
    if (step.stop === "silent") {
      step = await awaitLateSpeech({ step, prev, repeats, label, trips });
      if (!step.stop) { seen = step.seen; repeats = step.repeats ?? 0; }
    }
    // `prev` is the phrase that ENDED the sweep, and naming it is what makes a leak legible. A sweep
    // reporting `found=0 stop=repeat` says only "nothing"; the same sweep reporting `stopPhrase: "k"` says
    // NVDA was in focus mode and this pipeline typed its own quick-navigation key into the page. That
    // distinction went unmade for 2,122 captures.
    // A `const` alias so `SweepStep`'s discrimination survives the reassignments above.
    const settledStep = step;
    if (settledStep.stop) {
      // A11-1080: NVDA says "no next" from wherever the page put its cursor, so a move since the key's read voids the stop.
      const stop = await doubt.endingAs(io, settledStep.stop);
      if (stop === null) { i -= 1; continue; }
      return { ...("silentRetries" in settledStep && settledStep), stop, steps: i, stopPhrase: prev };
    }
    const phrase = settledStep.phrase;
    prev = phrase;
    // A one- or two-character phrase is NVDA echoing the key we just sent, which is proof that the key
    // went to the page instead of to NVDA -- focus mode. This used to `continue` past it in silence, and
    // that silence is what let this pipeline type its quick-navigation keys into 2,122 captures' pages.
    //
    // Recover rather than assume: each remedy is tried and then TESTED by the next step's phrase, because
    // pressing Escape and hoping is what left apache.org still echoing after the post-activation Escape
    // was added. Escalates once, then gives up loudly -- `focusModeStuck` is the difference between "this
    // page has no links" and "we could not ask".
    if (phrase.length < MIN_CONTROL_NAME_LEN) {
      recoveries += 1;
      if (!(await applyBrowseModeRemedy(recoveries, io.remedyHeld))) {
        return { stop: "focusModeStuck", steps: i, stopPhrase: phrase };
      }
      prev = ""; // the echo is not evidence of position, so it must not count as a repeat
      continue;
    }
    heard.push(phrase);
    const rowsBefore = out.length;
    await collectPhrase(phrase, { out, seenKeys, onItem, trips });
    if (onItem && out.length > rowsBefore) await io.acceptFocus?.(); // A11-1080: a press moved the focus by our own hand
    doubt.read(phrase, out.length > rowsBefore, i);
    // A11-804: the walks have met; the rest of this direction would only re-read the other one.
    const met = onHeard?.(phrase, out.length) ?? false;
    // A11-1080: after this row no key may follow to ask, so the focus is read for it now.
    if ((met || i === limit - 1) && await doubt.willTakeBack(io, sentAt)) { i -= 1; continue; }
    if (met) return { stop: "met", steps: i + 1 };
  }
  // A11-763: a plan's cap below the ceiling is the page's step budget, and it is incomplete: absence among the rows not read is never a finding.
  return { stop: endStop, steps: limit };
}

/** Why a key the walk did not press was given up, when getting the place back did not say. */
const gaveUpStop = (io: SweepIo) => (io.lostToMoves?.() ? "placeLost" as const : "browseModeNotEstablished" as const);

type DoubtContext = {
  out: string[], seenKeys: Set<string>, heard: string[], onUnheard?: () => void,
  /** The walk presses its items (`onItem`): no row is taken back, so no control is pressed twice. */
  pressed: boolean,
};

/**
 * A11-1080: IS THE LAST ROW RIGHT, when the page moved the focus to what is no field? Such a key is not cancelled: it reads the
 * neighbour of what took the focus, or NVDA's words for that element are the last said. So the row is taken back and read
 * again. It is kept when the same one is heard again and the focus moved after its key was sent: the page is then answering
 * the cursor's arrival there. At most `MAX_REPRESSES` times at one row.
 */
function rowDoubt({ out, seenKeys, heard, onUnheard, pressed }: DoubtContext) {
  /** By how many rows had been read before it: what was taken back there, and how many times. */
  const takenBack = new Map<number, { phrase: string, times: number }>();
  let last: { phrase: string, added: boolean, step: number } | null = null;
  let resume: number | null = null;
  /** By how many rows had been read: how many stops were voided there. */
  const voided = new Map<number, number>();

  function takeBack({ phrase, added, step }: NonNullable<typeof last>) {
    heard.pop();
    if (added) { out.pop(); seenKeys.delete(dedupeKey(phrase)); }
    onUnheard?.();
    last = null;
    resume = step;
  }

  /** The move came after the key, and the same row was taken back here before: the row is right. */
  function confirmed(phrase: string, move: FocusMove, sentAt: number) {
    const before = takenBack.get(heard.length - 1);
    return before !== undefined && sameElement(before.phrase, phrase) && move.focusedAt !== null && move.focusedAt >= sentAt;
  }

  /** `false`: this row has been taken back as often as it may be, and is in doubt again. */
  function settle(move: FocusMove | null, sentAt: number): boolean {
    resume = null;
    if (!move || !last || pressed || confirmed(last.phrase, move, sentAt)) return true;
    const times = (takenBack.get(heard.length - 1)?.times ?? 0) + 1;
    if (times > MAX_REPRESSES) return false;
    takenBack.set(heard.length - 1, { phrase: last.phrase, times });
    takeBack(last);
    return true;
  }

  /**
   * A stop heard after the page moved the focus is not the walk's end: `null`, the walk goes back and presses once more.
   * `placeLost` when that has happened here as often as it may: the walk can neither go on nor say it reached the end.
   */
  async function endingAs<T>(io: SweepIo, stop: T): Promise<T | "placeLost" | null> {
    if (!(await io.movedSince?.())) return stop;
    const times = (voided.get(heard.length) ?? 0) + 1;
    if (times > MAX_REPRESSES) return "placeLost";
    voided.set(heard.length, times);
    last = null; // the row before was read ahead of the move
    return null;
  }

  /** A row no key may follow is asked about at once: true when the next turn of the loop will take it back. */
  async function willTakeBack(io: SweepIo, sentAt: number): Promise<boolean> {
    const move = pressed || !last ? null : await io.movedSince?.();
    return Boolean(move && !confirmed(last!.phrase, move, sentAt));
  }

  return {
    settle, endingAs, willTakeBack,
    resumeAt: () => resume,
    read: (phrase: string, added: boolean, step: number) => { last = { phrase, added, step }; },
  };
}

type PlaceKeeperContext = {
  cmd: object, place: PlaceRule | undefined, heard: string[], label: string, trips: Trips,
  deadline: number, ended?: () => boolean, limit: number, io: SweepIo,
};
type BackStep = { verdict: PlaceVerdict, phrase?: undefined } | { verdict?: undefined, phrase: string | null };
type LostStop = "deadline" | "leftSite" | "browseModeNotEstablished" | "placeLost";
type Stop = (why: LostStop) => PlaceVerdict;

/** What NVDA said after an unrecorded step; `phrase: null` is its own "no further one". */
async function heardAfter(seen: number, { label, trips, io }: PlaceKeeperContext, stop: Stop): Promise<BackStep> {
  const log = (await io.spokenPhraseLog(label)) || [];
  let spoken = sweepStepFromSpeech({ log, seen, prev: "", liveTexts: await liveTextsForStep(io, log.length - seen) });
  if (spoken.stop === "silent") spoken = await awaitLateSpeech({ step: spoken, prev: "", repeats: 0, label, trips });
  if (spoken.stop === "exhausted") return { phrase: null };
  if (spoken.stop || spoken.phrase.length < MIN_CONTROL_NAME_LEN) return { verdict: stop("placeLost") };
  return { phrase: spoken.phrase };
}

/** One unrecorded step, guarded and listened to as a sweep's step is. */
async function unrecordedStep(command: object, ctx: PlaceKeeperContext, stop: Stop): Promise<BackStep> {
  const { place, label, trips, io } = ctx;
  const mustStop = sweepMustStop(ctx);
  if (mustStop) return { verdict: stop(mustStop) };
  if (await keyRefused(io, label)) return { verdict: stop("browseModeNotEstablished") };
  if (io.consumeMoved?.()) return { verdict: "moved" };
  io.consumeRebase?.(); // the baseline is read here, after anything the guard said
  const seen = await speechLogLength(io, label, 0);
  const send = () => io.perform(command, label);
  trips.count += 2;
  if (place) place.tally.steps += 1;
  const sent = io.pressOnce ? await io.pressOnce(send) : await send().then(() => "ready" as const);
  if (sent !== "ready") return { verdict: sent === "stop" ? stop("browseModeNotEstablished") : sent };
  return heardAfter(seen, ctx, stop);
}

/** The other direction's command until what it hears proves where the cursor is; null when it cannot. */
async function readAway({ opposite, atEdge, chain, known }: NonNullable<PlaceRule["regain"]> & { chain: string[], known: KnownPath | undefined },
  ctx: PlaceKeeperContext, stop: Stop): Promise<Proof | PlaceVerdict | null> {
  const away: string[] = [];
  while (away.length < ctx.limit) {
    const { verdict, phrase } = await unrecordedStep(opposite, ctx, stop);
    if (verdict) return verdict;
    if (phrase === null) return atEdge ? proveAtEdge(chain, away) : null;
    away.push(phrase);
    const proof = proveOnTheWay(chain, away, known);
    if (proof) return proof;
  }
  return null;
}

/** The walk's own command again, up to the last item read. */
async function readBack(proof: Proof, ctx: PlaceKeeperContext, stop: Stop): Promise<PlaceVerdict> {
  for (let at = 0; at < proof.back.length;) {
    const { verdict, phrase } = await unrecordedStep(ctx.cmd, ctx, stop);
    if (verdict) return verdict;
    const next = phrase === null ? null : stepBack(proof, at, phrase);
    if (next === null) return stop("placeLost");
    at = next;
  }
  return "ready";
}

/**
 * A11-918: gets one walk's place back after the page moved NVDA's cursor. Its keys record nothing. `stopped` says why
 * `restore` answered `stop`.
 */
function placeKeeper(ctx: PlaceKeeperContext) {
  const { place, heard } = ctx;
  let stopped: LostStop | null = null;
  let positioned = false;
  /** By how many items had been read: what led from which field to the last of them when it was last proved. */
  const paths = new Map<number, { path: string[], field: string | null }>();
  const stop: Stop = (why) => { stopped = why; return "stop"; };

  async function regain(rule: NonNullable<PlaceRule["regain"]>, chain: string[]): Promise<PlaceVerdict> {
    const field = ctx.io.lostTo?.() ?? null; // read first: a check on the way back may find another
    const last = paths.get(chain.length);
    const known = last && { path: last.path, sameField: field !== null && field === last.field };
    const proof = await readAway({ ...rule, chain, known }, ctx, stop);
    if (typeof proof === "string") return proof;
    if (!proof) return stop("placeLost");
    if (proof.path) paths.set(chain.length, { path: proof.path, field });
    return readBack(proof, ctx, stop);
  }

  /** With no item to find again, the walk starts over from where it was put, once. */
  async function reposition({ position }: PlaceRule): Promise<PlaceVerdict> {
    if (positioned) return stop("placeLost");
    positioned = true;
    heard.length = 0;
    const verdict = await position();
    return verdict === "stop" ? stop("browseModeNotEstablished") : verdict;
  }

  async function restore(): Promise<PlaceVerdict> {
    if (!place) return "ready";
    const chain = place.regain ? [...place.regain.before, ...heard] : [];
    const verdict = chain.length > 0 ? await regain(place.regain!, chain) : await reposition(place);
    if (verdict === "ready") place.tally.regained += 1;
    return verdict;
  }

  /** A11-1080: a row was taken back, so the walk may be put at its start again; `rowDoubt` bounds how often. */
  const mayStartOver = () => { positioned = false; };

  return { restore, stopped: () => stopped, mayStartOver };
}

/**
 * Why a sweep must stop BEFORE its next step, if it must: the capture's deadline has passed, or (#1363) an
 * activation this sweep made took the browser off the page's site. `null` means take the step.
 *
 * @param {{ deadline: number, ended?: () => boolean }} ctx
 * @returns {"leftSite" | "deadline" | null}
 */
function sweepMustStop({ deadline, ended }: { deadline: number; ended?: () => boolean; }): "leftSite" | "deadline" | null {
  if (ended?.()) return "leftSite";
  return Date.now() > deadline ? "deadline" : null;
}

// Element types a screen-reader user quick-navigates by, beyond the three we already sweep.
// Each one was previously evidence we got only by ACCIDENT -- if the line-by-line read-through
// happened to pass over the element -- which is not the same as having looked:
//
//   graphic  "graphic, Ada Lovelace portrait" vs a bare "graphic". This is 1.1.1, and it is
//            what the image-missing-alt / generic-alt / filename-alt cases are about; they were
//            being judged on whatever the read-through picked up.
//   link     link text OUT OF CONTEXT, which is precisely what 2.4.4/2.4.9 asks about and what
//            a real user sees in NVDA's elements list. "read more" is only a failure when
//            isolated from its paragraph -- so isolating it is the test.
//   list     "list with 4 items" and nesting depth: 1.3.1.
//
// Cheap enough to be on by default: the three existing sweeps cost 1.7s for six directions,
// so each direction is ~0.28s.
const EXTRA_SWEEPS = [
  { key: "graphics", label: "graphic", prev: "moveToPreviousGraphic", next: "moveToNextGraphic" },
  { key: "links", label: "link", prev: "moveToPreviousLink", next: "moveToNextLink" },
  // `anchorFirst` because a list CONTAINS the things swept before it, and quick-nav cannot find the
  // container the caret is standing inside. Measured: a page with one `<ul>` of six links reported
  // `lists: 0` with BOTH directions `exhausted` and both stop phrases empty -- the exact signature of a
  // type that is absent, on a page where it is present. The link sweep ends on the last link, which is
  // inside that `<ul>`, so "previous list" finds none before it and "next list" finds none after it.
  //
  // This is the cost of `9cabfb4`'s "removed a redundant anchor: 15.8s -> 13.4s". The anchor was not
  // redundant -- it was load-bearing for any sweep whose elements nest around an earlier sweep's. Only
  // this one needs it, so the ~3s is paid once rather than before all six.
  { key: "lists", label: "list", prev: "moveToPreviousList", next: "moveToNextList", anchorFirst: true },
  // FRAMES. An embedded document with no accessible name is a dead end a user cannot label, and until now
  // this tool could not see one at all -- `docs/screenreader-coverage.md` listed it as a gap and noted the
  // corpus has no iframe either, so it was invisible to every gate as well as to every capture.
  //
  // `anchorFirst` for the reason the `lists` comment gives above, applied one container further out: a
  // frame CONTAINS the things swept before it, and quick navigation cannot find the container the caret is
  // standing inside. The link and list sweeps both end somewhere that may be inside a frame, so without
  // the anchor "next frame" finds none after it and "previous frame" none before it -- the exact signature
  // of a page with no frames, on a page that has one. It costs ~3s, which is the same ~3s `lists` pays and
  // for the same reason.
  { key: "frames", label: "frame", prev: "moveToPreviousFrame", next: "moveToNextFrame", anchorFirst: true },
];

/** @param keys which of `EXTRA_SWEEPS` to run, in this order; each takes its own share of the sweep budget as it starts. */
async function sweepExtraTypes(ctx: Omit<SweepContext, "out" | "seenKeys" | "deadline" | "budgetEnd" | "maxSteps" | "overrun"> & { budget: ReturnType<typeof sweepBudget>; plan?: { caps: Record<SweepLabel, number>; overrun: string[]; census: SweepCensus | null } }, keys: readonly string[]) {
  // Indexed by the sweep's own key names, which is what `EXTRA_SWEEPS` holds -- guidepup types
  // `keyboardCommands` as a 160-key literal, so a dynamic lookup needs to say it is one.
  const K = (nvda.keyboardCommands as Record<string, Untyped>);
  const { budget, plan, ...rest } = ctx;
  const found: Record<string, string[]> = {};
  for (const key of keys) {
    const sweep = EXTRA_SWEEPS.find((candidate) => candidate.key === key);
    if (!sweep) throw new Error(`sweepExtraTypes: no sweep named ${key}`);
    const { label, prev, next } = sweep;
    // The share is taken BEFORE the anchor, so the ~3s an anchor costs is charged to the type that needs it.
    const deadline = budget.take(label);
    // See EXTRA_SWEEPS: only a sweep whose elements can CONTAIN an earlier sweep's pays for the anchor.
    const anchorFirst = "anchorFirst" in sweep && sweep.anchorFirst ? () => anchorToTop(housekeepingHold(`sweep:${label}`, rest.diag).shouldHold) : undefined;
    await anchorFirst?.();
    found[key] = await collectByType({ prev: K[prev], next: K[next] },
      { ...rest, restart: anchorFirst, deadline, budgetEnd: budget.end, label, observedAs: key, onItem: null, ...(plan ? { maxSteps: plan.caps[label as SweepLabel], overrun: plan.overrun, ...censusOfType(label as SweepLabel, plan.census) } : {}) });
  }
  return found;
}

// How far to walk a table. Enough to cross a header row and enter the data below it, which is
// where header association shows up; not so far that a wide table dominates the capture.
const MAX_TABLE_STEPS = 6;

// Table navigation must not read the speech log until NVDA has finished talking. Without that wait,
// nine captures of the SAME page returned 4, 4, 1, 4, 2, 3, 0 and one error's worth of cells --
// evidence that varied purely with timing, which is indistinguishable from a page that differs.
// Quick-nav sweeps tolerate less waiting because each jump is slower; a Ctrl+Alt+Arrow inside an
// already-rendered grid returns faster than NVDA updates its log. This used to be a fixed 500ms;
// `waitForSpeechQuiet` waits for the actual condition, which matters most in the tail where a fixed
// wait expires early and a truncated walk is recorded as a page with fewer cells.

// NVDA's own words for "there is no cell here". Shared, because only walkTable checked for them and
// enterFirstCell did not -- so a table walked from its caption recorded "Edge of table" AS A CELL and
// the evidence contained a boundary message dressed up as content. Measured: tableCells[1] was
// "Edge of table" on a 2x3 table.
const TABLE_BOUNDARY = /\bedge of table\b|\bnot in a table\b/i;

// One dud step is tolerated before giving up. Guidepup's own description is "WHEN WITHIN A
// TABLE, moves the system caret to the next column" -- and jumping to a table with T lands on
// its caption, which is not within the grid. So the first Ctrl+Alt+Arrow announces nothing and
// a walk that stopped at the first unchanged phrase collected only the table's entry line.
// Measured: tableCells was 1 on a 2x3 table before this.
// Three, not two, because silence now counts as a miss and a slow speech log can swallow one
// step without the walk being over.
const MAX_TABLE_MISSES = 3;

// What NVDA said in response to one keystroke, as a DELTA of the spoken-phrase log.
//
// This replaces reading lastSpokenPhrase, and it is the fix for the defect that made tableCells
// unusable: 18 captures of one unchanged page returned 4, 2, 4, 4, 1, 4, 4 cells. "What was last
// said" is a single sample of a moving target -- if the announcement had not landed yet the read
// returned the PREVIOUS phrase (indistinguishable from "did not move") or nothing (which the walk
// took for the end of the table). Priming, silence tolerance and a 500 ms settle each helped and
// none of them fixed it, because all three were compensating for the wrong read.
//
// A delta cannot miss a late announcement: whatever arrived during the settle is in the log, and
// an empty delta means NVDA genuinely said nothing. Same idiom as activateAndCaptureDelta, which
// exists because a live-region status can be followed by a focus move that overwrites
// lastSpokenPhrase.
/** @param {() => Promise<unknown>} step @param {string} label */
async function speechDelta(step: () => Promise<unknown>, label: string) {
  const before = ((await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, label).catch(() => [])) || []).length;
  await withTimeout(step(), NAV_TIMEOUT_MS, label);
  // `waitForAnnouncement`, NOT `waitForSpeechQuiet`, and the difference cost a table cell.
  //
  // `waitForSpeechQuiet` waits for the log to stop CHANGING. Here speech has usually not started yet --
  // a Ctrl+Alt+Arrow inside an already-rendered grid returns faster than NVDA updates its log -- so an
  // unchanged log satisfied "quiet" immediately, the delta came back empty, and the walk read that as a
  // missing cell. `evidence:check` caught it as `tableCells: 5 -> 4` on both variants of
  // `table-unassociated-headers`; a condition has to be SUFFICIENT, not merely true.
  //
  // `waitForAnnouncement` waits for the log to GROW first, treats never growing as a genuine silence
  // (which is a finding here, not a failure), and only then waits for it to settle.
  const log = await waitForAnnouncement(before, label);
  // Joined rather than reduced to one entry: a cell whose announcement arrives as two utterances
  // is still one cell, and dropping either half would be losing evidence.
  return log.slice(before).map((phrase: unknown) => String(phrase).trim()).filter(Boolean).join(", ");
}

// Walk one direction inside a table, appending each newly announced cell.
/**
 * @param {() => Promise<unknown>} step
 * @param {{ out: string[], deadline: number, label: string, trace: string[] }} ctx
 */
async function walkTable(step: () => Promise<unknown>, { out, deadline, label, trace, errors }: { out: string[]; deadline: number; label: string; trace: string[]; errors: TableError[]; }) {
  let misses = 0;
  for (let i = 0; i < MAX_TABLE_STEPS; i += 1) {
    if (Date.now() > deadline) break;
    let phrase;
    try {
      phrase = await speechDelta(step, label);
    } catch (e) { trace.push(`${label} threw ${errMsg(e)}`); errors.push({ walk: label, step: i, message: errMsg(e) }); break; }
    trace.push(`${label}[${i}] ${phrase.slice(0, 60) || "(silence)"}`);
    // Only NVDA's own boundary wording ends the walk.
    if (TABLE_BOUNDARY.test(phrase)) break;
    // Silence is still retried rather than treated as the end -- but with a delta it now means
    // NVDA really said nothing, not that the read was early. There is no "unchanged phrase" case
    // any more: a delta is new speech by construction.
    if (!phrase) {
      misses += 1;
      if (misses >= MAX_TABLE_MISSES) break;
      continue;
    }
    misses = 0;
    if (!out.includes(phrase)) out.push(phrase);
  }
}

// Navigate a table CELL BY CELL, which is the only way to see whether headers are associated.
//
// A properly marked-up table announces the header as you enter each cell -- "Price, £4.99" --
// while a layout table or one with unassociated <td> headers gives you coordinates only:
// "row 3, column 2, £4.99". The dataset already has a POSITION_ONLY_CELL signal looking for
// exactly that, but nothing was ever driving the cell navigation that produces it: the
// row/column text in existing captures is incidental, from the read-through crossing a table.
//
// Both directions are tried before giving up, because the cursor sits at the END of the
// document after the structural sweeps -- "next table" from there finds nothing on a page
// whose only table is above. Cheaper than a ~3s anchorToTop.
/** @param {{ deadline: number, diag: Diag }} ctx */
async function probeTableCells({ deadline, diag }: { deadline: number; diag: Diag; }): Promise<{ cells: string[]; failed?: ProbeFailure }> {
  const K = nvda.keyboardCommands;
  const cells = [];
  const trace: string[] = [];
  let note = null;
  const errors: TableError[] = [];
  // Whether the walk has no cell to show: an error on the way in then left the work undone, one after it did not.
  let inside = false;
  try {
    const entry = await enterFirstTable(K, errors);
    if (!entry) note = "no table on the page";
    else {
      cells.push(entry);
      const first = await enterFirstCell(K, { trace, errors });
      if (!first) note = "table found but no navigable cell";
      else {
        inside = true;
        cells.push(first);
        await walkTable(() => nvda.perform(K.moveToNextColumn), { out: cells, deadline, label: "col", trace, errors });
        await walkTable(() => nvda.perform(K.moveToNextRow), { out: cells, deadline, label: "row", trace, errors });
      }
    }
  } catch (e) {
    note = errMsg(e);
    errors.push({ walk: "table", step: 0, message: errMsg(e) });
  }
  const [error] = errors;
  diag.mark("tableCells", { found: cells.length, note, trace, ...(error ? { error: { step: error.step, message: error.message } } : {}) });
  // A walk that stopped on an error left cells unread; an error on the way in counts only where no cell was reached.
  const stopped = errors.find(({ walk }) => inside ? walk === "col" || walk === "row" : true);
  return { cells, ...(stopped ? { failed: { step: `the table walk (${stopped.walk})`, message: stopped.message } } : {}) };
}

type TableError = { walk: string; step: number; message: string };

// Get the caret INTO the grid.
//
// Jumping to a table with T lands on its <caption>, which is inside the table element but
// outside the grid, and NVDA answers every Ctrl+Alt+Arrow from there with "Not in a table
// cell". Measured before this existed: tableCells held only the table's summary line and read
// IDENTICALLY on the good and bad pages -- a probe that could not discriminate, which is worse
// than no probe because it looks like evidence.
//
// So: attempt a cell move, and if NVDA says we are not in a cell, step the browse-mode caret
// down one line and try again. Both keystroke routes were checked first -- perform(command) and
// press("Control+Alt+ArrowDown") returned the same message, so delivery was never the problem.
const MAX_CELL_PRIMES = 3;

/** @param {Record<string, any>} K @param {{ trace: string[] }} ctx */
async function enterFirstCell(K: Record<string, Untyped>, { trace, errors }: { trace: string[]; errors: TableError[]; }) {
  for (let i = 0; i < MAX_CELL_PRIMES; i += 1) {
    const phrase = await speechDelta(() => nvda.perform(K.moveToNextRow), "prime")
      .catch((e) => { errors.push({ walk: "prime", step: i, message: errMsg(e) }); return ""; });
    trace.push(`prime[${i}] ${phrase.slice(0, 60) || "(silence)"}`);
    // A boundary message is not a cell. Returning one made the first "cell" in the evidence a
    // message about there being no cell.
    if (phrase && !TABLE_BOUNDARY.test(phrase)) return phrase;
    await withTimeout(nvda.press("ArrowDown"), NAV_TIMEOUT_MS, "prime")
      .catch((e) => { errors.push({ walk: "prime", step: i, message: errMsg(e) }); });
  }
  return "";
}

// Land on a table in either direction; "" when the page has none.
/** @param {Record<string, any>} K */
async function enterFirstTable(K: Record<string, Untyped>, errors: TableError[]) {
  for (const [step, cmd] of [K.moveToNextTable, K.moveToPreviousTable].entries()) {
    const failed = (e: unknown) => { errors.push({ walk: "table", step, message: errMsg(e) }); return ""; };
    await withTimeout(nvda.perform(cmd), NAV_TIMEOUT_MS, "table").catch(failed);
    const phrase = ((await withTimeout(nvda.lastSpokenPhrase(), QUERY_TIMEOUT_MS, "table").catch(failed)) || "").trim();
    if (phrase && !/\bno (next|previous) table\b/i.test(phrase)) return phrase;
  }
  return "";
}

// What a KEYBOARD user meets, in order, by pressing Tab.
//
// Everything else here runs in browse mode, where NVDA's quick-nav reaches elements by reading
// the accessibility tree. Tab is a different question: it follows the real focus order. An
// element can be perfectly announced in browse mode and be unreachable by keyboard, and a
// focus trap is invisible to every other probe we have. That covers 2.1.2 (No Keyboard Trap),
// 2.4.3 (Focus Order) and skip links (2.4.1).
//
// OPT-IN, because it is the expensive probe: a press plus a focus report is ~2s per stop, so
// twelve stops roughly doubles a 13s capture. The cheap sweeps above are on by default; this
// one is requested per case.
// A SAFETY NET, not the normal terminus. It was 12, which is a number the corpus never notices and real
// pages always hit: measured 2026-08-24 over 77 real pages, the focus probe truncated on 77 of them, and
// overall coverage was 924 tab stops probed against 6,887 focusable elements -- 13.4%. Coverage is
// cap/N, so it FALLS as pages grow: 3.8% on the largest (gov.wales, 312 focusable).
//
// The cost of that was not noise, it was four criteria going undetermined on every real site. A
// truncated focus order makes 2.1.1, 2.1.2, 2.4.1 and 2.4.3 `cantTell` rather than `passed`, which is
// correct -- content past the cap was never examined -- and those four are precisely the criteria this
// project exists to reach. No corpus page has more than 22 focusable elements and 98% have 12 or fewer,
// so every corpus gate was blind to it by construction. ADR 0019's thesis again.
// MAX_TAB_STOPS and TRAP_REPEATS live in tab-walk.ts, with the rest of the walk's decisions.

// The tab order is a CYCLE: past the last control, Tab returns to the first. So a complete pass is
// DETECTABLE, and detecting it is what makes the cap a fallback rather than the usual answer.
//
// Confirmed over several stops rather than one, because a single phrase is ambiguous between "we wrapped"
// and "this control announces exactly like the first one" -- four identical avatar links already cost
// this project a sweep that reported 5 graphics of 66. Requiring the first N to recur IN ORDER makes a
// coincidence vanishingly unlikely without needing to know anything about the page.

// The probe must not eat the capture, and the capture must not eat the probe (A11-710). The walk's length is decided by the page and by
// `MAX_TAB_STOPS`; the clock is only a safety limit (`walkLimitAt`) that fails the capture. The time the walk needs is held back from the
// structure sweeps (`FOCUS_WALK_RESERVE_MS`, `preWalkDeadlines`), so it starts with time to spare.

/**
 * The order the two position-dependent probes run in, so a gate can permute them.
 *
 * `capture-core.ts` carried "ORDER IS LOAD-BEARING from here down" as a constraint to respect. Continuous
 * Delivery names order-dependence as "a major cause of hard-to-track bugs" and prescribes the opposite —
 * atomic steps whose order does not matter, from a known starting point. This option is how that claim gets
 * TESTED rather than asserted: `gate:probe-order` captures a page under two orders and requires the evidence
 * to match.
 *
 * It is expected to FAIL when first run. The sweep walks the document with quick-nav; the focus walk
 * re-anchors and leaves NVDA in focus mode. Whether one disturbs the other has never been measured, and four
 * withdrawn 2.1.2 rules plus a 2.1.1 false positive all came from comparing measurements taken in different
 * states of the page.
 *
 * `default` is the sequence that has always run, so every cached capture stays valid and this ships without
 * a recapture.
 *
 * @param {string | undefined} requested
 * @returns {("sweep" | "focus")[]}
 */
function probeSequence(requested: string | undefined): ("sweep" | "focus")[] {
  // A NAME from a fixed set, never a caller-supplied list: an arbitrary sequence could run a probe twice or
  // omit one, and the evidence would then differ for a reason that is not the thing under test.
  if (requested === "focus-first") return ["focus", "sweep"];
  return ["sweep", "focus"];
}

/**
 * `probeFocusOrder`, bracketed by the F55 focus-event log — installed immediately before, collected
 * immediately after, whether or not the probe threw.
 *
 * F55 — "using script to remove focus when focus is received" (2.1.1, 2.4.7, 2.4.13 and 3.2.1 all named
 * together in W3C's own listing) — produces a tab-stop list identical to a control that was never
 * focusable, and `probeFocusOrder` is the ONLY probe that moves real focus, so it is the only window in
 * which the DOM's own `focusin`/`focusout` pair can catch it. Bracketing ONLY this probe, rather than the
 * whole capture, bounds how long a page-injected listener runs to the one thing its evidence needs: real
 * Tab presses happening. See `installFocusEventLog`'s comment for the rest of the reasoning.
 *
 * A separate function rather than inlined in `runFocus`, which the extra try/finally pushed over this
 * repo's complexity gate — the same reason `probeFocusOrder` itself is not inlined there.
 *
 * @param {{ deadline: number, diag: Diag, controlsOnPage: number, probeFocus: boolean,
 *           leftOpen: string[] | undefined }} ctx
 */
async function probeFocusOrderWithEventLog({ deadline, abandonsAtMs, diag, controlsOnPage, probeFocus, leftOpen, prepare }: { deadline: number; abandonsAtMs?: number | undefined; diag: Diag; controlsOnPage: number; probeFocus: boolean; leftOpen: string[] | undefined; prepare: () => Promise<unknown>; }) {
  const noWalk = { focusOrder: [], focusEvents: null, emptyReason: undefined, beganInside: undefined, leftPage: false, notWalked: undefined, failed: undefined };
  if (!probeFocus) return noWalk;
  // A11-762: a page the probes before the walk changed is loaded again, so the walk starts from the page as it loaded.
  const walkStartReload = await reloadBeforeWalk(tabbableAtLoadFrom(diag), walkStartReloadSeams(diag, prepare));
  diag.mark("walkStartReload", walkStartReload);
  // A11-943: a walk of an empty page would read as a page with nothing to Tab to.
  if (walkStartReload.stayedEmpty) return { ...noWalk, notWalked: walkStartReload.error ?? undefined };
  const install = await installFocusEventLog();
  try {
    const { stops: focusOrder, emptyReason, beganInside, leftPage, failed } = await probeFocusOrder({
      deadline, abandonsAtMs, diag, controlsOnPage, walkStartReload,
      // A panel a probe left open is closed by the reload, so the walk did not cover it.
      leftOpen: walkStartReload.reloaded ? undefined : leftOpen,
    });
    return { focusOrder, focusEvents: await finishFocusEventLog({ diag, install }), emptyReason, beganInside, leftPage, notWalked: undefined, failed };
  } catch (error) {
    // The probe threw. Its own caller decides whether that fails the capture; this must still tear the
    // listener down and report what it saw before rethrowing, for the identical reason `captureWithNvda`'s
    // `finally` clears `setExpectedPageUrl` unconditionally -- a listener left attached because a LATER
    // step threw is a persistent side effect outliving the capture that hit it.
    await finishFocusEventLog({ diag, install });
    throw error;
  }
}

// Kept equal to `capture-pure.ts`'s `FOCUS_EVENT_LOG_LIMIT` (raised 50 -> 300 on 2026-09-06, see that
// file's comment) so the diagnostic mark a human reads and the log a rule actually decides from never
// silently disagree about how much of a busy page's focus activity is visible.
const FOCUS_EVENT_LOG_DIAGNOSTIC_LIMIT = 300;

/**
 * Read the focus-event log, tear the listener down, mark what happened, and decide F55 from it — the
 * second half of `probeFocusOrderWithEventLog`, split out only because that function needs to call it from
 * both its success path and its catch, and a `try`/`finally` cannot also report a `throw`'s own error into
 * the same mark cleanly.
 *
 * `installTargetUrl`/`collectTargetUrl`/`expectedUrl` and the bounded `events` array were added
 * 2026-09-05, diagnosing the mechanism's first real capture: `installTargetMatch: "fallback"` on BOTH
 * variants of `focus-removed-on-receipt-coupon`, on synthetic pages whose path should match trivially. A
 * mark that says ONLY "fallback" cannot tell "the listener landed on an unrelated document" from "it
 * landed on the right one anyway, for a reason `sameDocument` does not yet account for" -- two causes
 * needing opposite fixes. `events` reported as a bare count previously; this file's own oldest lesson is
 * that a count is where an investigation stops, and it did: `events: 24` could not say whether the coupon
 * field's own focusin/focusout ever appeared in the log at all.
 *
 * @param {{ diag: Diag, install: { installed: boolean, targetMatch: string | null, targetUrl?: string,
 *           expectedUrl?: string | null, error?: string, already?: boolean } }} ctx
 */
async function finishFocusEventLog({ diag, install }: {
        diag: Diag; install: {
            installed: boolean; targetMatch: string | null; targetUrl?: string;
            expectedUrl?: string | null; error?: string; already?: boolean;
        };
    }) {
  const collected = await collectFocusEventLog();
  diag.mark("focusEventLog", focusEventLogMark(install, collected));
  return focusEventVerdict(collected);
}

/**
 * The install-side half of the mark, split out purely to keep `focusEventLogMark`'s complexity under gate.
 * @param {{ installed?: boolean, targetMatch?: string | null, targetUrl?: string,
 *           expectedUrl?: string | null, error?: string }} install
 */
function focusEventLogInstallFields(install: {
        installed?: boolean; targetMatch?: string | null; targetUrl?: string;
        expectedUrl?: string | null; error?: string;
    }) {
  return {
    installed: install?.installed ?? false,
    installTargetMatch: install?.targetMatch ?? null,
    installTargetUrl: install?.targetUrl ?? null,
    installError: install?.error ?? null,
  };
}

/**
 * The collect-side half, same reason.
 * @param {{ targetMatch?: string | null, targetUrl?: string, candidates?: number,
 *           events?: Array<{type: string, id: number, name: string, atMs: number}> | null,
 *           expectedUrl?: string | null, error?: string }} collected
 */
function focusEventLogCollectFields(collected: {
        targetMatch?: string | null; targetUrl?: string; candidates?: number;
        events?: Array<{ type: string; id: number; name: string; atMs: number; }> | null;
        expectedUrl?: string | null; error?: string;
    }) {
  return {
    collectTargetMatch: collected.targetMatch,
    collectTargetUrl: collected.targetUrl ?? null,
    // `candidates` alongside the match status it qualifies -- a bare "fallback" cannot tell "the only page
    // open" from "one of several, chosen by default", and `focusEventVerdict` is what actually acts on it.
    collectCandidates: collected.candidates ?? null,
    eventCount: collected.events?.length ?? null,
    events: collected.events?.slice(0, FOCUS_EVENT_LOG_DIAGNOSTIC_LIMIT) ?? null,
    collectError: collected.error ?? null,
  };
}

/**
 * Split out of `finishFocusEventLog` purely to keep that function's complexity under the repo's gate.
 * @param {Parameters<typeof focusEventLogInstallFields>[0]} install
 * @param {Parameters<typeof focusEventLogCollectFields>[0]} collected
 */
function focusEventLogMark(install: Parameters<typeof focusEventLogInstallFields>[0], collected: Parameters<typeof focusEventLogCollectFields>[0]) {
  return {
    ...focusEventLogInstallFields(install),
    ...focusEventLogCollectFields(collected),
    expectedUrl: install?.expectedUrl ?? collected.expectedUrl ?? null,
  };
}

/** One Tab, then what NVDA said and where focus sits, folded into the walk by `nextWalkStep`. */
async function pressTabAndObserve(state: ReturnType<typeof newWalkState>, scroll: ScrollSettleTally, swallowed: string[]) {
  stopIfAbandoned(state);
  await withTimeout(nvda.press("Tab"), NAV_TIMEOUT_MS, "tab").catch((e) => { swallowed.push(errMsg(e)); });
  // A11-667: NVDA is asked only once the page has stopped scrolling the focused control into view, so
  // `off screen` is not a race.
  recordScrollSettle(scroll, await waitForScrollToSettle());
  stopIfAbandoned(state);
  // A11-726: a stop NVDA does not answer within the read's timeout is recorded as unread with its reason and the walk goes on, never a lost
  // capture. No retry here: the read already waited NAV_TIMEOUT_MS, and the next Tab's read is the retry.
  const spoken = await readFocusOrUnread(() => reportFocusedControl(), { attempts: 1 });
  const phrase = spoken.phrase ?? "";
  // One re-read before the page is called unreachable: a single socket that would not open is not a lost browser.
  let read = await focusedElementIdentity();
  if (!read.pageAnswered) read = await focusedElementIdentity();
  const { inPage, identity, pageAnswered } = read;
  return { ...nextWalkStep(state, { phrase, unread: spoken.unread, inPage, identity, pageAnswered }), phrase, unread: spoken.unread !== null };
}

/**
 * One walk of the tab order from the document start (`runTabWalk`, tab-walk.ts, which holds the endings and the tests). This is
 * the live wiring: the presses, the CDP reads and the clock. The walk ends on the page or at `MAX_TAB_STOPS`, never on the clock
 * (A11-710): reaching `limitAt`, or a press that does not answer (A11-1071), throws `FOCUS_WALK_DEADLINE`.
 *
 * The FIRST Tab is asserted to land inside the page. When it does not, the window may simply not be in front:
 * bring it forward, reset once more and Tab again before calling the page's start unreachable.
 *
 * `press` is one Tab of this walk. `confirmStart` is given for a walk after a reload alone (A11-1220).
 */
async function walkTabOrder(limitAt: number, press: WalkSeams["press"], confirmStart: StartSeams | undefined) {
  const lastIdentity = (state: ReturnType<typeof newWalkState>) => state.identities[state.identities.length - 1] ?? null;
  return runTabWalk({
    press,
    now: Date.now,
    startAtDocument: async () => {
      const reset = await resetFocusToDocumentStart();
      return { reset, heldBefore: reset.heldBefore ?? null, heldAfter: reset.heldAfter ?? null };
    },
    restartAtDocumentStart: async () => { await bringPageToFront(); await resetFocusToDocumentStart(); },
    // A11-698: after the FIRST stop only, where did the walk begin: inside the open modal dialog, or not?
    firstStopRead: focusIsInsideOpenDialog,
    confirmLeftPage: (state) => readLeftPageEvidence(lastIdentity(state)),
    retryFromLastStop: async (state) => {
      await bringPageToFront();
      // A retry the walk gave up on while the window came forward must not move focus in a browser that may be the next capture's.
      stopIfAbandoned(state);
      await refocusStop(lastIdentity(state));
      return press(state);
    },
    ...(confirmStart && { confirmStart }),
  }, limitAt);
}

/** The `focusReset` record of the walk's final reset: what it achieved and where the start was put. One shape when the walk made no press. */
function walkStartRecord(start: DocumentStart | null) {
  const reset = (start?.reset ?? { blurred: null, targetMatch: null, candidates: undefined }) as Parameters<typeof focusResetOutcome>[0] & { scope?: string | null };
  return {
    focusReset: { ...focusResetOutcome(reset), scope: reset.scope ?? null },
    startedFromAtWalk: start?.heldAfter ?? null, heldAtWalk: start?.heldBefore ?? null,
  };
}

/** A11-698: the `focusOrder` record of the dialog open at the walk's start; one shape whether or not the read worked. */
function dialogAtStartRecord(openAtStart: { open: boolean; name: string | null } | null, walkBeganInside: boolean | null) {
  return {
    open: openAtStart?.open ?? null, name: openAtStart?.name ?? null,
    walkBeganInside: openAtStart?.open ? walkBeganInside : null,
  };
}

/** Throws what `walkRefusal` decided, as a coded fault the worker retries once if the hard timeout allows; nothing when the walk stands. */
function throwWalkRefusal(refusal: ReturnType<typeof walkRefusal>) {
  if (refusal) throw captureFault(refusal.code, refusal.message);
}

/**
 * The walk and its record, from `deadline`, `diag`, `controlsOnPage` and `leftOpen`. After a load of the same address NVDA puts its cursor back
 * where it was and its Tab goes on from there, so a walk after a reload confirms its start (A11-1220). A walk that failed keys and did not get
 * round the page, or that may have begun mid-page, is not a reading of its tab order and is returned `failed`.
 */
async function probeFocusOrder({ deadline, abandonsAtMs, diag, controlsOnPage, leftOpen, walkStartReload }: { deadline: number; abandonsAtMs?: number | undefined; diag: Diag; controlsOnPage: number; leftOpen: string[] | undefined; walkStartReload: WalkStartReload; }) {
  await anchorToTop(housekeepingHold("focusOrder", diag).shouldHold);
  // WHERE DID THIS WALK START FROM? — architecture-audit.md §43, and `probe-side-effects.md`'s finding
  // that this probe has the identical exposure `probeFocusReveal` was fixed for.
  //
  // `anchorToTop` resets the CARET and NVDA's mode; it has never reset DOM FOCUS, and Tab moves focus
  // RELATIVE to whatever `document.activeElement` currently is. This is the channel 2.1.1, 2.1.2, 2.4.1
  // and 2.4.3 all read, so a walk that starts mid-ring rather than at the page's true first tab stop
  // rotates `stops` relative to reading order without any count moving — the exact shape that already
  // cost this project a false 2.4.3 finding once, from a different cause. `startedFrom` records what
  // was inherited; `resetFocusToDocumentStart` (browser-session.ts) then blurs it, bracketing the
  // resulting `focusout` out of the focus-event log the same way `probeFocusReveal` already does, so
  // this probe's own bookkeeping cannot manufacture the F55 finding `probeFocusOrderWithEventLog` exists
  // to detect a page ACTUALLY doing.
  // A11-726: the other uncaught NVDA read before the walk; a failed read is recorded, never a lost capture.
  const startedFromRead = await readFocusOrUnread(() => reportFocusedControl(), { attempts: 2 });
  const startedFrom = startedFromRead.phrase;
  const startedFromUnread = startedFromRead.unread;
  // WHICH DOCUMENT IS ABOUT TO BE WALKED -- #863, and it is the whole finding. Four of eight calendly
  // captures walked `accounts.google.com/v3/signin/identifier`, because the form probe activates
  // "Continue with Google" and this probe runs afterwards. Their walks read `cycled` at 14 stops; the four
  // that stayed on calendly read `truncated` at 69-90. Same requested URL, same build, ten minutes apart,
  // and the split is 4/4 on which document was under the walk rather than anything about the probe.
  //
  // The census cannot say so: #699 moved it to t~0, so it correctly reports `targetMatch: matched` for
  // calendly while this walk is on Google. Every mark is truthful about its own moment. `pageState(focus)`
  // (#758) already fingerprints this, but it is a SEPARATE mark joined to this one only by ordering --
  // and 2.1.1, 2.1.2, 2.4.1, 2.4.3 and 2.1.4 all read `focusOrder` as evidence about the requested page.
  const walkedUrl = await currentPageUrl().catch(() => null);
  const walkStartedAt = Date.now();
  const limitAt = walkLimitAt(walkStartedAt, deadline, abandonsAtMs);
  // An empty walk is retried ONCE from a fresh reset (A11-666). A second empty walk is a fact about the page
  // or the read, and the record says which (`emptyReason`).
  // The page is calmed again right before the walk: a probe before it may have opened something that animates.
  const calmed = await calmPage();
  diag.mark("pageCalmed", { phase: "before-tab-walk", ...calmed, incomplete: calmingIncomplete(calmed) });
  // A11-692: a page target that cannot be reached means NVDA would read another window. Refuse before walking.
  throwWalkRefusal(walkRefusal({ end: null, calmingError: calmed.error, stops: 0, lastPhrase: null }));
  // A11-698: read before the first Tab, so a dialog that opens or closes mid-walk cannot rewrite where it began.
  const openAtStart = await readOpenDialog();
  const scrollSettle = newScrollSettleTally();
  // A11-710: the page's tab-stop count at the walk's start, so two passes that differ in length can be told apart by cause:
  // a different count is page state, an equal count with different lengths is the walk.
  const tabbableAtStart = await tabbableCount();
  const swallowed: string[] = []; // A11-1122: Tab presses that failed, which the walk goes on past
  const newStartSeams = () => (walkStartReload.reloaded ? startSeams(diag, swallowed) : undefined);
  const walkOrFault = async () => {
    try { return await walkTabOrder(limitAt, (state) => pressTabAndObserve(state, scrollSettle, swallowed), newStartSeams()); } catch (error) {
      diag.mark("focusWalkFault", { code: (error as { code?: string }).code ?? null, tabbableAtStart, walkMs: Date.now() - walkStartedAt, walkedUrl });
      throw error;
    }
  };
  // The walk resets focus to the document itself, immediately before its first Tab (A11-724), so a retry needs no reset of its own.
  let walk = await walkOrFault();
  let emptyRetried = false;
  if (walk.stops.length === 0 && walk.stop !== "browser-lost") {
    emptyRetried = true;
    walk = await walkOrFault();
  }
  const { stops, state, stop, leftPageBy, startCheck, walkBeganInside, leftPage } = walk;
  // A11-743: when each Tab was sent, so a dialog the page opened is placed at a step (`dialogEvents`). The last walk's, which is the one recorded.
  diag.mark("walkPresses", { pressTimes: walk.pressTimes, walkEndedAtMs: walk.walkEndedAtMs, rejectedPresses: walk.rejectedPresses });
  // The reset the first Tab followed: A11-698's `scope` (the document, always), and who held focus when it ran and after it (A11-724).
  const { focusReset, startedFromAtWalk, heldAtWalk } = walkStartRecord(walk.documentStart);
  // A11-698: whether the first Tab landed inside the dialog that was open when the walk started.
  const dialogAtStart = dialogAtStartRecord(openAtStart, walkBeganInside);
  // Always present, so a reader never has to tell "absent" from "none" (A11-726).
  const unreadFields = { unread: state.unread, unreadCount: state.unread.length };
  const lost = walkRefusal({ end: stop, calmingError: null, stops: stops.length, lastPhrase: walk.lastPhrase });
  // Inline, so `stop` narrows: a lost walk never reaches the marks below.
  if (stop === "browser-lost") {
    // The record of how far the walk got is the evidence a twice-failed capture needs: the walk's marks are not reached.
    diag.mark("focusOrder", {
      stops: stops.length, stop, startCheck, startConfirmed: walk.startConfirmed, walkedUrl, scrollSettle, startedFrom, startedFromUnread, ...unreadFields, startedFromAtWalk, heldAtWalk, focusReset, dialogAtStart,
      tabbableAtStart, walkStartReload, walkMs: Date.now() - walkStartedAt, ...(leftPage ? { leftPageFocus: leftPage.focus, tabbableAfter: leftPage.tabbableAfter, leftPageRecovered: leftPage.recovered, leftPageEarly: leftPage.early } : {}),
    });
    throw captureFault(lost!.code, lost!.message);
  }
  const walkMs = Date.now() - walkStartedAt;
  const cycled = stop === "cycled";
  const repeats = state.repeats;
  const emptyReason = emptyWalkReason({ stopCount: stops.length, end: stop, tabbableCount: stops.length ? null : await tabStopCount() });
  // Never a silent cap: a truncated focus order looks identical to a short one.
  //
  // `truncated` now means GENUINELY INCOMPLETE -- neither wrapped nor stalled nor ended at the page's edge --
  // rather than "hit the cap", which on real pages was always true and therefore said nothing. It is the
  // value `sweepOutcomes` turns into a `cantTell`, so widening it to mean "we stopped early for any reason"
  // would keep asserting ignorance about pages we walked all the way round.
  diag.mark("focusOrder", {
    stops: stops.length,
    cycled,
    stalled: repeats >= TRAP_REPEATS,
    // DERIVED from `stop` rather than recomputed, so the two cannot disagree.
    truncated: focusWalkTruncated(stop, stops.length),
    stop,
    ...(leftPageBy ? { leftPageBy } : {}),
    startCheck,
    ...(emptyReason ? { emptyReason, emptyRetried } : {}),
    walkedUrl,
    scrollSettle,
    startedFrom, startedFromUnread, ...unreadFields, startedFromAtWalk, heldAtWalk, focusReset, dialogAtStart,
    // A11-710: what decided the end and what the walk started from, so two passes that differ name their own cause.
    ...(swallowed.length ? { swallowed } : {}),
    startConfirmed: walk.startConfirmed, loop: repeatingRun(state.identities),
    lastPhrase: walk.lastPhrase, tabbableAtStart, walkStartReload, walkMs, msPerStop: stops.length ? Math.round(walkMs / stops.length) : null,
    ...(leftPage ? { leftPageFocus: leftPage.focus, tabbableAfter: leftPage.tabbableAfter, leftPageRecovered: leftPage.recovered, leftPageEarly: leftPage.early } : {}),
    ...(leftOpen ? { leftOpen } : {}),
  });
  markFocusConfinement({ stops, cycled, controlsOnPage, diag });
  // NO `restoreBrowseMode` / `anchorToTop` HERE, ON PURPOSE (A11-747). `probeDialogEscape` runs next and relies
  // on the focus mode and DOM focus this walk leaves behind: its first Escape pays NVDA's toll to leave focus
  // mode, and an anchor here would dismiss the dialog that probe exists to observe (its header: "ORDER IS
  // LOAD-BEARING"). `crossCheckAgainstElementsList` sets browse mode itself before it opens the list.
  const message = walkFailureMessage({ stop, swallowed, startConfirmed: walk.startConfirmed });
  const failed: ProbeFailure | undefined = message ? { step: "the Tab walk", message } : undefined;
  return { stops, emptyReason: emptyReason ?? undefined, beganInside: walkBeganInside, leftPage: stop === "left-page", failed };
}

/**
 * The live start confirmation of one walk, marking on `diag`: the reader's cursor goes to the top as it did before the walk, never closing the
 * dialog the capture began in. What it says for the key tells a Control+Home that was lost from one that was undone later.
 *
 * From the second try on, focus is first taken off what the last Tab landed on: the start dialog's Escape is not held while focus is in a field.
 * The keys in `swallowed` that a rejected try lost are dropped with it, since none of its stops is in the walk.
 */
export function startSeams(diag: Diag, swallowed: string[], io: StartIo = LIVE_START_IO): StartSeams {
  const beginTry = tryBeginner(swallowed, io);
  return {
    cursorToTop: async () => {
      await beginTry();
      return saidForCursorKey(diag, io);
    },
    tabStopsBefore: io.tabStopsBefore,
  };
}

/** Called as each try begins: from the second on, drops what the rejected one left in `swallowed` and, through `io`, its focus. */
function tryBeginner(swallowed: string[], io: StartIo): BeginTry {
  let lostBefore: number | null = null;
  return async () => {
    if (lostBefore === null) {
      lostBefore = swallowed.length;
      return;
    }
    swallowed.splice(lostBefore);
    await io.releaseFocus();
  };
}

/** What the reader said while `io` took its cursor to the top, marking on `diag`: "" for nothing, null when its log cannot be read. */
async function saidForCursorKey(diag: Diag, io: StartIo): Promise<string | null> {
  const before = await io.heard();
  await io.toTop(diag);
  const after = await io.heard();
  return before && after ? after.slice(before.length).filter(Boolean).join(" | ") : null;
}

/** Every phrase the reader has said so far; null when its log cannot be read. */
async function heardByNow(): Promise<string[] | null> {
  try {
    const log = await phraseLog("walkStart").read();
    return log.map(String);
  } catch (error) {
    void error; // an unread log is recorded as null, never as silence
    return null;
  }
}

/** What confirming a start does to the world. A test scripts it. */
const LIVE_START_IO: StartIo = {
  releaseFocus: resetFocusToDocumentStart,
  toTop: (diag) => anchorToTop(housekeepingHold("focusOrder", diag).shouldHold),
  heard: heardByNow,
  tabStopsBefore: readTabStopsBefore,
};

/**
 * Record whether focus was CONFINED to a ring smaller than the page's controls. Presses nothing.
 *
 * THIS PRESSED ESCAPE FOR ONE HOUR AND THE PROBE WAS INERT. The idea was the one thing that could separate
 * a trap from a modal doing its job: on a confinement, press Escape and see whether anything outside the
 * ring becomes reachable. Two 2.1.2 rules had already been withdrawn the same day for lacking exactly that.
 *
 * `anchorToTop` PRESSES ESCAPE AS ITS FIRST ACTION, and `probeFocusOrder` calls it before the walk. So a
 * dialog that responds to Escape was already closed before the ring was measured, and the probe could only
 * ever run on dialogs that ignore it — where it reports "no release" by construction.
 *
 * A11-820: NOT the modal the capture began in. With focus reading `clear` that Escape is now held, so the walk can run
 * inside a start dialog that Escape would close.
 *
 * Measured on a pair built for this, byte-identical apart from one `keydown` handler:
 *
 *     bad   ring 3 of 5 swept, confined,  afterEscape = the same 3 fields, 0 outside the ring
 *     good  ring 12,           NOT cycled, never asked — its dialog was gone before Tab was pressed once
 *
 * The good variant's walk never touched a dialog field. That is the pair discriminating for a reason other
 * than the one it documents, which is this repo's "canary that cannot express the fault".
 *
 * THE USEFUL CONSEQUENCE, where the Escape was sent: a confined ring ALREADY means "confined after an Escape". That is precisely the
 * condition of the rule withdrawn this morning, which produced 7 false positives on 86 conformant real
 * pages — so confinement-despite-Escape is NOT a 2.1.2 failure, and no probe here was going to make it one.
 * Dismissing a consent banner with its Accept button is also "moving focus away using only a keyboard".
 *
 * What is left is the measurement itself, which costs nothing and is worth having: how big the ring was
 * against what the page holds. It is the observability this project lacked while it shipped and withdrew
 * two rules about it.
 *
 * @param {{ stops: string[], cycled: boolean, controlsOnPage: number, diag: Diag }} ctx
 */
function markFocusConfinement({ stops, cycled, controlsOnPage, diag }: { stops: string[]; cycled: boolean; controlsOnPage: number; diag: Diag; }) {
  const ring = new Set(stops).size;
  diag.mark("focusConfinement", {
    // "Confined" here means: a closed cycle over fewer distinct stops than the sweep found controls —
    // After `anchorToTop`, which pressed Escape unless it was held for the start dialog. Reported, never decided: see above.
    confined: cycled && controlsOnPage > 0 && ring < controlsOnPage,
    cycled, ring, controlsOnPage,
  });
}

/**
 * NVDA's own answer to "how many elements of each type does this document have?"
 *
 * The structural sweeps walk the document with quick-nav, which is RELATIVE: it depends on where the
 * caret is, and what it reports is whatever NVDA happened to speak. That makes two failure modes
 * indistinguishable from a correct result -- a truncated sweep, and a phantom entry recorded from a
 * phrase that was not an element of the requested type at all. A phantom landmark is what moved a
 * conformant page's score across its threshold and flipped the verdict.
 *
 * The Elements List (NVDA+F7) is ABSOLUTE: it enumerates the document irrespective of caret position,
 * and every row in the Landmarks list is by construction a landmark. Its rows are announced as
 * "level 1, form, 1 of 1", so ONE arrow press yields the authoritative total for a type -- which is
 * all a cross-check needs, and keeps the time spent inside a modal dialog to a minimum.
 *
 * `ELEMENT_TYPES` in NVDA's browseMode.py is exactly (link, heading, formField, button, landmark), and
 * the accelerators below come from the labels in that same tuple ("Lan&dmarks" -> Alt+D). The other
 * types we sweep -- graphics, lists, table cells -- are NOT in that dialog, so this can cross-check
 * five of them and no more. That limit is why this supplements the sweep rather than replacing it.
 *
 * Opt-in, and never on by default: it opens a MODAL dialog on the guest desktop, and a modal blocks
 * input, which is exactly how a worker wedges.
 */
// A generous ceiling, not an expectation: it must exceed the longest real list so the count is a
// count rather than a cap, and any truncation is reported rather than silently returned as a total.
const MAX_ELEMENTS_LIST_ROWS = 60;

// The capture path reads LANDMARKS only. That is where the defect is -- quick navigation cannot reach a
// landmark that spans the whole document, so 2,063 of 2,064 corpus captures never named their `<main>`
// -- and reading one type costs a fifth of reading five. The full set stays available for the
// cross-check, which is a verification tool and can afford to be slow.
const LANDMARKS_ONLY_TYPE = "landmark";

const ELEMENTS_LIST_TYPES = [
  { type: "link", accelerator: "Alt+k" },
  { type: "heading", accelerator: "Alt+h" },
  { type: "formField", accelerator: "Alt+f" },
  { type: "button", accelerator: "Alt+b" },
  { type: "landmark", accelerator: "Alt+d" },
];

const EMPTY_TREE_RE = /^tree view(?:,\s*focused)?\.?$/i;

const LANDMARKS_ONLY = ELEMENTS_LIST_TYPES.filter(({ type }) => type === LANDMARKS_ONLY_TYPE);

/**
 * Walk one Elements List tree, returning every row's name in order.
 *
 * Extracted because the loop sat four blocks deep inside the type iteration, but it earns its own name
 * anyway: "read the rows of one tree" is a single job, and it is the part with the subtle stopping
 * rules. Each stop is distinguishable on purpose -- an empty tree, an unparsed row and a hit cap are
 * three different facts, and collapsing them into "0 rows" is what makes an unread probe look like a
 * confident zero.
 */
/**
 * @param {{ type: string, readAfter: (label: string, action: () => Promise<unknown>) => Promise<string[]>,
 *           deadline: number, notes: string[] }} ctx
 */
async function readTreeRows({ type, readAfter, deadline, notes }: {
        type: string; readAfter: (label: string, action: () => Promise<unknown>) => Promise<string[]>;
        deadline: number; notes: string[];
    }) {
  const rows = [];
  let previous = null;
  for (let i = 0; i < MAX_ELEMENTS_LIST_ROWS; i += 1) {
    if (Date.now() > deadline) { notes.push(`${type}: deadline after ${rows.length} row(s)`); break; }
    const spoken = await readAfter(`row-${type}-${i}`, () => nvda.perform(nvda.keyboardCommands.reportCurrentFocus));
    const phrase = spoken[spoken.length - 1] ?? "";
    // An empty tree names no item, so this type genuinely has none. It is the only safe way to read
    // zero: silence would mean "could not tell", and recording that as zero manufactures a finding.
    if (EMPTY_TREE_RE.test(phrase)) break;
    const name = elementsListRowName(phrase);
    if (!name) { notes.push(`${type}: unparsed ${JSON.stringify(phrase).slice(0, 60)}`); break; }
    if (name === previous) break; // ArrowDown stopped moving: this was the last row
    rows.push(name);
    previous = name;
    await readAfter(`down-${type}-${i}`, () => nvda.press("ArrowDown"));
  }
  if (rows.length >= MAX_ELEMENTS_LIST_ROWS) notes.push(`${type}: hit the row cap, so the count is a floor`);
  return rows;
}

/**
 * Read the Elements List's authoritative per-type totals.
 *
 * Kept deliberately small: select a type by its accelerator, land on one row, parse the "N of M" NVDA
 * appends, move on. One row is enough for the total, and every extra keystroke is time spent with a
 * modal dialog open on the guest desktop.
 *
 * A type with no elements speaks NOTHING when arrowed -- measured on a page NVDA reports no landmarks
 * for -- so an empty delta is a genuine zero rather than a failed read. That distinction is only safe
 * because the dialog itself was confirmed to speak ("Elements List, dialog" -> "tree view") before
 * this was written; if the dialog were silent, zero and unread would be the same observation.
 */
/** @param {{ deadline: number, diag: Diag, types?: { type: string, accelerator: string }[] }} ctx */
async function probeElementsListCounts({ deadline, diag, types = LANDMARKS_ONLY }: { deadline: number; diag: Diag; types?: { type: string; accelerator: string; }[]; }) {
  const K = nvda.keyboardCommands;
  const counts: Record<string, number> = {};
  const items: Record<string, string[]> = {};
  const notes: string[] = [];
  const trace: { step: string; spoken: string[]; channelReset?: boolean; }[] = [];
  // The offset advances instead of being re-read before every keystroke. Reading it twice per keystroke
  // doubled the round trips, and round trips are the entire cost here: all five types measured 39s on
  // top of a 20s capture, which is unaffordable for a 2,122-capture corpus.
  let seen = ((await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, "elementsListSeed").catch(() => [])) || []).length;
  const readAfter = async (label: string, action: () => Promise<unknown>) => {
    await withTimeout(action(), NAV_TIMEOUT_MS, label).catch(() => undefined);
    const log = (await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, label).catch(() => [])) || [];
    // A shrunken log means the speech channel was rebuilt; resynchronise rather than mis-slice.
    if (log.length < seen) { seen = log.length; trace.push({ step: label, spoken: [], channelReset: true }); return []; }
    const spoken = log.slice(seen).map((phrase: unknown) => String(phrase).trim()).filter(Boolean);
    seen = log.length;
    // Every keystroke's speech, because this dialog's focus behaviour has now been guessed wrong twice:
    // arrowing without tabbing cycled the radio GROUP, and tabbing on every type walked focus OUT of
    // the tree. A trace makes the next question answerable from one run instead of another deploy.
    trace.push({ step: label, spoken });
    return spoken;
  };

  try {
    const opened = await readAfter("elementsListOpen", () => nvda.perform(K.browseModeElementsList));
    // If the dialog did not announce itself it may not have opened, and arrowing blind inside the
    // DOCUMENT instead would move the caret and corrupt everything measured after this.
    if (!opened.some((phrase: string) => /elements list/i.test(phrase))) {
      diag.mark("elementsList", { opened: false, spoken: opened });
      return null;
    }
    for (const { type, accelerator } of types) {
      if (Date.now() > deadline) { notes.push(`${type}: deadline`); break; }
      await readAfter(`select-${type}`, () => nvda.press(accelerator));
      // Tab to the tree, then Home for its FIRST row. The accelerator leaves focus on the radio group
      // (arrowing there cycles TYPES, which shifted every reading by one), and ArrowDown from the tree
      // container announced nothing at all -- both measured on the guest.
      await readAfter(`tab-${type}`, () => nvda.press("Tab"));
      await readAfter(`home-${type}`, () => nvda.press("Home"));
      const rows = await readTreeRows({ type, readAfter, deadline, notes });
      if (rows.length >= MAX_ELEMENTS_LIST_ROWS) notes.push(`${type}: hit the row cap, count is a floor`);
      counts[type] = rows.length;
      items[type] = rows;
    }
  } finally {
    // UNCONDITIONAL, and twice. This is a MODAL dialog: leaving it open blocks input on the guest and
    // wedges the next capture, which is a fault that once took two days to attribute correctly. Never
    // let closing it depend on anything above succeeding.
    // Not held for the start dialog (A11-820): they close NVDA's own window, and a list left open wedges the box. When the first
    // one closes it, the second reaches the page: a known limit, after the sweeps and the walk, on `probeElementsList` only.
    for (let i = 0; i < 2; i += 1) {
      await withTimeout(nvda.press("Escape"), NAV_TIMEOUT_MS, "escDialog").catch(() => undefined);
    }
  }
  diag.mark("elementsList", { opened: true, counts, items, notes, trace });
  return counts;
}

// Operate the control under the cursor and record what the screen reader says —
// the lived-experience signal a static read cannot see. Activating in place is
// required: a separate next/previous sweep finds nothing, because after the
// structural sweep the cursor sits at the end and the only control is the
// current position, not a next one.
/**
 * Construct the probe this announced control earns. The DECISION is `probeKindFor` in `capture-pure.ts`;
 * this is only the dispatch.
 *
 * Split because that decision is the safety gate on what this tool PRESSES, and `probe-forms` now
 * defaults on in the GitHub Action — so "would this activate somebody's *Delete account* button?" has to
 * be answerable by a test. It could not be before: `capture-core` imports guidepup, which throws at
 * module load where no screen reader exists, so no test can import this file (see `pure-graph.test.ts`).
 */
/** @param {string} phrase @param {Record<string, any>} ctx */
function chooseProbe(phrase: string, ctx: Record<string, Untyped>) {
  switch (probeKindFor(phrase, ctx)) {
    case "disclosure": return () => probeDisclosure(phrase, ctx);
    case "submit": return () => probeFormSubmit(phrase, ctx);
    case "task": return () => probeTaskButton(phrase, ctx);
    case "toggle": return () => probeToggle(phrase, ctx);
    default: return null;
  }
}

/**
 * Activate a control, then ALWAYS put NVDA back in browse mode.
 *
 * The restore is not defensive tidying; without it this pipeline **typed its own keystrokes into the
 * pages it was measuring**, on 125 captures of the corpus.
 *
 * The chain, from NVDA's source rather than inference:
 *
 * 1. Activating a control moves focus. An accessible form moves it to the field it just rejected; a
 *    disclosure moves it into what it opened (gov.uk's "Show search menu" focuses its search combo box).
 * 2. That is a real focus change, so `browseMode.shouldPassThrough` is consulted with
 *    `OutputReason.FOCUS`, `autoPassThroughOnFocusChange` defaults to **true** in NVDA's `configSpec`,
 *    and `State.EDITABLE in states` returns True — **focus mode on**.
 * 3. In focus mode a character gesture is passed to the application instead of NVDA's browse-mode
 *    scripts, so the quick-navigation letters ARE THE INPUT. And it sticks: `QuickNavItem.moveTo`
 *    returns early, still in focus mode, whenever the next target is focusable.
 *
 * So the sweeps that follow type their own commands into the page. Decoded from apache.org's search box:
 *
 *   FFffGGggKKkkLLll   =   Shift+F,Shift+F,f,f  Shift+G,Shift+G,g,g  Shift+K,Shift+K,k,k  Shift+L,…
 *                          formField prev/next  graphic              link                 list
 *
 * apache.org then search-as-you-typed it and rendered "1 result for FFffGGggKKkkLLll", which this tool
 * read as a page behaviour. It was our own.
 *
 * Two consequences, both measured on the 2,122-capture corpus:
 *
 * - `links`, `graphics` and `lists` come back EMPTY after any activation — 353 captures — and an empty
 *   sweep is indistinguishable from a page that has none of that element.
 * - The leak is **asymmetric across a pair**: 125 pairs carry it on ONE variant and 0 on both, always the
 *   good one, because only an accessible form focuses the field it rejected. A pair differing by an
 *   artefact of the measuring tool is the exact defect the U+FFFC autofill investigation was about — and
 *   worse here, since the artefact correlates with the property under test and is therefore a shortcut
 *   feature available to the trained scorer.
 *
 * Escape is the key, because NVDA's own `script_disablePassThrough` carries
 * `ignoreTreeInterceptorPassThrough = True` — it is specifically built to be reachable FROM focus mode,
 * which is what makes it the one gesture that can get back out. In browse mode it is already a no-op
 * pass-through.
 *
 * Sent with `nvda.press("Escape")`, NOT `nvda.perform(keyboardCommands.exitFocusMode)`. Both are Escape on
 * paper and only the first works here — measured on apache.org, where `perform` left every following sweep
 * stopping on `repeat` with 0 links and `press` did not. `anchorToTop` has used `press` for this exact
 * purpose all along, and its comment names this NVDA behaviour; the remedy was simply never applied to the
 * sweeps, which is why the post-submit re-read was the one sweep that never broke.
 *
 * Escape alone, deliberately: `anchorToTop` follows it with Ctrl+Home, and rewinding the cursor to the top
 * of the document mid-sweep would make the sweep re-walk ground it has covered and stop early on its own
 * duplicates.
 */
/** @param {string} phrase @param {Record<string, any>} ctx */
async function operateControl(phrase: string, ctx: Record<string, Untyped>) {
  const probe = chooseProbe(phrase, ctx);
  if (!probe) return undefined;
  // A11-969: before our NVDA's first key of this press, let a scroll end, so what the press opens is not put down to it.
  if (restsBeforePress()) await restAfterScroll({ sinceScrollMs: msSinceScroll });
  // The Escape below is not held for the start dialog (A11-820): this is the press step, after every reading.
  try {
    return await withTypingWindow<unknown>("operateControl", probe as () => Promise<unknown>);
  } finally {
    await withTimeout(nvda.press("Escape"), NAV_TIMEOUT_MS, "browseMode")
      // Recorded as an ERROR because it is one: a failed restore leaves NVDA typing this pipeline's own
      // quick-navigation keys into the page under test, and `verify.corpus.test.ts` fails the corpus on
      // any sweepLog ERROR. Swallowing it is what let the leak run for 2,122 captures.
      .catch((e) => ctx.interaction.sweepLog.push(`browseMode ERROR ${errMsg(e)}`));
    // Escape makes NVDA re-announce the document, and that phrase must land HERE rather than in whatever
    // runs next. Bleeding into a sweep would be worse than bleeding into a delta: `sweepStepFromSpeech`
    // reads new speech as proof of movement, so a stray phrase becomes a phantom element.
    await waitForSpeechQuiet("browseModeSettle");
  }
}

// Activate a disclosure (safe — it just toggles visibility) and record the state it
// exposes afterwards, so a control that never updates its state is caught (4.1.2
// Name, Role, Value).
//
// We ASK NVDA FOR A STATE rather than listening for a spontaneous announcement,
// because the spontaneous route cannot separate a conformant disclosure from a
// broken one. Measured on NVDA 2026.1.1: activating either fixture announces only a
// document re-announce (~625ms) — "expanded" is never spoken, and neither
// `lastSpokenPhrase` nor the `spokenPhraseLog` delta contains it. Judging on that
// meant a broken disclosure could look identical to a working one.
//
// Asking is deterministic where the spontaneous route is not. The spontaneous
// announcement is still recorded in the sweep log as evidence.
//
// **WHAT `after` ACTUALLY IS, corrected 2026-09-09 (#812): the FOCUSED control after
// activation, not the control that was activated.** This comment described the opposite
// for as long as it existed, promising something the code has never done: it calls
// `reportCurrentFocus` and always has. The two coincide only when activation leaves
// focus where it was -- true on 2,000+ corpus captures, and false on the V1 rehearsal's
// nav menu, which moved focus into what it revealed:
//
//     control  "..., list, with 6 items, Platform, button, collapsed"
//     after    "Outline, menu button, focused, collapsed, sub Menu"
//
// Both say `collapsed`, and the judge asserted 4.1.2 across two different controls. The
// literal `focused` token in that string is `reportCurrentFocus`'s own output -- the
// capture was saying which question it answered, and nothing read it.
//
// `afterSource` now says it in a field rather than in a comment nobody parses. Making
// `after` a true re-read of the activated element needs a CDP read of that element and
// is an evidence change: a separate row, and a recapture.
// **AND THEN IT PRESSES AGAIN (A11-589).** A disclosure left open is a changed page for every later probe: the
// rest of the sweep listed what was inside it and the Tab walk walked it. `mayPressToClose` says when the second
// press is safe, and `restored` says what it achieved, on every entry.
/** The two things the probe does to the screen reader, so the press-and-close sequence can be driven without one. */
export type DisclosureIo = {
  /** Press the control under the cursor and return what was announced because of it. */
  press: (kind: string) => Promise<string>;
  readFocus: (interaction: Record<string, Untyped>) => Promise<string>;
};

const LIVE_DISCLOSURE_IO: DisclosureIo = {
  press: async (kind) => {
    await pacedWait();
    const before = ((await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, kind)) || []).length;
    await withTimeout(nvda.act(), actBoundMs(ACT_TIMEOUT_MS), kind); // Enter on the control under the cursor
    // Wait for what was announced, rather than 1.2s regardless. Same reasoning as the other activation
    // probes: a fixed sleep is too long when the page answers immediately and too short in the tail,
    // and here the tail is what matters -- this is the probe whose timeout got recorded as silence.
    const log = await waitForAnnouncement(before, kind);
    return log.slice(before).map((s: unknown) => String(s).trim()).filter(Boolean).join(" | ");
  },
  readFocus: (interaction) => reportFocusedControlWithRetry(interaction),
};

async function pressToClose(control: string, interaction: Record<string, Untyped>, io: DisclosureIo) {
  try {
    await io.press("disclosureRestore");
    const reread = await io.readFocus(interaction);
    interaction.sweepLog.push(`disclosure restore state=${JSON.stringify(reread)}`);
    return disclosureRestore({ control, reread });
  } catch (e) {
    // Recorded on the entry, never thrown: the state the FIRST press exposed was measured and stands.
    interaction.sweepLog.push(`disclosure restore ERROR ${errMsg(e)}`);
    return disclosureRestore({ control, error: errMsg(e) });
  }
}

/** @param {string} phrase @param {Record<string, any>} ctx */
export async function probeDisclosure(phrase: string, { interaction }: Record<string, Untyped>, io: DisclosureIo = LIVE_DISCLOSURE_IO) {
  if (alreadyClosedAgain(interaction.stateChanges, phrase)) {
    interaction.sweepLog.push(`disclosure ${JSON.stringify(phrase.slice(0, 40))} already probed and closed`);
    return;
  }
  try {
    const announced = await io.press("disclosure");
    const after = await io.readFocus(interaction);
    interaction.sweepLog.push(
      `disclosure ${JSON.stringify(phrase.slice(0, 40))} announced=${JSON.stringify(announced)} state=${JSON.stringify(after)}`
    );
    // `afterSource` is ADDITIVE and older captures simply lack it -- which the judge reads as "unknown
    // provenance", the same conservative branch as a focus read, rather than as a re-read it can trust.
    const restore = mayPressToClose(phrase, after) ? await pressToClose(phrase, interaction, io) : { restored: null };
    interaction.stateChanges.push({ control: phrase, after, afterSource: "focus", ...restore });
  } catch (e) {
    // **A failed measurement is not silence, and must never be recorded as one.**
    //
    // Measured on disclosure-state-silent/good over 20 captures: 19 recorded the state change and 1
    // recorded nothing, because `reportFocus timed out after 6000ms` threw and this catch dropped the
    // entry. An empty `stateChanges` is precisely the signature of the BAD variant -- a disclosure that
    // never announces its state -- so 1 in 20 captures of a CORRECTLY implemented page was
    // indistinguishable from a broken one. That does not add noise, it inverts the finding, and it
    // would teach a judge that a conformant page fails 4.1.2.
    //
    // The entry is still recorded, carrying the error instead of a state. Downstream can then tell
    // "we did not measure" from "there was nothing to hear" -- and `check-signals` sees a probe that
    // errored rather than a page that was silent.
    interaction.sweepLog.push(`disclosure ERROR ${errMsg(e)}`);
    interaction.stateChanges.push({ control: phrase, after: null, afterSource: "focus", restored: null, error: errMsg(e) });
  }
}

/**
 * Re-read the focused control, retrying a timeout.
 *
 * This is a pure read of the accessibility tree -- no side effects on the page -- so retrying is safe,
 * and a timeout here is the difference between recording a state change and recording nothing at all.
 * Measured failure rate before this: 1 in 20.
 */
/** @param {Record<string, any>} interaction @param {number} [attempts] */
async function reportFocusedControlWithRetry(interaction: Record<string, Untyped>, attempts: number = 3) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await reportFocusedControl();
    } catch (e) {
      if (attempt >= attempts) throw e;
      interaction.sweepLog.push(`disclosure reportFocus retry ${attempt}: ${errMsg(e)}`);
      await sleep(STATE_POLL_MS);
    }
  }
}

// Ask NVDA to re-announce the focused control, and return that announcement — which
// carries the control's CURRENT state ("... button, focused, expanded").
async function reportFocusedControl() {
  await withTimeout(
    nvda.perform(nvda.keyboardCommands.reportCurrentFocus), NAV_TIMEOUT_MS, "reportFocus"
  );
  // Read as soon as there is something to read, rather than 1.2s later regardless.
  //
  // `nvda.perform` already resolves event-driven: guidepup's enqueueAndTap waits for a quiet period on
  // the speech channel before returning (SPEAK_DEBOUNCE_TIMEOUT, 1000ms in NVDAClient.js). Sleeping a
  // further 1.2s on top of that was waiting twice for the same thing, on the hottest path in the
  // disclosure probe.
  //
  // An empty phrase is still possible for a beat, so this polls rather than assuming -- with a
  // deadline, because a control that announces nothing must remain an observable outcome rather than
  // becoming a hang.
  const deadline = Date.now() + PRESS_WAIT.waitMs;
  for (;;) {
    const phrase = ((await withTimeout(nvda.lastSpokenPhrase(), QUERY_TIMEOUT_MS, "reportFocus")) || "").trim();
    if (phrase || Date.now() >= deadline) return phrase;
    await sleep(STATE_POLL_MS);
  }
}

// Activate the control under the cursor and capture EVERY phrase announced
// afterwards, not just the last one: a live-region status (4.1.3) can be followed
// by a focus move or document re-announce that overwrites lastSpokenPhrase, so we
// keep the spokenPhraseLog delta. An empty delta means the action conveyed
// nothing to the screen reader.
/** The phrase log as the press waits read it (`press-answer.ts`). */
const phraseLog = (kind: string, interaction?: Untyped): PressLog => ({
  read: async () => (await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, kind)) || [],
  sleep,
  ...(interaction ? { note: (line: string) => { interaction.sweepLog.push(line); } } : {}),
});

/** The full spoken log, once it has grown past `before` and gone quiet. */
const waitForAnnouncement = (before: number, kind: string): Promise<string[]> => waitForLog(phraseLog(kind), before);

/**
 * `after`, and whether it is still NVDA's unresolved-title placeholder once the retry above has run.
 * #1105: checked even post-retry, which `waitPastUnresolvedTitle`'s own comment shows is not proven to
 * resolve every case -- a finding must never be built on an unresolved `after` either way.
 *
 * #1467: WHAT THE PAGE SAID, NOT THE CONTROL RE-ANNOUNCING ITSELF. A press that does not navigate often
 * makes NVDA re-announce the control, in pieces, and which piece lands inside the quiet window varies:
 * rehearsal 4's two identical captures of one submit recorded "search landmark" and "button". Neither is
 * page speech, and `after` is compared evidence. The phrases left out stay in the sweep log, which is not.
 *
 * @param {{ phrase: string, log: string[], before: number, kind: string, interaction: any }} ctx
 * @returns {{ after: string, afterUnresolved: boolean }}
 */
function pageSpeechAfterRetries({ phrase, log, before, kind, interaction }: { phrase: string; log: string[]; before: number; kind: string; interaction: Untyped; }): { after: string; afterUnresolved: boolean; } {
  const after = pageSpeechAfter(phrase, log.slice(before));
  const afterUnresolved = isUnresolvedDocumentTitle(after);
  if (afterUnresolved) interaction.sweepLog.push(`${kind} UNRESOLVED-TITLE-AFTER-RETRY ${JSON.stringify(after)}`);
  return { after, afterUnresolved };
}

/**
 * Press the control under the cursor, counting the form `submit` events the press dispatches (#1918).
 * Returns the reader, called once the delta is read, so the count covers exactly this one press.
 *
 * `kind` is the button's NAME, so this is the only record of whether a form was submitted: a real submit
 * named for its task ("Apply for a berth") is a `taskButton`. The answer is `formChanges[].submitted`, absent
 * when it cannot be said, so it never reads as "not a submit" on a capture that could not ask.
 *
 * @param {string} kind
 * @returns {Promise<() => Promise<boolean | undefined>>}
 */
async function pressCountingSubmits(kind: string): Promise<() => Promise<boolean | undefined>> {
  await pacedWait();
  const log = await installSubmitEventLog();
  await withTimeout(nvda.act(), actBoundMs(ACT_TIMEOUT_MS), kind); // Enter on the control under the cursor
  return async () => submittedVerdict({ installed: log.installed, ...(await collectSubmitEventLog()) });
}

/** @param {string} phrase @param {Record<string, any>} interaction @param {string} kind */
export async function activateAndCaptureDelta(phrase: string, interaction: Record<string, Untyped>, kind: string) {
  let pressWait: Awaited<ReturnType<typeof startPressWait>> | null = null;
  try {
    // Settle BEFORE reading the baseline, or something already in flight is attributed to this
    // activation. Measured: one capture of `filter-status-silent/bad` in the corpus recorded
    // `after: "Energy results, document"` — NVDA's document announcement, arriving late from an earlier
    // step — on a page whose entire finding is that activating the filter announces NOTHING. Six repeats
    // of the same page produced the correct empty delta, so it is a race at roughly 1 in 125 activations,
    // and 1 in 125 is enough: that single record was the one false negative that made the retrained
    // scorer fail its release gate.
    //
    // `waitForAnnouncement` already guards the other end. This is its missing counterpart, and the
    // asymmetry is why the hole survived: the code waited carefully for speech to arrive and not at all
    // for the previous speech to finish.
    // The RESULT is consumed, which is the half that was missing. `waitForSpeechQuiet` returns
    // `{quiet:false}` when its budget runs out with NVDA still talking, and its own JSDoc promises that
    // is "recorded, never silently treated as settled" — but all ten call sites discarded it, so no code
    // path anywhere behaved differently when the guard gave up. A guard whose only failure signal has no
    // consumer is not a guard: on a slow path it degrades back into the fixed sleep it replaced, with the
    // same consequences and none of the visibility.
    //
    // That is why this survived. The budget was too short for a browser recycle AND nothing could say so.
    const baseline = await waitForSpeechQuiet(`${kind}Baseline`, BASELINE_QUIET_BUDGET_MS);
    if (!baseline.quiet) {
      // Recorded where it reaches the capture file and the corpus test, not merely returned. Both
      // possible outcomes are untrustworthy once this fires: a non-empty delta may be the previous
      // step's speech, and an EMPTY one may be a real announcement we stopped listening for — and on
      // these pages an empty delta is the finding, so it cannot be read as clean either.
      interaction.sweepLog.push(
        `${kind} BASELINE-NOT-QUIET waited=${baseline.waitedMs}ms reads=${baseline.reads} `
        + "-- this delta is not trustworthy in either direction",
      );
    }
    const before = ((await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, kind)) || []).length;
    interaction.lastPressUnmeasured = false;
    pressWait = await startPressWait({ request: pressWaitRequest(), speech: nvda.pressSpeech, watchPage: watchPageAfterPress, sleep });
    const submittedAfter = await pressCountingSubmits(kind);
    const ended = await pressWait.end(async () =>
      (await heardByFixedWait(phraseLog(kind, interaction), before, { kind, control: phrase })).slice(before));
    const { phrases, unmeasured } = await silenceChecked(ended, before, kind);
    // A11-1049: at the guard nothing is recorded, so it is never read as silence. Counted all the same, for #1363's question.
    if (unmeasured) {
      await submittedAfter();
      (interaction.unmeasuredPresses ??= []).push({ control: phrase, kind, after: pageSpeechAfter(phrase, phrases) });
      interaction.lastPressUnmeasured = true;
      interaction.sweepLog.push(`${kind} ${JSON.stringify(phrase.slice(0, 40))} ${unmeasured}`);
      return { unmeasured, after: undefined };
    }
    const log = phrases;
    const { after, afterUnresolved } = pageSpeechAfterRetries({ phrase, log, before: 0, kind, interaction });
    const heard = log.map(String).join(" | ");
    const submitted = await submittedAfter();
    interaction.sweepLog.push(`${kind} ${JSON.stringify(phrase.slice(0, 40))} -> ${JSON.stringify(after)}`
      + (heard.trim() === after ? "" : ` heard=${JSON.stringify(heard)}`));
    // `kind` travels with the evidence, because criteria mean different things per activation.
    // 3.3.1 is about a SUBMIT that was rejected silently; it was previously satisfied by any non-empty
    // formChanges, so opening a disclosure counted -- and apache.org's SEARCH toggle was reported as a
    // form submitted with invalid input and no error announced. Nothing was submitted and nothing was
    // invalid.
    // `baselineQuiet` travels WITH the entry, for the same reason `kind` does: a consumer deciding what
    // this activation proves needs to know whether the measurement was sound. Carried on the evidence
    // rather than left in a log, because a log nothing reads is a comment — this repo lost 604 captures
    // to a crash that was faithfully written to `sweepLog` and never once read.
    // And the MARGIN, not just the verdict. Measured 2026-09-01 on the authoritative corpus: `baselineQuiet`
    // is `false` on 0 of 1,117 stated entries -- so the 20 s budget always wins, and the honest response to
    // that was NOT to condition a feature on a value that never occurs. But "settles comfortably" and
    // "settles at 19.9 s of 20" print the same `true`, and they are the difference between a robust wait
    // and one record from the cliff. The budget was raised once already because it was too short for a
    // browser recycle AND nothing could say so; recording the wait is what stops that recurring silently.
    // `submitted: submitted`, not shorthand: #1616's wire test reads a spread's fields by `key:`.
    const entry = { control: phrase, kind, after, baselineQuiet: baseline.quiet, baselineWaitedMs: baseline.waitedMs,
      ...(afterUnresolved ? { afterUnresolved: true } : {}), ...(submitted === undefined ? {} : { submitted: submitted }) };
    interaction.formChanges.push(entry);
    // RETURNED as well as pushed, so a caller that needs the result does not have to reach into the array
    // and assume its own entry is the last one. `probeRouteChange` needs it; the three existing callers
    // ignore it and are unaffected.
    return entry;
  } catch (e) {
    interaction.sweepLog.push(`${kind} ERROR ${errMsg(e)}`);
    interaction.activationError = errMsg(e);
    // The link's press is the route-change probe's own; every other one is a form channel left unmeasured.
    if (kind !== "route") noteFailure(interaction, "formChanges", { step: `the ${kind} press`, message: errMsg(e) });
    // Null, distinctly from an entry whose `after` is empty: "we could not measure" and "the page said
    // nothing" are opposite findings on the criteria this feeds, and returning undefined for both is how
    // that distinction gets lost at the next call site.
    return null;
  } finally {
    await pressWait?.close();
  }
}

/** A probe's words for its keys, settled: where it cannot be, it throws, and the probe's own catch records it as not measured. */
async function settledPhrases(phrases: string[], before: number, kind: string): Promise<string[]> {
  const heard = await silenceChecked({ phrases, unmeasured: null }, before, kind);
  if (heard.unmeasured) throw new Error(heard.unmeasured);
  return heard.phrases;
}

/** What the fixed wait heard since `before`, and why it may not be read as silence, where it heard nothing (A11-1133). */
async function silenceChecked(heard: { phrases: string[]; unmeasured: string | null }, before: number, kind: string) {
  if (heard.unmeasured) return heard;
  const speech = nvda.pressSpeech;
  return checkSilence({
    phrases: heard.phrases,
    unsettled: speech && (() => withTimeout(speech.unsettled(), NAV_TIMEOUT_MS, kind)),
    reread: async () => (await phraseLog(kind).read()).slice(before),
  });
}

/**
 * 2.4.2, the half a screen reader is uniquely placed to prove: **does navigating tell you where you went?**
 *
 * The detectable-by-absence half of Page Titled is not worth a probe. Measured across 4,895 captures there
 * are ZERO missing or placeholder titles, WebAIM's million-page survey does not list missing title among the
 * failures covering 96% of errors, and the documented real-world failures are the "does not describe its
 * topic" kind, which is human judgement — W3C flags 2.4.2 on a page whose title reads
 * "Welcome to CityLights! [Inaccessible Survey Page]". A rule there adds a row to the coverage table
 * without adding any detection.
 *
 * The half that matters is the single-page app: the route changes, the content changes, and
 * `document.title` does not — so the screen reader still says the previous page's name, and a user
 * navigating by title has no way to know they moved. A static analyser cannot see it (the markup is
 * correct at every instant) and neither can a capture that reads the title ONCE, at entry, which is what
 * every capture before this one did.
 *
 * So the measurement is the screen reader's own answer, twice: ask NVDA what the page is called, activate a
 * navigation control, ask again. Both readings come from `reportTitle`, the same command that populates
 * `documentReady.title`, so this is the user's experience rather than an inference about the DOM.
 *
 * Runs LAST and only when asked. Activating a link is the one probe that can leave the page under
 * measurement, so everything position-dependent has already finished — the same ordering rule that governs
 * `probeFocusOrder` and the Elements List, for a stronger reason.
 *
 * **It activates the FIRST link on the page, and that is a real limitation rather than a detail.** On a
 * synthetic case the fixture puts the navigating link first; on a real site the first link is as likely to
 * be a skip link, a logo or a cookie banner, and activating it proves nothing about routing. So a `null`
 * or unchanged result here means "this page's first link did not navigate", NOT "this page fails 2.4.2" —
 * which is why the signal requires the title to be unchanged AND nothing to have been announced, and why
 * `navigated` travels with the evidence. Aiming it at a nav landmark, or at a link whose href changes the
 * route, is the obvious next step and is deliberately not guessed at here.
 */
/**
 * One Tab from wherever activation left us, and what it announced -- through `readFocusAfterTab` (#1497), so a
 * failed focus read is retried once, never re-Tabbed, and a read that fails every time carries its reason.
 * `""` is still a reading (focus went somewhere silent) and `null` still means no reading was taken.
 * @param {string} kind
 * @returns {Promise<{ nextFocusAfter: string | null, unmeasured: string | null }>}
 */
async function focusedAfterTab(kind: string): Promise<{ nextFocusAfter: string | null; unmeasured: string | null; }> {
  return readFocusAfterTab({
    pressTab: () => withTimeout(nvda.press("Tab"), NAV_TIMEOUT_MS, kind),
    readFocused: () => reportFocusedControl(),
  });
}

/** @param {string} kind */
async function firstHeadingFromTop(kind: "before" | "after", diag: Diag) {
  const label = kind === "before" ? "routeChangeHeadingBefore" : "routeChangeHeadingAfter";
  // A copy: guidepup hands out its live array, which `h` would grow under a length read after it (A11-933).
  const phrases = async () => [...((await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, label)) || [])];
  const heardSince = (log: unknown[], from: number) => log.slice(from).map((x) => String(x).trim()).filter(Boolean).join(" | ");
  const atStart = (await phrases()).length;
  await anchorToTop(startDialogHold(label, diag).shouldHold);
  const anchored = await phrases();
  await withTimeout(nvda.perform(nvda.keyboardCommands.moveToNextHeading), NAV_TIMEOUT_MS, label)
    .catch(() => undefined);
  const heading = heardSince(await phrases(), anchored.length);
  // A11-933: `h` searches on from where Control+Home left the caret, so what stood there decides what it finds.
  // `top` is what the whole anchor said: its Escape, where one was sent, and its Control+Home.
  const firstLink = await withTimeout(readFirstLink(), QUERY_TIMEOUT_MS, `${label}FirstLink`)
    .catch((error): FirstLinkRead => ({ read: false, error: errMsg(error) }));
  diag.mark("headingFromTop", { kind, top: heardSince(anchored, atStart), heading, firstLink });
  return { heading, firstLink };
}

/** How the reason of a probe skipped on a bare page begins; `whyNotAsked` knows the reason by it. */
const BARE_PAGE_WHY_START = "the page held 0 tab stops when the route-change probe read it";

/**
 * A11-1020: why the page in front of the route-change probe is not the page that loaded, or `null`. A page with no link and
 * no tab stop, where the load had some, is bare: its "no link" says nothing about the site. A count that could not be read
 * proves nothing. Tab stops decide, not the link read, which sees no link inside a frame; the count includes the frame.
 * The link read does not see into a shadow root; the count does (A11-1244), and is the one the load and the reloads are
 * judged by (A11-943).
 */
async function whyPageIsBare(firstLink: FirstLinkRead, diag: Diag): Promise<string | null> {
  if (!firstLink.read || firstLink.link !== null) return null;
  const atLoad = tabbableAtLoadFrom(diag)?.count;
  if (!atLoad || (await tabbableCount()) !== 0) return null;
  return `${BARE_PAGE_WHY_START}, where the load held ${atLoad}`;
}

/**
 * Why the probe reached no link, or "" when it reached one.
 *
 * Two ways to reach nothing and they must not be recorded the same way. Silence is one. The other is
 * NVDA ANNOUNCING THE END: quick-nav past the last link says "no next link", and that string was taken
 * for the NAME of a control the probe had activated — on gov.scot/publications 2.4.2 reported
 * `after activating "no next link" the page moved to "AUGUST 2025, heading, level 2"`. Nothing was
 * activated; the caret moved, which is what quick-nav does.
 *
 * `sweepInDirection`'s own lesson, reaching the one probe that never learned it: prefer the screen
 * reader's answer over an inference about its behaviour, and `exhausted` is the sound terminus.
 */
/** @param {string} control */
function noLinkReached(control: string) {
  if (!control) return "no-link";
  return NOTHING_FURTHER_RE.test(control) ? "exhausted" : "";
}

/**
 * NVDA saying there is nothing further of a type, in the phrasings it uses.
 *
 * The screen reader announces the end of a page — "no next link", "no previous heading" — and that is a
 * TERMINUS, not a control. Matching it here rather than only in the rule means the capture records the
 * fact rather than a fiction the rule has to undo later.
 */
const NOTHING_FURTHER_RE = /\bno (next|previous) \w+/i;

/**
 * Put NVDA back in browse mode after a probe that deliberately entered focus mode.
 *
 * NOT OPTIONAL, AND A GUARD CAUGHT IT MISSING. `landOnControl` enters focus mode so the keys that follow
 * reach the application — and under `probeOrder: "focus-first"` the structural sweep runs AFTERWARDS. In
 * focus mode a quick-navigation letter is not a command, it is INPUT: the sweep types `hhkkllgg` into the
 * page it is measuring. That is the 353-capture contamination this file already documents at length,
 * reintroduced by a probe that borrowed focus and did not give it back.
 *
 * It never reached the corpus -- the cross-check that refuses a self-contradicting capture caught it.
 * `docs/capture-probe-incidents.md` has the three 2026-09-01 measurements.
 *
 * Uses the same `BROWSE_MODE_REMEDIES` ladder the sweep uses rather than a second spelling of Escape:
 * `press("Escape")` first, then `moveToContainingBrowseModeDocument` for a panel behaving like an embedded
 * document, which apache.org needed and Escape alone did not fix.
 *
 * @param {string} label @param {Diag} diag
 * @param {ProbeExit} [exit] A11-913: the dialog, arrow and typing probes pass it, and NVDA must then prove browse mode.
 *   A11-1112: without it, NVDA proves it too when the page does not hold the keyboard or a frame has the focus.
 */
async function restoreBrowseMode(label: string, diag: Diag, holdEscape?: () => Promise<boolean>, exit?: ProbeExit) {
  const proveBy = exit ?? (await offTheDocument() ? { probe: label, field: null } : null);
  if (proveBy) return proveBrowseMode(label, proveBy, liveProofSeams(label, diag, holdEscape));
  // `anchorToTop`, NOT the `BROWSE_MODE_REMEDIES` ladder, and getting that wrong cost a capture round.
  //
  // That ladder is an ESCALATION the sweep applies ONE AT A TIME, testing between -- its own comment says
  // "neither is trusted; both are tested by whether the next step still echoes". Applied blindly as a
  // sequence it is worse than the first remedy alone, because `moveToContainingBrowseModeDocument` is a
  // TOGGLE: run when Escape has already left focus mode, it goes back in.
  //
  // `anchorToTop` is the proven route and does both halves at once: it presses Escape -- NVDA's own way
  // out, and `press` rather than `perform(exitFocusMode)`, measured -- and then `Control+End`, which is
  // exactly where the sweep expects the caret. Quick navigation cannot reach an element the caret is ON,
  // so leaving the caret mid-page silently costs the sweep one element of each type.
  // AND REBUILD THE BUFFER. `anchorToTop` restores the MODE and the caret; it does not rebuild NVDA's
  // browse-mode buffer, which belongs to the window and which focus mode leaves stale.
  // A mode that restored and a buffer with nothing in it look identical from the sweep's side; measured
  // 2026-09-01, in `docs/capture-probe-incidents.md`.
  await refreshBrowseBuffer(diag);
  await anchorToTop(holdEscape);
  // MARKED WHENEVER IT RUNS, so "did not need to restore" and "never ran" can never be the same silence --
  // the `refreshBrowseBuffer` rule, which sat inert through three green runs for want of exactly this.
  diag.mark(label + "BrowseRestored", { via: "anchorToTop" });
}

async function readPageFocus(): Promise<PageFocus | null> {
  const focus = await readFocusDescriptor();
  return focus && { held: focus.hasFocus !== false, inFrame: focus.inFrame === true };
}

/** One page read says whether the keyboard left the page's own document; a page that did not answer is not taken to have. */
async function offTheDocument(): Promise<boolean> {
  const page = await readPageFocus().catch(() => null);
  return page !== null && (!page.held || page.inFrame);
}

async function readWindowScroll(): Promise<string | null> {
  const scroll = await guardEvaluate('window.scrollX + "," + window.scrollY');
  return typeof scroll === "string" ? scroll : null;
}

/**
 * guidepup's side of the ask: NVDA+Space, without its wait for silence, which a page that keeps talking never ends. An
 * earlier action that still waits for one is waited for first, so the key is never left queued behind it.
 */
export function liveModeSoundSeams(perform: (command: Untyped, options: Record<string, unknown>) => Promise<unknown>): ModeSoundSeams {
  const queueFree = () => untilQueueFree(() => nvda.queueHolder?.() ?? null, NAV_TIMEOUT_MS);
  return {
    queueFree,
    press: async () => {
      await queueFree();
      await perform(nvda.keyboardCommands.toggleBetweenBrowseAndFocusMode, { capture: false });
    },
    sounds: modeSounds,
    page: async () => ({
      focusEvents: (await readFocusDescriptor())?.focusEvents ?? null,
      scroll: await readWindowScroll(),
    }),
    now: () => Date.now(),
  };
}

/** The proof against the live NVDA and page. `nvda.readingMode` is our own NVDA's; guidepup's answers NVDA+Space with a sound. */
function liveProofSeams(label: string, diag: Diag, holdEscape?: () => Promise<boolean>): BrowseModeProofSeams {
  const perform = (command: Untyped, options?: Record<string, unknown>) =>
    withTimeout(nvda.perform(command, options), NAV_TIMEOUT_MS, label);
  const toggle = () => perform(nvda.keyboardCommands.toggleBetweenBrowseAndFocusMode);
  const asked = nvda.readingMode;
  const question = asked ? undefined : modeSoundQuestion(liveModeSoundSeams(perform));
  return {
    provenBy: asked ? "readingMode" : "modeSound",
    question,
    ask: question ? question.ask : (expected) => asked!.current(expected),
    toggle,
    readDocumentOrigin,
    leaveFocusMode: asked ? () => asked.leaveFocusMode() : toggle,
    readPage: readPageFocus,
    bringToFront: bringPageToFront,
    focusDocument: restoreTopDocumentFocus,
    rebuild: () => refreshBrowseBuffer(diag),
    anchor: () => anchorToTop(holdEscape),
    refuseOtherCause: async (reason) => {
      await refuseForeignWindow(diag);
      // A key that could not be sent leaves guidepup's queue held, so no title could be heard either (A11-1117).
      if (reason !== "not-asked" && !(await reportedTitle(diag))) {
        throw captureFault(FAULT.SCREEN_READER_MUTE, `NVDA said nothing when asked for the title after the ${label} restore`);
      }
    },
    clearedAField: async () => (await keyGuard(`${label}Restored`, diag, LIVE_BROWSE_MODE_IO)()).checked,
    mark: (event, fields) => diag.mark(event, fields),
  };
}

/**
 * Drive a form into the state a config declared, then submit it — ADR 0024's states model, in the worker.
 *
 * ONE state per capture, and the host issues one capture per state. That is forced rather than chosen: an
 * error submission leaves a dirty form and an error banner, and a success submission may navigate away,
 * so a second state cannot start from the first. It also keeps the evidence channels FLAT — nesting
 * per-state evidence inside one capture would reshape the arrays that 28 files read.
 *
 * WHAT IT REPORTS IS THE POINT. `filled` and `unbound` are both recorded, because a field the config named
 * and the page did not offer is not a no-op: it may be a page that changed, or a name that drifted, or a
 * control with no accessible name — which is the 4.1.2 finding the whole addressing scheme turns on. A
 * silent skip would make a half-filled form indistinguishable from a filled one.
 *
 * @param {{formState: {state: string, submit: string, fields: {field: string, within?: string, nth?: number}[]},
 *   interaction: Record<string, unknown>, deadline: number,
 *   diag: Diag}} args
 */
async function fillFormState({ formState, interaction, deadline, diag }: {
        formState: { state: string; submit: string; open?: string; fields: { field: string; within?: string; nth?: number; }[]; };
        interaction: Record<string, unknown>; deadline: number;
        diag: Diag;
    }) {
  const wanted = (formState.fields || []).map((field, index) => ({ ...field, index, done: false }));
  // Matched, and NVDA would not enter focus mode on it: tried once, and reported `unbound`.
  const notEntered = new Set<object>();
  const filled = [];
  const seenPerName = new Map();

  await anchorForConfiguredPass("formFillStart", diag);
  const advance = liveGuardedAdvance("formFill", diag);
  let tracker: FormWalkTracker = { previous: "", repeats: 0 };
  let step = 0;
  for (; step < MAX_FILL_STOPS; step += 1) {
    if (Date.now() > deadline) { diag.mark("formFill", { stopped: "deadline", step }); break; }
    if (wanted.every((field) => field.done)) break;
    const announced = await advance("formFill");
    if (advance.typedStop()) { diag.mark("formFill", { stopped: "typed", step }); break; }
    // NVDA announces the end of a page ("no next form field") rather than going silent. An unchanged phrase
    // is NOT the terminus: two controls announced alike would end the fill and leave every later field unbound
    // (A11-749). `formWalkEnd` says why a walk ended, and the mark carries it.
    const ended = formWalkEnd(announced, tracker);
    if (ended) { diag.mark("formFill", { stopped: ended, step }); break; }

    const match = isTheOpener(announced, formState.open) ? null : nextMatchFor(announced, wanted, seenPerName);
    if (!match) continue;
    const fill = fillActionFor(match);
    if (!fill) { diag.mark("formFill", { skipped: "no verb", field: match.field }); continue; }
    const entered = await withTypingWindow("formFill", () => applyFill(fill, "formFill", diag));
    match.done = true;
    if (entered) filled.push({ field: match.field, action: fill.action });
    else notEntered.add(match);
    // RE-ANCHOR AND RESTART, because `applyFill` ends by moving to the top, so the
    // caret is back at the end of the document and this walk's position is gone. Resuming from there
    // would silently re-examine the tail and miss everything before it, which is how the first version
    // filled one field of two and reported the other `unbound`.
    //
    // Restarting is O(fields x stops) and that is the right trade: the walk is a few keystrokes per stop
    // against a capture already measured in minutes, and a fill that quietly skips a field submits a form
    // in a state the config does not describe.
    await anchorForConfiguredPass("formFillReanchor", diag);
    tracker = { previous: "", repeats: 0 };
    seenPerName.clear();
  }

  // RAN OUT OF STEPS and RAN OUT OF PAGE must not be the same evidence, and the loop bound alone makes
  // them so: both leave fields `unbound`. The budget is a TOTAL across restarts — each fill re-anchors and
  // re-walks — so a form with many fields can reach it while every field it named still exists. Saying
  // which happened is the difference between "your config names a field this page does not have" and
  // "this tool gave up", and those need opposite fixes.
  if (step >= MAX_FILL_STOPS) diag.mark("formFill", { stopped: "budget", steps: step, cap: MAX_FILL_STOPS });
  const unbound = wanted.filter((field) => !field.done || notEntered.has(field)).map((field) => field.field);
  // SPREAD, because `openBeforeFilling` has already recorded `open` here.
  interaction.formFill = { ...(interaction.formFill || {}), state: formState.state, filled, unbound };
  diag.mark("formFill", { state: formState.state, filled: filled.length, unbound });
  return { filled, unbound, notEntered: notEntered.size > 0 };
}

/**
 * One step of the form-field quick-nav, reporting what NVDA said about where it landed.
 * FORWARD, and the reason is measured rather than reasoned — the first version of this comment argued
 * the opposite and was wrong.
 *
 * `anchorToTop` is named for the mode it restores, not the position: it presses Escape and then
 * **Control+End**, so the caret sits at the END of the document. That reads like an argument for walking
 * BACKWARDS, and it is not: NVDA's quick navigation WRAPS, so `moveToNextFormField` from the end lands on
 * the first field and walks the page in reading order. Switching to `moveToPreviousFormField` was tried on
 * a W3C tutorial page with eight form fields and filled ZERO, against one for the forward walk.
 *
 * The lesson is the change itself. Two things were altered at once — the direction and the re-anchoring
 * below — and the result got worse, which made neither attributable. The re-anchoring was the fix that had
 * actually been diagnosed; the direction was a guess riding along with it.
 *
 * The command is read off `nvda` here rather than passed in: guidepup owns that type, and describing it
 * at this boundary would be a second spelling of somebody else's contract.
 *
 * @param {string} label
 * @returns {Promise<string>}
 */
async function advanceToNextField(label: string): Promise<string> {
  const before = ((await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, label).catch(() => [])) || []).length;
  await withTimeout(nvda.perform(nvda.keyboardCommands.moveToNextFormField), NAV_TIMEOUT_MS, label)
    .catch((e) => { passErrors.push({ step: `the ${label} walk`, message: errMsg(e) }); });
  const log = (await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, label).catch(() => [])) || [];
  return log.slice(before).map((x: unknown) => String(x).trim()).filter(Boolean).join(" ");
}

/**
 * Which unfilled spec, if any, this announcement satisfies — including the `nth` bookkeeping.
 *
 * `nth` counts the controls matching that NAME as they are ENCOUNTERED, which is the only counting a
 * one-pass walk can do and is also how the draft assigned the numbers. Kept here rather than inline so the
 * loop above reads as a narrative and this fiddly part is nameable.
 */
/**
 * @param {string} announced
 * @param {({field: string, within?: string, nth?: number, done: boolean}
 *   & {value?: string, choose?: string, check?: boolean})[]} wanted
 * @param {Map<string, number>} seenPerName
 * @returns {({field: string, within?: string, nth?: number, done: boolean}
 *   & {value?: string, choose?: string, check?: boolean})|null}
 */
function nextMatchFor(announced: string, wanted: ({ field: string; within?: string; nth?: number; done: boolean; } &
    { value?: string; choose?: string; check?: boolean; })[], seenPerName: Map<string, number>): ({ field: string; within?: string; nth?: number; done: boolean; } &
{ value?: string; choose?: string; check?: boolean; }) | null {
  for (const field of wanted) {
    if (field.done) continue;
    if (!matchesFieldName(announced, field.field)) continue;
    if (!matchesWithin(announced, field.within)) continue;
    if (field.nth === undefined) return field;
    const seen = (seenPerName.get(field.field) ?? 0) + 1;
    seenPerName.set(field.field, seen);
    if (seen === field.nth) return field;
    // Counted but not ours: a LATER spec for the same name may want this one, so the walk continues
    // rather than consuming the landing.
    return null;
  }
  return null;
}

/** A11-1122: a configured pass that submitted nothing after one of its own keys failed did not do its work. */
function noteConfiguredFailure(interaction: Record<string, Untyped>, diag: Diag): void {
  const [failure] = passErrors;
  if (!failure) return;
  diag.mark("configuredFormError", { ...failure, errors: passErrors.length });
  if (!interaction.formFill?.submitted) noteFailure(interaction, "formChanges", failure);
}

/** Opening left the page's site, so there is no form here to fill or submit. */
function declineAfterOpening({ formState, interaction, diag, open }: {
        formState: { state: string; }; interaction: Untyped; diag: Diag; open: OpenRecord;
    }) {
  diag.mark("configuredForm", { submitted: false, why: "the control named to open left the page's site", open });
  interaction.formFill = { ...(interaction.formFill || {}), state: formState.state, submitted: false };
}

/** What opening a named control does to the screen reader, so it can be driven against a fake page. */
export type OpenIo = DisclosureIo & {
  /** Put the cursor at the top, in browse mode. */
  anchor: () => Promise<void>;
  /** One step of the form-field walk: what was announced where it landed. */
  advance: ((label: string) => Promise<string>) & { typedStop?: () => unknown };
  restore: (label: string, diag: Diag) => Promise<void>;
};

/** What an anchor reads and does, so a test can drive it. */
type AnchorSeams = {
  readFocus?: () => Promise<FocusDescriptor>;
  readNodeId?: () => Promise<number | null>;
  anchor?: (holdEscape: () => Promise<boolean>) => Promise<void>;
};

/**
 * Put the cursor at the top for a step of the configured pass, pressing Escape only when `decideEscape` says NVDA may
 * be in focus mode (A11-748, A11-852). The pass shows a panel with `open:` and then walks inside it; an Escape sent
 * while NVDA is in browse mode can only reach the page, which closes a panel that closes on Escape.
 * It never blurs: a blur takes focus out of the panel. Its Escape is not held for the start dialog (A11-820).
 * MARKED EVERY TIME, so "sent none" and "never ran" cannot read the same.
 */
export async function anchorForConfiguredPass(
  where: string, diag: Diag, {
    readFocus = readFocusDescriptor, readNodeId = readFocusedNodeId, anchor = anchorToTop,
  }: AnchorSeams = {},
): Promise<void> {
  let decision: EscapeDecision = { verdict: "unknown", send: true, alreadyBrowse: false, node: null };
  await anchor(async () => {
    decision = await decideEscape(readFocus, readNodeId, passModeMemory);
    return !decision.send;
  });
  // NVDA took the Escape, or was in browse mode already. Anything but a field forgets: focus has moved.
  passModeMemory.browseOn = decision.node;
  const { verdict, send: sent, alreadyBrowse } = decision;
  diag.mark("configuredEscape", { where, verdict, sent, alreadyBrowse });
}

/** The typed-key latch of the configured pass in flight: reset when `runConfiguredForm` starts. */
const passTypedLatch: TypedLatch = { entries: null };
/** The steps of the configured pass in flight whose key failed: reset when `runConfiguredForm` starts. */
const passErrors: ProbeFailure[] = [];
/** Where the configured pass in flight knows NVDA is in browse mode: reset when it starts, and after each activation. */
const passModeMemory: ModeMemory = { browseOn: null };

/** The guarded advance of a walk of the configured pass, wired to the live NVDA, page and input watch. */
function liveGuardedAdvance(where: string, diag: Diag): GuardedAdvance {
  return guardedAdvance(where, {
    press: advanceToNextField,
    typed: () => (inputWatch ? unexpectedInput(inputWatch.entries()) : []),
    mark: (event, fields) => diag.mark(event, fields),
  }, passTypedLatch);
}

/** The focused element's DOM node (through shadow roots and frames), which says whether focus is where it was. */
async function readFocusedNodeId(): Promise<number | null> {
  guardSession ??= openPageSession();
  const active = await guardSession.send("Runtime.evaluate", { expression: DEEP_ACTIVE_ELEMENT_EXPRESSION });
  const objectId = active?.result?.objectId;
  if (!objectId) return null;
  const tree = await guardSession.send("Accessibility.getPartialAXTree", { objectId, fetchRelatives: false });
  const node = tree?.nodes?.[0]?.backendDOMNodeId;
  return typeof node === "number" ? node : null;
}

/** The restore after `open:`: the buffer is rebuilt (the shown fields must be in it), then the guarded anchor. */
async function restoreAfterOpen(label: string, diag: Diag) {
  await refreshBrowseBuffer(diag);
  await anchorForConfiguredPass(label, diag);
  diag.mark(label + "BrowseRestored", { via: "anchorForConfiguredPass" });
}

/** The configured pass's io: every anchor of it is the guarded one, so none shuts a panel that closes on Escape. */
function liveOpenIo(diag: Diag, where: string): OpenIo {
  return {
    ...LIVE_DISCLOSURE_IO,
    anchor: () => anchorForConfiguredPass(where, diag),
    advance: liveGuardedAdvance(where, diag),
    restore: restoreAfterOpen,
  };
}

/**
 * Walk the form fields from the top until the cursor is on the button of that name: quick navigation reaches
 * buttons, which is how `submit:` is found too. The walk ends where the fill's does (`formWalkEnd`): an unchanged
 * announcement alone is not the end of the page. A field of the same name is walked past, and reported only when no button has the name.
 */
async function walkToNamedControl(name: string, deadline: number, io: OpenIo): Promise<{ announced: string } | { why: string }> {
  let notAButton: string | null = null;
  const landed = await walkFormFields("configuredOpen", deadline, io, (announced) => {
    if (namesButton(announced, name)) return announced;
    if (matchesFieldName(announced, name)) notAButton = announced;
    return undefined;
  });
  if ("found" in landed) return { announced: landed.found };
  if (landed.why === "deadline") return { why: "deadline" };
  return notAButton ? { announced: notAButton } : { why: "the named control to open was not found" };
}

/** The record of `open:`, and what the press announced: empty when nothing was pressed. */
export type Opening = { record: OpenRecord; announced: string };

async function pressNamedControl(control: string, interaction: Record<string, Untyped>, io: OpenIo): Promise<Opening> {
  let pressed = false;
  let announced = "";
  try {
    // The press can move focus, and NVDA turns focus mode on when it does: forget where it was in browse mode.
    passModeMemory.browseOn = null;
    announced = await io.press("configuredOpen");
    pressed = true;
    return { record: openRecord({ control, after: await io.readFocus(interaction) }), announced };
  } catch (e) {
    // Recorded, never thrown: the fill still runs and says what it reached.
    return { record: openRecord({ control, pressed, error: errMsg(e) }), announced };
  }
}

async function findAndOpen(control: string, { interaction, deadline }: { interaction: Record<string, Untyped>; deadline: number; }, io: OpenIo): Promise<Opening> {
  const landed = await walkToNamedControl(control, deadline, io);
  const leave = (found: boolean, why: string) => ({ record: notPressed({ control, found, why }), announced: "" });
  if ("why" in landed) return leave(false, landed.why);
  const verdict = openVerdict(landed.announced);
  if (verdict === "already-open") return leave(true, "already open");
  if (verdict === "not-a-button") return leave(true, "not a button: pressing it could leave the page");
  return pressNamedControl(control, interaction, io);
}

/**
 * Press the control a forms config named in `open:`, once, before any field is looked for (A11-639). It is left
 * open: the re-read after the submit needs the fields it showed.
 */
export async function openBeforeFilling(control: string, { interaction, deadline, diag }: {
        interaction: Record<string, Untyped>; deadline: number; diag: Diag;
    }, io: OpenIo = liveOpenIo(diag, "configuredOpenWalk")): Promise<Opening> {
  try {
    const opening = await findAndOpen(control, { interaction, deadline }, io);
    diag.mark("configuredFormOpen", opening.record);
    interaction.formFill = { ...(interaction.formFill || {}), open: opening.record };
    return opening;
  } finally {
    // ALWAYS. Focus may have moved into a revealed text box, which turns focus mode on, and the browse buffer
    // has to be rebuilt or the fields just shown are not in it.
    await io.restore("configuredOpen", diag);
  }
}

/**
 * Fill a form as the config declared, then activate the control it named — one declared state, end to end.
 *
 * The submit is SEPARATE from the fill and deliberately so: a fill that bound nothing must not go on to
 * press submit. An empty form submitted looks exactly like a configured form whose names all drifted, and
 * the evidence would then be attributed to a state nobody described — the failure this whole states model
 * exists to remove.
 */
/**
 * @param {{formState: {state: string, submit: string, fields: {field: string, within?: string, nth?: number}[]},
 *   interaction: Record<string, unknown>, deadline: number,
 *   diag: Diag, open?: OpenRecord}} args
 */
async function probeConfiguredForm({ formState, interaction, deadline, diag, open }: {
        formState: { state: string; submit: string; open?: string; fields: { field: string; within?: string; nth?: number; }[]; };
        interaction: Record<string, unknown>; deadline: number;
        diag: Diag; open?: OpenRecord;
    }) {
  // Beside every mark: "no configured field was found" means something else when the control that shows the
  // fields was never pressed (A11-639).
  const opened = open ? { open } : {};
  const { filled, unbound, notEntered } = await fillFormState({ formState, interaction, deadline, diag });
  if (passTypedLatch.entries) {
    diag.mark("configuredForm", { submitted: false, why: "a key was typed into the page; the pass stopped", ...opened });
    interaction.formFill = { ...(interaction.formFill || {}), submitted: false };
    return;
  }
  if (filled.length === 0) {
    // Not an error, and not a submit either. It is REPORTED, because "no field the config named exists on
    // this page" is a real answer — a page that changed, a name that drifted, or a control with no
    // accessible name, which is the 4.1.2 finding the addressing scheme turns on.
    const why = notEntered ? "focus mode could not be entered for a configured field" : "no configured field was found on this page";
    diag.mark("configuredForm", { submitted: false, why, unbound, ...opened });
    interaction.formFill = { ...(interaction.formFill || {}), submitted: false };
    return;
  }
  const found = await findSubmitControl(formState, deadline, liveOpenIo(diag, "configuredSubmit"));
  if ("why" in found) {
    if (found.why === "deadline") { diag.mark("configuredForm", { submitted: false, why: "deadline", ...opened }); return; }
    diag.mark("configuredForm", { submitted: false, why: "the named submit control was not found", submit: formState.submit, ...opened });
    interaction.formFill = { ...(interaction.formFill || {}), submitted: false };
    return;
  }
  // The SAME delta machinery the opportunistic probe uses, so a configured submission and an
  // opportunistic one produce evidence of identical shape. Two spellings of "what happened after
  // submit" is the fact-stated-twice defect, and a rule reading one would silently ignore the other.
  passModeMemory.browseOn = null; // As after `open:`: the page may move focus on submit.
  await activateAndCaptureDelta(found.announced, interaction, "submit");
  diag.mark("configuredForm", {
    submitted: true, via: formState.submit, submitRole: found.role, filled: filled.length, unbound, ...opened,
  });
  interaction.formFill = { ...(interaction.formFill || {}), submitted: true };
}

/** Walk the form fields from the top once, calling `visit` on each announcement until it answers or the walk ends. */
async function walkFormFields<T>(
  label: string, deadline: number, io: Pick<OpenIo, "anchor" | "advance">, visit: (announced: string) => T | undefined,
): Promise<{ found: T } | { why: "deadline" | "end" | "typed" }> {
  await io.anchor();
  const tracker: FormWalkTracker = { previous: "", repeats: 0 };
  for (let step = 0; step < MAX_FILL_STOPS; step += 1) {
    if (Date.now() > deadline) return { why: "deadline" };
    const announced = await io.advance(label);
    if (io.advance.typedStop?.()) return { why: "typed" };
    if (formWalkEnd(announced, tracker)) break;
    const found = visit(announced);
    if (found !== undefined) return { found };
  }
  return { why: "end" };
}

/**
 * Find the control `submit:` named, and leave the cursor on it (A11-749). A BUTTON of that name wins: a search box
 * and its button can both be called "Search", and Enter in the box is not the submit the config described. Only
 * when no button has the name is the first other control of it taken, which is a form with no button that submits
 * on Enter in its box. The opener is skipped in both passes, as A11-639 decided.
 */
export async function findSubmitControl(
  formState: { submit: string; open?: string }, deadline: number, io: Pick<OpenIo, "anchor" | "advance">,
): Promise<{ announced: string; role: "button" | "not-a-button" } | { why: "deadline" | "end" | "typed" }> {
  const SUBMIT_WALK = "configuredSubmit";
  let metOtherControl = false;
  const named = (announced: string) => !isTheOpener(announced, formState.open) && matchesFieldName(announced, formState.submit);
  const button = await walkFormFields(SUBMIT_WALK, deadline, io, (announced) => {
    if (!named(announced)) return undefined;
    if (namesButton(announced, formState.submit)) return announced;
    metOtherControl = true;
    return undefined;
  });
  if ("found" in button) return { announced: button.found, role: "button" };
  if (button.why === "deadline" || button.why === "typed" || !metOtherControl) return button;
  const other = await walkFormFields(SUBMIT_WALK, deadline, io, (announced) => (named(announced) ? announced : undefined));
  return "found" in other ? { announced: other.found, role: "not-a-button" } : other;
}

/**
 * How many form fields to walk while filling. The sweep's own cap, for the same reason.
 *
 * A page with a hundred fields is real, and a bound that is too small silently fills SOME of a form —
 * which submits a half-filled form and reports whatever that produced, an answer worse than refusing.
 */
const MAX_FILL_STOPS = 150;

/**
 * Put ONE control into the state the config asked for.
 *
 * Focus mode is entered for the keystrokes and left afterwards, every time, and that is not defensive tidying: focus
 * mode makes NVDA's single-letter quick-nav keys TYPE THEMSELVES INTO THE PAGE, which ran for 2,122 captures with every
 * check green. Both ways are NVDA+Space (`fillInFocusMode`, A11-852): Escape does not leave a focus mode turned on by hand.
 *
 * @param {{action: string, text?: string, option?: string, to?: boolean}} fill
 */
/**
 * @param {{action: string, text?: string, option?: string, to?: boolean}} fill
 * @param {string} label
 * @param {Diag} diag
 * @returns false when focus mode could not be entered, so the field was not touched
 */
async function applyFill(fill: { action: string; text?: string; option?: string; to?: boolean; }, label: string, diag: Diag): Promise<boolean> {
  return fillInFocusMode(label, () => sendFillKeys(fill, label, diag), liveFillSeams(label, diag), passModeMemory);
}

function liveFillSeams(label: string, diag: Diag): FillSeams {
  return {
    toggle: async () => { await withTimeout(nvda.perform(nvda.keyboardCommands.toggleBetweenBrowseAndFocusMode), NAV_TIMEOUT_MS, label); },
    readDocumentOrigin,
    readNodeId: readFocusedNodeId,
    returnToTop: async () => {
      await refreshBrowseBuffer(diag);
      await anchorToTop(async () => true);
    },
    mark: (event, fields) => diag.mark(event, fields),
  };
}

async function sendFillKeys(fill: { action: string; text?: string; option?: string; to?: boolean; }, label: string, diag: Diag): Promise<void> {
  // A11-1122: a fill goes on past a key that failed, and says so. Never the text in a message: it may be a secret.
  const failed = (e: unknown) => {
    const text = String(fill.text ?? fill.option ?? "");
    passErrors.push({ step: `the ${label} fill`, message: text ? errMsg(e).replaceAll(text, "the text") : errMsg(e) });
  };
  if (fill.action === "type") {
    // Select-all first, because a field may carry a value already — a browser-restored entry, or one
    // this run typed in an earlier state. Appending to it would submit something the config does not
    // describe, and an EMPTY value is the whole point of an error state: "clear this field" is how a
    // validation error is produced, and it cannot be expressed by typing nothing into a full field.
    await withTimeout(nvda.press("Control+a"), NAV_TIMEOUT_MS, label).catch(failed);
    await withTimeout(nvda.press("Delete"), NAV_TIMEOUT_MS, label).catch(failed);
    if (fill.text !== "") {
      await withTimeout(nvda.type(String(fill.text)), typeBoundMs(String(fill.text), NAV_TIMEOUT_MS), label).catch(failed);
    }
  } else if (fill.action === "toggle") {
    // Space toggles a checkbox and selects a radio. The config says which STATE it wants, and the
    // control announces the state it is in, so `toggleIfNeeded` reads it rather than pressing blindly —
    // pressing Space on a checkbox already checked turns it OFF, and the config would then describe the
    // opposite of what was submitted.
    await toggleIfNeeded(Boolean(fill.to), label, diag);
  } else if (fill.action === "choose") {
    // Typing the option's first characters is how a combo box is driven from the keyboard, and it is
    // what a keyboard user does. Arrowing blindly would depend on the option ORDER, which is a fact
    // about the page rather than about the config.
    await withTimeout(nvda.type(String(fill.option)), typeBoundMs(String(fill.option), NAV_TIMEOUT_MS), label).catch(failed);
    await withTimeout(nvda.press("Enter"), actBoundMs(NAV_TIMEOUT_MS), label).catch(failed);
  }
}

/**
 * Press Space only when the control is not already in the state we want.
 *
 * NVDA announces `checked` / `not checked` as a state on the control, so the current value is readable and
 * a blind press is unnecessary. It is also wrong: pressing Space on an already-checked box unchecks it, so
 * a config asking for `check: true` would submit `false` and the report would describe a form that was
 * never filled that way.
 */
/**
 * @param {boolean} want
 * @param {string} label
 * @param {Diag} diag
 */
async function toggleIfNeeded(want: boolean, label: string, diag: Diag) {
  const announced = String((await withTimeout(nvda.lastSpokenPhrase(), QUERY_TIMEOUT_MS, label)
    .catch(() => "")) || "");
  // `not checked` must be tested BEFORE `checked`, because it contains it. Getting that order wrong is
  // the same shape as a role list where a shorter role shadows a longer one.
  const isOn = /\bnot (?:checked|selected|pressed)\b/i.test(announced)
    ? false
    : /\b(?:checked|selected|pressed)\b/i.test(announced) ? true : null;
  if (isOn === want) {
    diag.mark("formFillToggle", { skipped: "already in the requested state", want });
    return;
  }
  // `null` means the state was not announced. Press anyway and RECORD the uncertainty, rather than
  // skipping: a control whose state we cannot read is more likely to need the press than not, and the
  // mark is what lets a reader tell that case from a confident one.
  if (isOn === null) diag.mark("formFillToggle", { stateUnreadable: true, announced: announced.slice(0, 60) });
  await withTimeout(nvda.press("Space"), actBoundMs(NAV_TIMEOUT_MS), label).catch(() => undefined);
}

/** `landOnControl` found focus still in a field, so it asked the page nothing (A11-913). */
export const KEY_NOT_PRESSED = Symbol("keyNotPressed");
/** The `skipped` of that probe's mark, and the `why` of its channel in `observed`. */
const KEY_NOT_PRESSED_WHY = "focus stayed in a field, so the probe pressed no key to reach its control";

/** The probes that mark themselves under their channel's name. The sweeps and the walk record how they ended. */
const PROBE_CHANNELS = ["dialogEscape", "arrowNavigation", "typedFeedback", "focusContext", "focusReveal", "routeChange"];

type ProbeMark = { event?: string; skipped?: unknown; error?: unknown; why?: unknown; failed?: unknown };

/**
 * The `failed` of a probe's mark (A11-1122), when a key of ours failed and left the question unasked. A MARK and not a
 * throw: the probe's flow, its keys and what it returns stand, and `observed` says the channel is not the page's answer.
 */
function failedBy(channel: string, message: string | undefined, leftUndone: boolean = true): { failed?: ProbeFailure } {
  return message !== undefined && leftUndone ? { failed: { step: `the ${channel} probe`, message } } : {};
}

/** Why this probe's mark says the page was never asked, or `undefined` when it was. */
function whyNotAsked({ skipped, error, why }: ProbeMark): string | undefined {
  if (skipped === "reloadFailed" || skipped === "emptyAfterReload") return `the page could not be loaded again before the probe: ${String(why)}`;
  if (skipped === KEY_NOT_PRESSED_WHY) return KEY_NOT_PRESSED_WHY;
  if (typeof skipped === "string" && skipped.startsWith(BARE_PAGE_WHY_START)) return skipped;
  if (skipped === "deadline") return "the capture ran out of time before the probe could ask the page";
  return error === undefined ? undefined : `the probe threw before it could answer: ${String(error)}`;
}

/**
 * `asked` alone would read as "the page answered nothing" for a probe that never got an answer: its control was not
 * reached, its time ran out or it threw (A11-913). A probe's LAST mark speaks for it: an earlier attempt's is not this one's.
 */
export function recordLandingsNotMade(observed: Record<string, Observation>, entries: readonly ProbeMark[]) {
  const last = new Map(entries.map((entry) => [entry.event, entry]));
  for (const channel of PROBE_CHANNELS) {
    const mark = last.get(channel) ?? {};
    const why = whyNotAsked(mark);
    // A probe that threw, or whose own key failed, did not do its work: an error of ours, not the page's answer.
    const failed = (mark.failed as ProbeFailure | undefined)
      ?? (mark.error === undefined ? undefined : { step: `the ${channel} probe`, message: String(mark.error) });
    if (failed) observed[channel] = { ...notObserved(why ?? `${failed.step} failed: ${failed.message}`), failed };
    else if (why) observed[channel] = notObserved(why);
  }
}

/** What a landing leaves for the probe's exit: the control it reached, and the document it toggled focus mode on. */
export type Landing = { field: string | null; toggledOn?: { origin: number | null }; error?: string };

/**
 * Quick-navigate to a control of the given kind and put NVDA into focus mode on it.
 *
 * THE STEP I SKIPPED, AND THE CAPTURE SAID SO. `probeArrowNavigation` and `probeTypedFeedback` first read
 * "wherever the focus probe finished", which is wherever the tab ring ENDS — on these pages, a furniture
 * link at the bottom. Measured 2026-09-01: the arrow probe recorded
 * `focusBefore: "Annual review 2019 02, link"` and its arrows navigated the DOCUMENT, identically on both
 * variants; the typing probe recorded `typed: false` because its guard correctly refused a link. The
 * register said this outright — *"route in `moveToNextRadioButton` to land, then raw arrows"* — and it is
 * the part it called the digging.
 *
 * Quick navigation is BROWSE MODE by definition, so landing alone gives a virtual caret and no DOM focus.
 * `toggleBetweenBrowseAndFocusMode` is used rather than Enter because Enter ACTIVATES: on a radio it would
 * select an option, which is a state change this probe is supposed to observe rather than cause.
 *
 * Returns what the control announced, null if none of that kind is on the page, or `KEY_NOT_PRESSED` when focus
 * stayed in a field (A11-913). Those are different answers from "the arrows did nothing",
 * which is why the caller checks it.
 *
 * @param {{ to: any, label: string, interaction: any, diag: Diag, landing?: Landing }} ctx `landing` is filled in.
 */
export async function landOnControl({ to, label, interaction, diag, io = LIVE_BROWSE_MODE_IO, landing }: { to: Untyped; label: string; interaction: Untyped; diag: Diag; io?: GuardIo; landing?: Landing; }) {
  const K = nvda.keyboardCommands;
  // From the TOP, because quick navigation searches forward from the caret and cannot reach an element
  // the caret is already on -- the rule `sweepEveryStructuralType` records for landmarks and which is
  // true of every type in both directions.
  await anchorToTop(startDialogHold(label + "Landing", diag).shouldHold);
  // A11-913: the anchor scrolled to the top, which is when a page may focus a field and take this key as text.
  if (!(await keyGuard(label + "Landing", diag, io)()).allowed) {
    diag.mark(label + "Landing", { landed: null, why: "focus stayed in a field, so the quick-navigation key was not pressed" });
    return KEY_NOT_PRESSED;
  }
  const before = ((await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, label)) || []).length;
  const swallowed: string[] = [];
  const failed = (e: unknown) => { swallowed.push(errMsg(e)); };
  await withTimeout(nvda.perform(to), NAV_TIMEOUT_MS, label).catch(failed);
  const log = (await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, label)) || [];
  const landed = log.slice(before).map((x: unknown) => String(x).trim()).filter(Boolean).join(" ");
  if (!landed) {
    // A11-1122: a key that failed found nothing, which says nothing about the page. The caller reads `landing.error`.
    if (swallowed.length && landing) landing.error = swallowed[0];
    diag.mark(label + "Landing", { landed: null, ...(swallowed.length ? { error: swallowed[0] } : { why: "no control of this kind on the page" }) });
    return null;
  }
  // Into focus mode, so the keys that follow reach the APPLICATION rather than NVDA's browse-mode scripts.
  const origin = (await io.readDocumentOrigin?.().catch(() => null)) ?? null;
  await withTimeout(nvda.perform(K.toggleBetweenBrowseAndFocusMode), NAV_TIMEOUT_MS, label)
    .then(() => { if (landing) landing.toggledOn = { origin }; }, failed);
  const focused = await reportFocusedControlWithRetry(interaction);
  if (landing) landing.field = focused || landed;
  diag.mark(label + "Landing", { landed: landed.slice(0, 80), focused, ...(swallowed.length ? { swallowed } : {}) });
  return focused;
}

/**
 * The title to compare, for `probeFocusContext` (3.2.1), `probeTypedFeedback` (3.2.2) and
 * `probeRouteChange` (2.4.2) alike — known-gaps.md §44.
 *
 * `reportedTitle` returns the LAST THING NVDA SAID, which is the title only if nothing else spoke in
 * between. On `design-system.service.gov.uk/components/checkboxes/` a search autocomplete's live region
 * fired on focus and substituted `"No search results"` for the real title, and 3.2.1 reported a false
 * context change on a page that had none. `document.title` cannot be confused with anything else that
 * spoke, so it is read here and used whenever the CDP target it came from is one this capture actually
 * confirmed.
 *
 * NVDA's own report is kept BESIDE it as a diagnostic, not discarded: what a screen-reader user actually
 * HEARS when they ask for the title is this project's whole subject, and the two diverging is itself
 * evidence -- of exactly this defect, on every page it still occurs. `titleSourceVerdict` (capture-pure.ts)
 * is the pure decision of which one to trust, reusing `focusTargetIsSuspect` rather than inventing a THIRD
 * answer to "is this the right document" -- that question is already `censusTargetIsSuspect`'s
 * (packages/evidence/src/verify.ts) and this function's own worker-side twin's to answer.
 *
 * @param {Diag} diag
 */
async function currentTitle(diag: Diag) {
  const dom = await documentTitle();
  const spoken = await reportedTitle(diag);
  const verdict = titleSourceVerdict({
    domTitle: dom.title, spokenTitle: spoken, targetMatch: dom.targetMatch, candidates: dom.candidates,
  });
  diag.mark("titleSource", { ...verdict, targetMatch: dom.targetMatch, candidates: dom.candidates });
  return verdict.title;
}

/** The title a probe compares after its key. A paced capture (A11-1126) waits first, so it is read just before the key. */
async function titleBeforeKey(diag: Diag): Promise<string> {
  await pacedWait();
  return currentTitle(diag);
}

/**
 * 3.2.1 On Focus — does merely FOCUSING a control change the page's context?
 *
 * WCAG's failure is a control that navigates, opens a window or moves focus elsewhere the moment it
 * receives focus, with no action from the user. The part a screen reader can observe is the page TITLE,
 * read exactly as `probeRouteChange` reads it for 2.4.2 and as `probeTypedFeedback` now reads it for
 * 3.2.2 — the sibling criterion, on input rather than focus.
 *
 * ONE Tab, deliberately, and not a walk. `probeFocusOrder` already walks the tab order and its channel is
 * a list of strings that 28 files read; adding a title per stop would change that shape for all of them.
 * This asks a different question of the first control instead, which is where a page that does this
 * usually does it — and keeps the cost to two title reads rather than one per stop.
 *
 * The title is read AFTER the focus announcement settles. Reading it immediately races the page's own
 * navigation and returns the OLD title on a page that did change context, which reports conformance for
 * the failure — the same trap `probeTypedFeedback`'s comment records.
 *
 * @param {{ interaction: Record<string, any>, deadline: number, diag: any }} ctx
 */
export async function probeFocusContext({ interaction, deadline, diag, prepare, loadBeforeEveryProbe }: { interaction: Record<string, Untyped>; deadline: number; diag: Untyped; prepare?: (() => Promise<unknown>) | undefined; loadBeforeEveryProbe?: boolean | undefined; }) {
  const mark = (fields: Record<string, unknown>) => diag.mark("focusContext", fields);
  const escape = escapeHoldFor(diag.entries, liveEscapeReads(), (fields) => diag.mark("focusContextEscapeHeld", fields));
  try {
    if (Date.now() > deadline) { mark({ skipped: "deadline" }); return null; }
    const reload = await loadBeforeProbe({ diag, prepare, loadBeforeEveryProbe, event: "contextStartReload" });
    if (reload.error) { mark({ skipped: "reloadFailed", why: reload.error }); return null; }
    await anchorToTop(escape.shouldHold);
    // WHERE DID THIS WALK START FROM? — the same §43 exposure `probeFocusOrder` and `probeFocusReveal`
    // share, and `probe-side-effects.md`'s finding that this probe never had the fix either. `anchorToTop`
    // resets the caret and NVDA's mode, never DOM focus, so the first Tab below moves relative to
    // whatever an earlier probe left focused.
    // `resetFocusToDocumentStart` blurs it and brackets the resulting `focusout` out of the focus-event
    // log, exactly as `probeFocusReveal` already does.
    const startedFrom = await reportFocusedControlWithRetry(interaction);
    const focusReset = focusResetOutcome(await resetFocusToDocumentStart());
    const titleBefore = await titleBeforeKey(diag);
    const { control, titleAfter, stops, swallowed, reached, leftPage } = await walkToContextChange({ interaction, diag, titleBefore });
    const leftAt = leftPage && { leftPage };
    const noControlWhy = leftPage ? "focus left the page at the first Tab" : "nothing focusable on this page";
    if (!control) {
      // NOTHING FOCUSABLE is not "the context did not change" — nothing was focused, so the question was
      // never asked. Nulls, for the reason every absence in this file is a null rather than an empty
      // string: an empty title reads as a title that stayed the same, which is the conformant answer.
      mark({ focused: false, why: noControlWhy, startedFrom, focusReset, ...leftAt, ...failedBy("focusContext", swallowed[0]) });
      return { focused: false, control: "", titleBefore: null, titleAfter: null };
    }
    // Every read the same, with keys that failed: no Tab is shown to have moved focus (A11-1122).
    mark({ focused: true, control, stops, titleBefore, titleAfter, startedFrom, focusReset, ...leftAt, ...(swallowed.length ? { swallowed } : {}),
      ...failedBy("focusContext", swallowed[0], reached.size < 2 && titleBefore === titleAfter) });
    return { focused: true, control, titleBefore, titleAfter };
  } catch (e) {
    // A11-1151: a lost browser is the capture's fault, not this probe's: swallowed here, its load would also leave no mark.
    if (faultCode(e) === FAULT.BROWSER_LOST) throw e;
    // A probe that threw and a page that changed nothing are opposite findings, and this file has paid a
    // corpus for making them the same silence.
    mark({ error: errMsg(e) });
    interaction.sweepLog.push(`focusContext ERROR ${errMsg(e)}`);
    return null;
  } finally {
    await restoreBrowseMode("focusContext", diag, escape.shouldHold);
  }
}

/**
 * `probeFocusContext`'s Tabs, up to `FOCUS_CONTEXT_STOPS`: to the first that changes the title, or to where focus leaves the
 * page (A11-1244). `control` and `titleAfter` are the last stop IN the page, `""` and `titleBefore` where there was none.
 * `stops` is the index of the Tab the walk ended at. In `request`, `interaction` takes the reads' errors and `diag` the title's mark.
 *
 * WALK THE TAB ORDER, do not press Tab once. The first version pressed once and every one of its 28 corpus cases came back
 * BLIND: the FIRST focusable thing on a page is almost never the control you mean. `page()` gives every corpus page
 * furniture — a skip link, a nav list — so one Tab lands there and the field's `focus` handler never runs.
 * `capture-real-pages` records the same fact about `probeNavigation`: "on essentially every real page the first link IS the
 * skip link". Walking is also the truer reading of 3.2.1, which is about ANY control that changes context on focus.
 */
async function walkToContextChange(request: ContextWalkRequest): Promise<ContextWalk> {
  const walk: ContextWalk = { control: "", titleAfter: request.titleBefore, stops: 0, leftPage: null, swallowed: [], reached: new Set() };
  for (; walk.stops < FOCUS_CONTEXT_STOPS; walk.stops += 1) {
    await withTimeout(nvda.press("Tab"), NAV_TIMEOUT_MS, "focusContext").catch((error) => { walk.swallowed.push(errMsg(error)); });
    if (!(await takeContextStop(walk, request))) break;
  }
  return walk;
}

/**
 * Reads where the last Tab of `walk` landed and answers whether to press another: not once the title differs from
 * `titleBefore`, as reporting a later control would name one that did not move the user. `interaction` and `diag` are the walk's. The browser's own
 * controls follow the page's last stop and NVDA reads them like any other, so the page is asked whether it still has focus.
 *
 * The read is retried for the reason its sibling in `probeFocusReveal` is: this is a loop of up to eight pure reads,
 * `reportFocusedControl` throws on a timeout at a measured 1 in 20, and a throw abandons the whole walk rather than one stop.
 */
async function takeContextStop(walk: ContextWalk, { interaction, diag, titleBefore }: ContextWalkRequest): Promise<boolean> {
  const focused = await reportFocusedControlWithRetry(interaction);
  const { inPage } = await focusedElementIdentity();
  const leftPage = leftPageBy(focused, inPage);
  Object.assign(walk, { leftPage });
  if (!focused || leftPage) return false;
  walk.reached.add(focused);
  const titleAfter = await currentTitle(diag);
  Object.assign(walk, { control: focused, titleAfter });
  return titleAfter === titleBefore;
}

/**
 * Type into the focused field and record what the page said BEYOND NVDA's own echo.
 *
 * The half of 3.3.1 a capture could not reach. Every existing record describes an error surfaced by
 * SUBMITTING, because that is the only moment this pipeline observed; validation that fires while typing
 * arrives with focus unmoved and only a live region can carry it, so a page can pass the first and fail
 * the second. Measured: `oninput` appears on 0 of 3,948 corpus pages against `onsubmit` on 346.
 *
 * REFUSES TO TYPE UNLESS FOCUS IS IN AN EDITABLE, and that guard is doing two jobs. It keeps the probe
 * from sending characters into whatever the focus probe happened to finish on -- a button, a link, someone
 * else's page -- and it keeps the evidence honest, because `typed: false` says "we could not ask" where a
 * bare empty `announced` would read as "the page said nothing", which IS the finding.
 *
 * THE ECHO IS SEPARATED FROM THE ANNOUNCEMENT, and without that the probe reports nothing useful. NVDA
 * echoes typed characters by default, so a silent page still produces speech; counting the echo as
 * feedback would make every page pass. `echoed` is kept rather than discarded so a future reader can see
 * the probe worked at all -- the `refreshBrowseBuffer` rule, which was inert through three green runs
 * because nothing distinguished "did not need to act" from "never ran".
 *
 * SIX DIGITS, deliberately: enough to trip a length rule, all keyboard-safe, and no character that any
 * quick-navigation script binds. It is typed as one string via guidepup's `type`, not as six `press`
 * calls, so a page debouncing on `input` sees a realistic burst.
 *
 * @param {{ interaction: any, deadline: number, diag: Diag }} ctx
 */
export async function probeTypedFeedback({ interaction, deadline, diag }: { interaction: Untyped; deadline: number; diag: Diag; }) {
  const mark = (fields: Record<string, unknown>) => diag.mark("typedFeedback", fields);
  let landing: Landing | undefined; // unset for a probe the deadline skipped: it left nothing to prove
  try {
    if (Date.now() > deadline) { mark({ skipped: "deadline" }); return null; }
    landing = { field: null };
    const focusBefore = await landOnControl({
      to: nvda.keyboardCommands.moveToNextEditField, label: "typing", interaction, diag, landing,
    });
    // Not asked, so no evidence: `typed: false` would say the page had no field to type into.
    if (focusBefore === KEY_NOT_PRESSED) { mark({ skipped: KEY_NOT_PRESSED_WHY }); return null; }
    if (!focusBefore) {
      mark({ typed: false, why: "no edit field on this page", ...failedBy("typedFeedback", landing.error) });
      // NULL, not "", for the titles: this probe never ran, and an empty string would read as a title
      // that did not change -- which is the conformant answer to a question nobody asked.
      return { typed: false, focusBefore: "", echoed: "", announced: "", titleBefore: null, titleAfter: null };
    }
    // The role test is on the ANNOUNCEMENT, because that is the only thing this layer has. NVDA says
    // "edit" for a text input and "edit, multi line" for a textarea; both are places typing belongs.
    if (!/\bedit\b/i.test(String(focusBefore ?? ""))) {
      mark({ typed: false, why: "focus is not in an editable control", focusBefore });
      return { typed: false, focusBefore, echoed: "", announced: "", titleBefore: null, titleAfter: null };
    }
    // 3.2.2 On Input: the page's TITLE either side of the keystrokes. A change of context is the thing
    // that criterion is about, and the title is the part of it a screen reader can see -- NVDA reports it
    // on demand and `probeRouteChange` already reads it the same way for 2.4.2.
    //
    // Read HERE rather than at the top of the probe, so it brackets the typing and nothing else: the
    // landing above navigates, and a title read before that would be measuring the navigation too.
    const titleBefore = await titleBeforeKey(diag);
    const before = ((await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, "typing")) || []).length;
    // WAIT FOR SPEECH TO SETTLE, do not read the log the instant `type` returns. The first version did,
    // and the consequence is the exact defect this file has a section about: a live region that DID
    // announce arrived after the read, so `announced` was empty and the page looked silent -- which IS
    // the 3.3.1 finding. A fixed wait would be the same mistake with a timer on it.
    //
    // `waitForAnnouncement` waits for something to be said and THEN for the rest of it to arrive, which
    // matters more here than anywhere else: NVDA echoes six characters first, so the page's own
    // announcement is necessarily behind them in the queue.
    let titleAfter = "";
    let typeError: string | undefined;
    const log = await typeInWindow(TYPED_PROBE_TEXT, {
      type: () => withTimeout(nvda.type(TYPED_PROBE_TEXT), typeBoundMs(TYPED_PROBE_TEXT, NAV_TIMEOUT_MS), "typing")
        // Never the typed text in a message: a field may hold a secret.
        .catch((e) => { typeError = errMsg(e).replaceAll(TYPED_PROBE_TEXT, "the text"); }),
      // The title AFTER the speech has settled, or it races the page's own announcement and returns the OLD title on
      // a page that did change context -- reporting conformance for the failure.
      heard: async () => {
        const settled = await waitForAnnouncement(before, "typing");
        titleAfter = await currentTitle(diag);
        return settled;
      },
    });
    const spoken = (await settledPhrases(log.slice(before), before, "typing")).map((x: unknown) => String(x).trim()).filter(Boolean);
    // A phrase is ECHO when it is one of the characters we sent, and ANNOUNCEMENT otherwise. Compared
    // against the string actually typed rather than against a character class, so a page that legitimately
    // speaks a digit is not silently written off as an echo.
    const sent = new Set(TYPED_PROBE_TEXT.split(""));
    const echoed = spoken.filter((phrase: string) => sent.has(phrase));
    const announced = spoken.filter((phrase: string) => !sent.has(phrase)).join(" | ");
    mark({ typed: true, echoed: echoed.length, announced: announced.slice(0, 120), focusBefore,
      titleBefore, titleAfter, ...(typeError ? { swallowed: [typeError] } : {}), ...failedBy("typedFeedback", typeError, spoken.length === 0) });
    return { typed: true, focusBefore, echoed: echoed.join(" "), announced, titleBefore, titleAfter };
  } catch (e) {
    // RECORDED, never dropped. A probe that threw and a page that said nothing while being typed into are
    // opposite findings, and this file has already paid a corpus for making them the same silence.
    mark({ error: errMsg(e) });
    interaction.sweepLog.push(`typedFeedback ERROR ${errMsg(e)}`);
    return null;
  } finally {
    // ALWAYS, even on the throw path. A probe that borrowed focus mode and died still owes it back, and
    // the sweep that runs next cannot tell the difference.
    await restoreBrowseMode("typing", diag, startDialogHold("typing", diag).shouldHold, landing && { probe: "typing", ...landing });
  }
}

/**
 * Press an arrow inside whatever the focus probe last landed on, and record whether anything moved.
 *
 * THE OBSERVATION 2.1.1 ABSTAINS WITHOUT. `SHARES_ONE_TAB_STOP` refuses to decide on a radio group, tab
 * list or menu because a native one and a broken one both present ONE tab stop -- the tab ring cannot
 * separate them, and that refusal is correct. Pressing the arrow is the only thing that can.
 *
 * RIDES THE FOCUS PROBE, for the reason the dialog probe cost three captures to establish: a sweep is
 * BROWSE MODE and never moves DOM focus, and in browse mode an arrow key navigates the DOCUMENT rather
 * than the widget. An arrow pressed without focus inside the group measures the page, not the group.
 *
 * DOWN THEN RIGHT, and both are needed. NVDA and the browser map a radio group to Down/Up, a horizontal
 * tab list to Right/Left, and a menu to either -- so one key alone would report a working horizontal
 * widget as inert. Pressing both and taking the union answers "did ANY arrow move it", which is the
 * question 2.1.1 asks; distinguishing which axis works is a finer claim than the criterion needs.
 *
 * NO ESCAPE TOLL HERE, and that asymmetry with `probeDialogEscape` is deliberate rather than an oversight.
 * NVDA consumes the first ESCAPE to leave focus mode because Escape is flagged
 * `ignoreTreeInterceptorPassThrough`; arrows carry no such flag, so in focus mode they reach the
 * application directly. The focus probe has already put NVDA in focus mode by landing on the widget.
 *
 * @param {{ interaction: any, deadline: number, diag: Diag }} ctx
 */
export async function probeArrowNavigation({ interaction, deadline, diag }: { interaction: Untyped; deadline: number; diag: Diag; }) {
  const mark = (fields: Record<string, unknown>) => diag.mark("arrowNavigation", fields);
  let landing: Landing | undefined; // unset for a probe the deadline skipped: it left nothing to prove
  try {
    if (Date.now() > deadline) { mark({ skipped: "deadline" }); return null; }
    landing = { field: null };
    const focusBefore = await landOnControl({
      to: nvda.keyboardCommands.moveToNextRadioButton, label: "arrowNav", interaction, diag, landing,
    });
    if (focusBefore === KEY_NOT_PRESSED) { mark({ skipped: KEY_NOT_PRESSED_WHY }); return null; }
    if (!focusBefore) { mark({ landed: false, why: "no radio button on this page", ...failedBy("arrowNavigation", landing.error) }); return null; }
    const before = ((await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, "arrowNav")) || []).length;
    const swallowed: string[] = [];
    for (const key of ["Down", "Right"]) {
      await withTimeout(nvda.press(key), NAV_TIMEOUT_MS, "arrowNav").catch((e) => { swallowed.push(errMsg(e)); });
    }
    // Settled rather than read immediately. This one HAPPENED to work reading the log straight away --
    // arrow navigation echoes at once -- and happening to work is not the same as being right. A silent
    // result here is the 2.1.1 finding, so a read that outran the speech would manufacture one.
    const log = await waitForAnnouncement(before, "arrowNav");
    const announced = (await settledPhrases(log.slice(before), before, "arrowNav")).map((x: unknown) => String(x).trim())
      .filter(Boolean).join(" | ");
    const focusAfter = await reportFocusedControlWithRetry(interaction);
    // Silence after a key that failed is not the widget's silence (A11-1122).
    mark({ focusBefore, announced: announced.slice(0, 120), focusAfter, ...(swallowed.length ? { swallowed } : {}),
      ...failedBy("arrowNavigation", swallowed[0], !announced) });
    return { focusBefore, announced, focusAfter };
  } catch (e) {
    // RECORDED, never dropped. A probe that threw and a widget whose arrows do nothing are different
    // findings, and this file has already paid a corpus for making them the same silence.
    mark({ error: errMsg(e) });
    interaction.sweepLog.push(`arrowNavigation ERROR ${errMsg(e)}`);
    return null;
  } finally {
    // ALWAYS, even on the throw path. A probe that borrowed focus mode and died still owes it back, and
    // the sweep that runs next cannot tell the difference.
    await restoreBrowseMode("arrowNav", diag, startDialogHold("arrowNav", diag).shouldHold, landing && { probe: "arrow", ...landing });
  }
}

/**
 * DOES ESCAPE CLOSE IT, AND WHERE DOES FOCUS GO? — the dialog half of `docs/screenreader-coverage.md`.
 *
 * A modal's accessibility is four questions: does focus enter it, does Escape close it, does focus RETURN
 * to what opened it, and is the background still reachable. This tool observed none of them, and the
 * coverage map named a focus trap here as "the classic blocker".
 *
 * PURELY OBSERVATIONAL, and that is what makes it safe to add. It activates nothing of its own: it runs
 * immediately after the sweep, when a control has already been activated by `probeDisclosure` or
 * `probeForms`, and asks what state that left behind. A probe that opened its own dialog would be pressing
 * buttons on a stranger's site for a second time in one capture, and `SECURITY.md` is explicit that
 * pressing *Book* is not a review.
 *
 * NEVER HELD for the start dialog (A11-820): pressing Escape on the page is this probe's purpose.
 *
 * ORDER IS LOAD-BEARING, again. `anchorToTop` presses Escape as its FIRST action (A11-820: unless the open modal is the start
 * dialog and focus reads clear), so anything that anchors before this runs may already have dismissed whatever a dialog probe exists to find — the same coupling that
 * refuted three 2.1.2 rules. It therefore runs inside `runSweep`, before `rescanFormFieldsAfterSubmit`
 * anchors, and never after the focus walk.
 *
 * `focusReturned` is NOT computed here. Whether "back where it started" means the same control is a
 * judgement about announcements, and `parseAnnouncement` is the single grammar for that — TypeScript this
 * plain-node worker cannot import. The three readings are recorded and the comparison belongs to a rule,
 * which is the same split `sweepCompleteness` already makes.
 *
 * @param {{ interaction: any, deadline: number, diag: Diag }} ctx
 */
export async function probeDialogEscape({ interaction, deadline, diag }: { interaction: Untyped; deadline: number; diag: Diag; }) {
  const mark = (fields: Record<string, unknown>) => diag.mark("dialogEscape", fields);
  let exit: ProbeExit | undefined; // unset for a probe the deadline skipped: it left nothing to prove
  try {
    if (Date.now() > deadline) { mark({ skipped: "deadline" }); return null; }
    exit = { probe: "dialog", field: null };
    const focusBefore = await reportFocusedControlWithRetry(interaction);
    exit.field = focusBefore || null;
    // `press`, never `perform(exitFocusMode)`. Both are Escape on paper and only `press` worked, measured
    // -- `anchorToTop` has used it for this since before anyone understood why.
    const before = ((await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, "dialogEscape")) || []).length;
    // TWICE, and the second press is the one that asks the question.
    //
    // The focus probe leaves NVDA in FOCUS MODE -- `autoPassThroughOnFocusChange` is true by default and
    // `shouldPassThrough` returns True for State.EDITABLE, so tabbing into a dialog's text field switches
    // it on. Escape is flagged `ignoreTreeInterceptorPassThrough` precisely so it stays reachable there,
    // which means NVDA CONSUMES it to leave focus mode and the page never sees it.
    //
    // Measured, and this is the pair of observations that establishes it rather than an inference from
    // the source: with a document-level handler, `anchorToTop`'s Escape (browse mode, focus on the body)
    // DID reach the page and released the trap; the same handler scoped to the dialog, pressed here after
    // the focus probe, did not fire at all. Same page, same handler, two modes, two outcomes.
    //
    // So the first press pays NVDA's toll and the second reaches the application. A page that responds to
    // neither has genuinely ignored Escape.
    const swallowed: string[] = [];
    const failed = (e: unknown) => { swallowed.push(errMsg(e)); };
    await withTimeout(nvda.press("Escape"), NAV_TIMEOUT_MS, "dialogEscape").catch(failed);
    await withTimeout(nvda.press("Escape"), NAV_TIMEOUT_MS, "dialogEscape").catch(failed);
    const log = (await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, "dialogEscape")) || [];
    const announced = (await settledPhrases(log.slice(before), before, "dialogEscape")).map((x: unknown) => String(x).trim())
      .filter(Boolean).join(" | ");
    const focusAfter = await reportFocusedControlWithRetry(interaction);
    mark({ focusBefore, announced: announced.slice(0, 120), focusAfter, ...(swallowed.length ? { swallowed } : {}),
      ...failedBy("dialogEscape", swallowed[0], !announced) });
    return { focusBefore, announced, focusAfter };
  } catch (e) {
    // RECORDED, never dropped. A probe that threw and a page where Escape did nothing are different
    // findings, and this file has already paid once for making them the same silence.
    mark({ error: errMsg(e) });
    interaction.sweepLog.push(`dialogEscape ERROR ${errMsg(e)}`);
    return null;
  } finally {
    // THE ONLY FOCUS-RIDING PROBE THAT DID NOT GIVE THE MODE BACK, and nothing said why — found by
    // `docs/probe-side-effects.md`'s audit. `probeFocusContext`, `probeFocusReveal`, `probeArrowNavigation`
    // and `probeTypedFeedback` all end here; this one returned straight out of a page that may have left
    // NVDA in focus mode, and in focus mode a quick-navigation letter is INPUT rather than a command --
    // the 353-capture contamination this file documents at length.
    //
    // IT WAS ABSORBED BY ACCIDENT, WHICH IS NOT THE SAME AS BEING SAFE. Whatever runs next inside
    // `runFocus` -- `probeArrowNavigation`, then `probeTypedFeedback` -- opens with `landOnControl`, which
    // anchors and so silently corrected the mode. Both are OPT-IN (`probeArrows`, `probeTyping`), so with
    // both off this probe is last in the pass and nothing resets anything; and `crossCheckAgainstElementsList`,
    // which now runs earlier for `known-gaps.md` §40's reason, sets browse mode itself before it opens the
    // list (A11-747). No corruption has been MEASURED -- what is measured is that the protection was a property of which
    // optional flags happened to be set, which is this file's own definition of a precondition established
    // by another probe.
    //
    // Safe to add after the readings: `focusBefore`/`announced`/`focusAfter` are all taken above, and
    // `anchorToTop`'s own Escape is the third press of a key this probe has already sent twice.
    await restoreBrowseMode("dialogEscape", diag, startDialogHold("dialogEscape", diag).shouldHold, exit);
  }
}

/**
 * The five page-touching things `walkToReveal` does, behind one object so the walk's ARITHMETIC can be
 * read without a screen reader.
 */
type WalkIo = { press: () => Promise<unknown>, census: () => Promise<unknown>,
            reportFocus: (interaction: Record<string, Untyped>) => Promise<string>,
            inPage: () => Promise<boolean | null>,
            now: () => number };

/**
 * The live reads — what `walkToReveal` has always done, unchanged, now named (#2121).
 *
 * ARROW WRAPPERS RATHER THAN BARE REFERENCES, and this is not style. `nvda` is a live `export let` in
 * `capture-setup.ts` that `ensureGuidepup()` fills in at run time (#1772); `press: nvda.press` evaluated
 * here, at module load, would capture `undefined` on every host and unbind `this` on the host where it is
 * set. Each arrow defers the read to the moment of the call, which is when the binding exists.
 *
 * @type {WalkIo}
 */
const LIVE_WALK_IO: WalkIo = {
  press: () => withTimeout(nvda.press("Tab"), NAV_TIMEOUT_MS, "focusReveal"),
  census: () => structuralCensus(),
  reportFocus: (interaction) => reportFocusedControlWithRetry(interaction),
  inPage: async () => {
    const { inPage } = await focusedElementIdentity();
    return inPage;
  },
  now: () => Date.now(),
};

/**
 * Tab through the first few stops and stop at the one that reveals something, or where focus leaves the page (A11-1272).
 * `control` and `onFocus` are one stop's pair, the last IN the page. The browser's own controls follow the page's last
 * stop and NVDA reads them like any other, so each Tab asks the browser whether the page still has focus.
 *
 * A PHASE, not a name restating its code. "Walk until the page changes" is the whole of what
 * `probeFocusReveal` must do before it can ask its question, and separating it lets that function read
 * top-down as baseline -> walk -> dismiss -> judge. Extracted when the PHYSICAL-line budget refused it,
 * which ESLint cannot catch: `skipComments: true` lets a comment-dense function run to twice its
 * 70-line lint budget.
 *
 * #1506: it no longer compares against the probe's `before` read. Each stop takes its own control read immediately
 * before its Tab, and credits only what grew since then, so `before` is not a parameter.
 *
 * EXPORTED, AND ITS READS COME FROM `io` (#2121). Every capture this project has ever taken returned from
 * stop 0 or stop 1, so stops 2-7 of this loop — the `FOCUS_REVEAL_STOPS` bound itself, the bail-out on a
 * later pass, and the deadline break on a later pass — had never executed anywhere, and could not be made
 * to: the corpus puts the panel trigger two Tabs from document start on all fifteen of its cases, and a
 * fleet capture is the only thing that had ever run this loop. `io` defaults to `LIVE_WALK_IO`, so the
 * fleet path is the same calls in the same order; what it buys is that a fake page can reach stop 7
 * in milliseconds. It does NOT make the walk's fleet behaviour testable — a fake page proves this
 * function's arithmetic, never NVDA's (#1865 still owns that verdict).
 *
 * @param {{ interaction: Record<string, any>, deadline: number, io?: WalkIo }} ctx
 */
export async function walkToReveal({ interaction, deadline, io = LIVE_WALK_IO }: { interaction: Record<string, Untyped>; deadline: number; io?: WalkIo; }): Promise<RevealWalk> {
    // WALK THE TAB ORDER, do not press Tab once — `probeFocusContext` twenty lines up learned this the
  // same way: "the first version pressed once and every one of its 28 corpus cases came back BLIND ...
  // the FIRST focusable thing on a page is almost never the control you mean." `page()` gives every
  // corpus page furniture, and a real page's first stop is the skip link. Walking is also the truer
  // reading: 1.4.13 is about ANY control that reveals content on focus, not about the first one.
  let pair: Pick<RevealWalk, "control" | "onFocus"> = { control: null, onFocus: null };
  let leftPage: RevealWalk["leftPage"] = null;
  let revealedAt = -1;
  let tabs = 0;
  let error: string | undefined;
  const reached = new Set<unknown>();
  for (let stop = 0; stop < FOCUS_REVEAL_STOPS; stop += 1) {
    if (io.now() > deadline) break;
    // #1506: THE CONTROL READ, immediately before the Tab it controls for. Content that appears between `before`
    // and here arrived with no focus change at this stop, so only what grows AFTER this read is credited to focus.
    // One CDP read per stop, no keystrokes.
    const control = await io.census();
    await io.press().catch((e) => { error ??= errMsg(e); });
    tabs += 1;
    // WITH RETRY, like every other focus read that decides something. `reportFocusedControl` throws on
    // a timeout at a measured 1 in 20, and this call is inside a loop of up to eight, so the compound
    // rate is nothing like the single read the bare version was sized for -- and a throw here does not
    // lose one stop, it propagates to the outer catch and abandons the WHOLE probe as `{error}` on a
    // page where a later stop might have revealed the panel. The next line already uses the retry
    // wrapper; two reads in one loop disagreeing about it is the defect, not the choice.
    const focused = await io.reportFocus(interaction);
    leftPage = leftPageBy(focused, await io.inPage());
    if (!focused || leftPage) break;
    reached.add(focused);
    const onFocus = await io.census();
    pair = { control, onFocus };
    const grew = censusGrowth(control, onFocus);
    // Stop at the FIRST control that reveals something: the evidence has to name which one did it, and
    // walking on would report the last control rather than the one that mattered.
    if (grew && grew.length > 0) { revealedAt = stop; break; }
  }
  // `stayed`: keys failed and no read shows that a Tab moved focus. Leaving the page is such a read.
  const stayed = error && !leftPage && reached.size < 2;
  return { ...pair, leftPage, revealedAt, tabs, ...(error ? { error } : {}), ...(stayed ? { stayed: true } : {}) };
}

/**
 * 1.4.13 Content on Hover or Focus — does focusing a control REVEAL content, and can Escape dismiss it
 * without moving focus?
 *
 * THREE CENSUSES AND TWO FOCUS READS. The criterion covers "pointer hover OR KEYBOARD FOCUS", and we drive
 * keyboard focus — which is why it stopped being `out-of-scope` on 2026-09-05. The Dismissable bullet asks
 * for a mechanism to dismiss "WITHOUT MOVING pointer hover or keyboard focus", so focus is read either
 * side: a page where Escape navigates has not shown that mechanism, whatever happened to the content.
 *
 * RUNS BEFORE `probeFocusOrder`, AND THIS PARAGRAPH SAID THE OPPOSITE UNTIL 2026-09-05. It did run
 * after, and that is what made all 18 of its cases BLIND: `probeFocusOrder` walks the entire tab ring,
 * so anything revealed on focus was already in this probe's `before` census and the delta was zero by
 * construction.
 *
 * It is still GATED on `probeFocus`, because the gate and the ORDER are different questions and the
 * gate's reason stands: a sweep is browse mode and never moves DOM focus, so an Escape pressed from
 * wherever the browse caret rests measures the DOCUMENT. This probe establishes focus by walking the
 * tab order itself, so it needs no earlier probe to have moved it — which is what makes running first
 * possible at all.
 *
 * ESCAPE TWICE, the same toll `probeDialogEscape` pays: `autoPassThroughOnFocusChange` switches focus mode
 * on when focus lands on an editable, Escape is flagged `ignoreTreeInterceptorPassThrough` so it stays
 * reachable there, and NVDA therefore CONSUMES the first press to leave focus mode. The second reaches the
 * page.
 *
 * The VERDICT is `focusRevealVerdict` in capture-pure.ts, so what three counts mean is decided somewhere
 * it can be tested without NVDA.
 *
 * @param {{ interaction: Record<string, any>, deadline: number, diag: Diag, prepare?: () => Promise<unknown> }} ctx
 */
export async function probeFocusReveal({ interaction, deadline, diag, prepare, loadBeforeEveryProbe }: { interaction: Record<string, Untyped>; deadline: number; diag: Diag; prepare?: (() => Promise<unknown>) | undefined; loadBeforeEveryProbe?: boolean | undefined; }) {
  const mark = (fields: Record<string, unknown>) => diag.mark("focusReveal", fields);
  const escape = escapeHoldFor(diag.entries, liveEscapeReads(), (fields) => diag.mark("focusRevealEscapeHeld", fields));
  try {
    // A11-760: BEFORE the deadline, so the choice never depends on the clock. A capture that began with a modal open
    // keeps it for the walk, and this probe's own Tabs can reach a control whose page script closes it.
    const heldFor = focusRevealHeldForDialogAtStart(diag.entries);
    if (heldFor !== null) { mark({ skipped: "dialogAtStart", dialog: heldFor }); return null; }
    if (Date.now() > deadline) { mark({ skipped: "deadline" }); return null; }
    // A11-1046: so this probe sees a page nothing has changed. An empty page answers as an error here too.
    const reload = await loadBeforeProbe({ diag, prepare, loadBeforeEveryProbe, event: "revealStartReload" });
    if (reload.error) { mark({ skipped: reload.stayedEmpty ? "emptyAfterReload" : "reloadFailed", why: reload.error }); return null; }
    await anchorToTop(escape.shouldHold);
    // WHERE DID THE WALK START FROM, AND WAS THAT CHOSEN OR INHERITED? — architecture-audit.md §43.
    //
    // `anchorToTop` resets NVDA's own quick-navigation CARET, which is a completely separate piece of
    // state from DOM FOCUS -- so a control left focused by an earlier probe (a disclosure, a form fill)
    // stayed focused straight through the anchor, and `walkToReveal`'s first Tab walked from THERE. Two
    // real captures of the same page and probe order disagreed on `revealed` for exactly this reason: one
    // path left focus on "Security question" (the panel one Tab away), the other on "Daytime telephone"
    // (eight Tabs never reached it). `startedFrom` names the control the walk actually started from, and
    // `resetFocusToDocumentStart` (browser-session.ts) then blurs it so the walk starts at the FIRST
    // tabbable element instead -- the property `revealed: false` needs to mean anything at all.
    const startedFrom = await reportFocusedControlWithRetry(interaction);
    const focusReset = focusResetOutcome(await resetFocusToDocumentStart());
    // BEFORE IS THE UNTOUCHED DOCUMENT, and this is the whole correctness of the probe.
    //
    // It used to be taken here with focus already on a control, because `probeFocusOrder` had run --
    // reasoned at the time as "the baseline for what this page shows WHILE something is focused", to avoid
    // counting what the focus probe itself revealed. Counting exactly that IS the finding, and the
    // inversion cost all 18 of the 1.4.13 cases -- the delta was zero by construction, because the panel
    // was already open before this probe took its first census. `docs/capture-probe-incidents.md`.
    const before = await structuralCensus();
    const { onFocus, control, leftPage, revealedAt, tabs, error, stayed } = await walkToReveal({ interaction, deadline });
    const leftPageMark = leftPageField(leftPage);
    const unasked = unaskedReveal(leftPage);
    // A11-903: no Tab at all means the deadline stopped the walk before it asked anything.
    if (tabs === 0) { mark({ skipped: "deadline", startedFrom, focusReset }); return null; }
    if (!onFocus) {
      // NOTHING FOCUSABLE is not "nothing appeared" — the question was never asked. Kept apart for the
      // same reason every absence in this file is, and `tabs` says which of the two it was.
      mark({ ...unasked, tabs, startedFrom, focusReset, ...leftPageMark, ...failedBy("focusReveal", error) });
      return unasked;
    }
    const { afterEscape, focusBefore, focusAfter, escapeErrors } = await dismissReveal({ interaction, escape, onFocus, leftPage });
    // `focusReset.applied` is the record that a control held focus when this probe started -- so the
    // document `before` was taken on had already been walked, and anything an earlier Tab revealed is in
    // the baseline rather than in the delta. Passed rather than judged here: what an untrusted baseline
    // MEANS is `focusRevealVerdict`'s decision, testable without NVDA, like every other verdict in that
    // file.
    const verdict = focusRevealVerdict({ before, control: control ?? undefined, onFocus, afterEscape, focusBefore,
      focusAfter, baselineUntouched: focusReset?.applied !== true });
    // `tabs`, `focusBefore` and `focusAfter` are on the MARK and not in the verdict.
    //
    // `tabs` because "nothing revealed in 8 stops" and "we got one stop before the deadline" are different
    // findings and the verdict cannot tell them apart.
    //
    // THE TWO FOCUS STRINGS BECAUSE `focusHeld` IS A BOOLEAN AND A BOOLEAN IS WHERE AN INVESTIGATION
    // STOPS. Whether a `false` is focus genuinely moving, or the same control announced differently once
    // Escape has left focus mode, is not decidable from the boolean -- the strings are the evidence, they
    // cost nothing, and one capture then answers it. What `false` on both variants of every 1.4.13 case
    // did to the signal is measured in `docs/capture-probe-incidents.md`.
    // Something appeared and a key that was to dismiss it failed: whether it can be dismissed was not asked.
    // An earlier Tab's error says nothing about whether what appeared can be dismissed: only an Escape's does.
    const swallowed = error ? [error, ...escapeErrors] : escapeErrors;
    mark({ ...verdict, tabs, revealedAt, focusBefore, focusAfter, startedFrom, focusReset, ...leftPageMark, ...(swallowed.length ? { swallowed } : {}),
      ...failedBy("focusReveal", revealedAt >= 0 ? escapeErrors[0] : error, revealedAt >= 0 || Boolean(stayed)) });
    return verdict;
  } catch (e) {
    // A11-1151: a lost browser is the capture's fault, not this probe's: swallowed here, its load would also leave no mark.
    if (faultCode(e) === FAULT.BROWSER_LOST) throw e;
    // RECORDED, never dropped -- a probe that threw and a page that revealed nothing are different
    // findings, and this file has paid for making them the same silence.
    mark({ error: errMsg(e) });
    interaction.sweepLog.push(`focusReveal ERROR ${errMsg(e)}`);
    return null;
  } finally {
    // IT NOW PRESSES TAB UP TO EIGHT TIMES AND LANDS ON EDITABLES, where NVDA switches to focus mode --
    // after which single letters are TYPED INTO THE PAGE instead of navigating. The one-Tab version could
    // mostly get away with omitting this; a walk cannot. Same remedy `probeFocusContext` ends with.
    await restoreBrowseMode("focusReveal", diag, escape.shouldHold);
  }
}

/**
 * THE FIRST ESCAPE IS THE TOLL, AND THE BASELINE READ GOES BETWEEN THE TWO.
 *
 * NVDA consumes the first Escape to leave focus mode and the page never sees it, which is why this
 * presses twice. The consequence for the focus READS was missed: taken before any Escape, `focusBefore`
 * is a FOCUS-MODE reading and `focusAfter` a BROWSE-MODE one, so they can never be equal --
 * NVDA SPELLS A FIELD'S NAME CHARACTER BY CHARACTER IN FOCUS MODE, so comparing them is two alphabets
 * compared as strings, the U+FFFC and U+E604 lesson a third time. Reading BETWEEN the Escapes puts
 * both in browse mode and leaves the second Escape, the one the page actually sees, as the only thing
 * between them. The 2026-09-05 measurement is in `docs/capture-probe-incidents.md`.
 *
 * A11-724: the keys are held back while the modal the capture began in is still open, so the probe cannot close it (check B's banner).
 *
 * A11-1272: where focus left the page nothing was revealed, so there is nothing to dismiss, and the keys and reads would go to the browser.
 *
 * @param request - the walk's result and what the probe reads with.
 * @param request.interaction - takes the focus reads' retries.
 * @param request.escape - the probe's hold on Escape.
 * @param request.onFocus - the last census in the page, which stands for "after" where no key is pressed.
 * @param request.leftPage - which signal said focus left, or null.
 */
async function dismissReveal({ interaction, escape, onFocus, leftPage }: RevealDismissalRequest): Promise<RevealDismissal> {
  const escapeErrors: string[] = [];
  if (leftPage) return { afterEscape: onFocus, focusBefore: null, focusAfter: null, escapeErrors };
  const pressEscape = () => escape.pressUnlessHeld(() => withTimeout(nvda.press("Escape"), NAV_TIMEOUT_MS, "focusReveal")
    .catch((e) => { escapeErrors.push(errMsg(e)); }));
  await pressEscape();
  const focusBefore = await reportFocusedControlWithRetry(interaction);
  await pressEscape();
  const afterEscape = await structuralCensus();
  const focusAfter = await reportFocusedControlWithRetry(interaction);
  return { afterEscape, focusBefore, focusAfter, escapeErrors };
}

/**
 * What a walk that completed no stop answers. `a11ign` reads "nothing focusable on this page" as 1.4.13 "empty", so a first
 * Tab that left the page says something else.
 *
 * @param leftPage - which signal said focus left the page, or null.
 */
function unaskedReveal(leftPage: RevealWalk["leftPage"]) {
  return { asked: true, revealed: null, why: leftPage ? "focus left the page at the first Tab" : "nothing focusable on this page" };
}

/** @param leftPage - which signal said focus left the page, or null: the mark then has no such field. */
function leftPageField(leftPage: RevealWalk["leftPage"]) {
  return leftPage ? { leftPage } : {};
}

/** What the link's press gave: its words, or why it was not measured. `null`: the press, or a read after it, threw. */
type LinkPress = { after?: string | undefined; unmeasured?: string; afterUnresolved?: boolean } | null;

/** A press still "" takes what the log holds now, written into its entry: the last look before the next key. */
async function takeLateAnswer(activation: LinkPress, control: string, pressedFrom: number): Promise<void> {
  // Only our NVDA's entry can gain words; guidepup's is left as it is.
  if (activation?.after !== "" || !nvda.pressSpeech) return;
  activation.after = pageSpeechAfter(control, (await phraseLog("routeChange").read()).slice(pressedFrom));
  if (isUnresolvedDocumentTitle(activation.after)) activation.afterUnresolved = true;
}

/** A press that was not measured is `null` with why, never `""`, which is a page that said nothing (A11-1105). */
function announcedByRoute(activation: LinkPress, interaction: Record<string, Untyped>): { announced: string } | { announced: null; error: string; navigated: undefined } {
  if (activation?.after !== undefined) return { announced: activation.after };
  // Nor is "did not navigate" known of it.
  return { announced: null, error: activation?.unmeasured ?? `not measured: ${String(interaction.activationError)}`, navigated: undefined };
}

/** A press that was not measured, thrown or cut at the guard, did not do the probe's work (A11-1122, A11-1105). */
function linkFailures(activation: LinkPress, interaction: Record<string, Untyped>, linkError: string | undefined) {
  return {
    ...failedBy("routeChange", activation ? activation.unmeasured : String(interaction.activationError)),
    ...(linkError ? { swallowed: [linkError] } : {}),
  };
}

/** @param {{ interaction: Record<string, any>, deadline: number, diag: Diag }} ctx */
export async function probeRouteChange({ interaction, deadline, diag }: { interaction: Record<string, Untyped>; deadline: number; diag: Diag; }) {
  if (sealedModalName(diag.entries ?? []) !== null) return null; // A11-819: it activates a link; `markReadInModal` says why
  const mark = (fields: Record<string, unknown>) => diag.mark("routeChange", fields);
  try {
    if (Date.now() > deadline) { mark({ skipped: "deadline" }); return null; }
    const { heading: headingBefore, firstLink } = await firstHeadingFromTop("before", diag);
    const bare = await whyPageIsBare(firstLink, diag);
    if (bare) { mark({ skipped: bare }); return null; }
    await anchorToTop(startDialogHold("routeChange", diag).shouldHold);
    const titleBefore = await titleBeforeKey(diag);

    // Quick-nav to the first link, and prove we MOVED by a log delta rather than by a changed phrase.
    // `sweepInDirection` records why: silence is unambiguous evidence of not moving, while an unchanged
    // phrase is ambiguous between "did not move" and "moved to something announced the same way".
    const before = ((await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, "routeChange")) || []).length;
    let linkError: string | undefined;
    await withTimeout(nvda.perform(nvda.keyboardCommands.moveToNextLink), NAV_TIMEOUT_MS, "routeChange")
      .catch((e) => { linkError = errMsg(e); });
    const log = (await withTimeout(nvda.spokenPhraseLog(), QUERY_TIMEOUT_MS, "routeChange")) || [];
    const control = log.slice(before).map((x: unknown) => String(x).trim()).filter(Boolean).join(" | ");
    const reachedNothing = noLinkReached(control);
    if (reachedNothing) {
      mark({ found: false, reason: reachedNothing, ...failedBy("routeChange", linkError) });
      interaction.sweepLog.push(`routeChange ${reachedNothing}`);
      return { control: null, titleBefore, titleAfter: titleBefore, headingBefore, headingAfter: headingBefore, nextFocusAfter: null, announced: "", navigated: false };
    }
    // WHAT WAS PRESSED, recorded before pressing it. These are live sites belonging to other people, and
    // `probeNavigation` is defensible because following a link is ordinary browsing — the thing this tool
    // already did to reach the page. Naming the target makes that reviewable after the fact instead of
    // taken on trust, and it is the field to read first if a capture ever does something surprising.
    mark({ activating: control.slice(0, 120) });
    // A11-903: the link may load another document, and the dialog watch and its log go with this one.
    await keepDialogWatchLog();
    // A11-1122: so does the live-text log. Without this a page whose link replaces it never shows that it was talking.
    await markLiveText(diag);

    const pressedFrom = (await phraseLog("routeChange").read()).length;
    // A11-973: a link that replaced the page is followed by a Tab only once NVDA has the new document.
    const activation = await withNewDocument(() => activateAndCaptureDelta(control, interaction, "route"),
      { nvda, documentOrigin: () => readDocumentOrigin().catch(() => null), diag });
    // A11-1133: the Tab below is the next key, and until then the link's Enter can still be answered.
    await takeLateAnswer(activation, control, pressedFrom);
    // FIRST, before anything moves the caret. This reading is where focus went as a RESULT of the
    // activation, and every other measurement below rewinds to the top of the document to take its own —
    // `firstHeadingFromTop` and `reportedTitle` both anchor. Taken afterwards it recorded the first link on
    // the page for every variant of every case, identically, which reads as "the skip link did nothing" on
    // a page where it worked perfectly.
    const focusAfter = await focusedAfterTab("routeChangeFocusAfter");
    // #1497: the TYPED field stays `string | null` (@a11ign/evidence); why a null has no reading goes on the mark.
    const nextFocusAfter = focusAfter.nextFocusAfter;
    const titleAfter = await currentTitle(diag);
    // The FIRST HEADING, before and after, and it is the signal that makes this probe sound.
    //
    // The obvious corroboration -- "was anything announced?" -- is wrong, and the corpus said so on the
    // first capture: the failing page announced `"visited"`, NVDA reporting the link's own state. Not
    // silence, and it names nothing about where the user now is, so a rule keyed on silence would never
    // fire on the very page it was written for.
    //
    // What actually distinguishes the failure is whether the VIEW MOVED while the title stood still. It
    // also disposes of this probe's real false-positive risk: if the first link was a skip link or a plain
    // fragment jump, the heading does not change either, and the rule correctly makes no claim.
    const { heading: headingAfter } = await firstHeadingFromTop("after", diag);
    const result = {
      control,
      titleBefore,
      titleAfter,
      headingBefore,
      headingAfter,
      // WHERE THE NEXT TAB LANDS, which is the only way to tell a working bypass link from a decorative one.
      //
      // 2.4.1 does not require a skip link — headings or landmarks satisfy it, so its ABSENCE is not a
      // failure and detecting absence would over-claim. What a static checker cannot see is a skip link that
      // is PRESENT and inert: it reads a link and a plausible `href` and passes the page. Activating it and
      // asking where focus went afterwards is the whole difference, and only a real browser driven by a real
      // screen reader can answer it.
      //
      nextFocusAfter,
      // #1850: derived from NVDA's own document-change announcement, replacing the unconditional literal
      // this field used to write on every successful activation -- see `routeChangeNavigated`'s own
      // comment for what a non-matching announcement can mean and why.
      navigated: routeChangeNavigated(activation?.after),
      // After `navigated`: an unmeasured press takes it away again.
      ...announcedByRoute(activation, interaction),
    };
    mark({
      found: true,
      titleChanged: titleBefore !== titleAfter,
      viewChanged: headingBefore !== headingAfter,
      announcedChars: result.announced?.length ?? null,
      ...("error" in result ? { unmeasured: result.error } : {}),
      ...linkFailures(activation, interaction, linkError),
      ...(focusAfter.unmeasured ? { nextFocusAfterUnmeasured: focusAfter.unmeasured } : {}),
    });
    return result;
  } catch (e) {
    // A failed measurement is not a silent page. An empty `announced` with an unchanged title IS the
    // finding here, so an error recorded as that would invert it -- the `probeDisclosure` lesson, which
    // cost 1 in 20 captures of a correctly implemented page.
    mark({ error: errMsg(e) });
    interaction.sweepLog.push(`routeChange ERROR ${errMsg(e)}`);
    return { control: null, titleBefore: null, titleAfter: null, headingBefore: null, headingAfter: null, nextFocusAfter: null, announced: null, error: errMsg(e) };
  }
}

// Submit the form with no valid input to test error handling. An accessible form
// announces the error (3.3.1) via a status message (4.1.3); an inaccessible one
// shows it visually and the screen reader hears nothing.
/** @param {string} phrase @param {Record<string, any>} ctx */
async function probeFormSubmit(phrase: string, { interaction }: Record<string, Untyped>) {
  // Record whether submitting NAVIGATED, because that changes what the absence of an error means.
  //
  // A form that stays put and says nothing has failed 3.3.1. A form that submits successfully and moves
  // to another page has not — there is no error to announce. Both look identical to a probe that only
  // asks "was anything announced afterwards?", and on a real site the second is the common case:
  // submitting Wikipedia's search navigated away, the post-submit re-read described French Wikipedia, and
  // that was reported as a silent validation error on a form that worked.
  //
  // Every page in this corpus calls `preventDefault()`, which is why this never surfaced until the probe
  // met the open web.
  const before = await currentPageUrl();
  const result = await activateAndCaptureDelta(phrase, interaction, "submit");
  const after = await currentPageUrl();
  // ALWAYS set this once the probe runs -- never only on a positive finding. The old version set it only
  // when `before !== after`, so its ABSENCE conflated three states this project has already been burned
  // reading as one: the submit genuinely did not navigate, `currentPageUrl()` returned falsy on either
  // side (we could not ask), or this probe never ran at all. Measured on `w3.org/.../survey.html`'s real
  // capture: the submit demonstrably navigated (`formChanges[0].after` names a different document's
  // title) and this field was absent anyway, because `currentPageUrl()` failed on at least one side.
  // `checked: false` names that third state explicitly, the same shape `focusEvents.checked` already
  // uses for "the oracle could not run" -- so an absent field can now mean only "this probe never ran".
  interaction.navigatedOnSubmit = (before && after)
    ? { checked: true, navigated: before !== after, from: before, to: after }
    : { checked: false };
  // What the page SHOWS after submitting, from the accessibility tree.
  //
  // This is the oracle 3.3.1 and 4.1.3 were missing, and without it neither can be judged honestly.
  // "The form rejected my input and said nothing" and "the form accepted my input" produce the same
  // screen-reader evidence — silence — so the criterion was being decided by what our probe happened to
  // do rather than by what the page did. The visual side settles it: an error message or a result count
  // present in the tree and absent from the announcements is the failure, and one present in neither is
  // simply a form that worked.
  //
  // Names only, never counts, and it stays a diagnostic-grade oracle rather than evidence, exactly as
  // `structureCensus` does — `docs/local-model.md` bars the accessibility tree as a model feature.
  // The census can answer `{ error }`, which carries no names. `censusShape`'s lesson one field along:
  // an errored census is not a reading, and `?? []` on a missing property would silently agree with a
  // page that genuinely announced nothing.
  const postSubmitCensus = await structuralCensus();
  interaction.postSubmitNames = postSubmitCensus && !("error" in postSubmitCensus)
    ? postSubmitCensus.names
    : [];
  return result;
}

// Activate a non-submit button the task explicitly names (e.g. a filter "Bags"
// for the task "show only bags") and capture what is announced. A page that
// updates results in a live region announces the new state (4.1.3); one that
// updates silently announces nothing.
/** @param {string} phrase @param {Record<string, any>} ctx */
async function probeTaskButton(phrase: string, { interaction }: Record<string, Untyped>) {
  return activateAndCaptureDelta(phrase, interaction, "taskButton");
}

/**
 * Toggle a checkbox or radio button and record what the page announced — 4.1.3's other trigger.
 *
 * A live region updated by a CHECKBOX was structurally unreachable before this: `probeKindFor` only ever
 * reached buttons, and real filters, consent toggles and "show prices including VAT" controls are
 * checkboxes far more often than they are buttons. The safety decision is in `SECURITY.md` and the gate is
 * `probeKindFor`; this is only the dispatch, exactly as `probeTaskButton` is.
 *
 * `kind: "toggle"` is a NEW value on `formChanges` entries, and it is additive on purpose. `screenreader_
 * features.py` gates `validation_error_missing` on `kind === "submit"`, so a toggle simply does not match
 * it -- which is right, since a toggled checkbox is not a rejected submission and 3.3.1 must not read one
 * as the other. That distinction is what `kind` was added for: it cost 3 false positives when a combo box
 * counted as a submit, and 12 more when the state-change rule reproduced it.
 */
/** @param {string} phrase @param {Record<string, any>} ctx */
async function probeToggle(phrase: string, { interaction }: Record<string, Untyped>) {
  return activateAndCaptureDelta(phrase, interaction, "toggle");
}
