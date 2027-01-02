// capture-core.ts — drive NVDA through a page and return what it announced.
// Shared by the standalone CLI (capture.ts) and the HTTP worker (server.ts).
// MUST run in an interactive desktop session.
//
// Every phase records a structured diagnostic (returned as `diagnostics`)
// instead of swallowing errors. When a capture comes back empty, read them in this
// order: `documentReady` (did NVDA ever name the document? ok:false means it was
// reading a blank or not-yet-rendered window), then `windowsActivate` (did Edge reach
// the foreground, and how long did it take), then `afterStart.lastSpoken`.
//
// Do NOT treat an empty `afterStart.lastSpoken` as the smoking gun on its own. It used
// to be sampled before anchoring, when NVDA legitimately had not spoken yet: across 13
// healthy captures it was empty 13 times, so it diagnosed nothing. It is now sampled
// after the document is anchored and named, which makes it meaningful.
//
// captureWithNvda reads as a top-down narrative; each phase below it is one
// level of abstraction down (the "stepdown rule").
//
// SPLIT 2026-09-05: this file used to hold the whole pipeline. `capture-setup.ts` now owns
// bringing the browser and NVDA up, keeping them healthy, reading the page, and tearing them
// down; `capture-probes.ts` owns the structural-navigation sweep and the ~30 probes that
// observe interaction. What is left here is the narrative itself -- `captureWithNvda` and
// `runCapturePhases` sequence phases from both of those files, which is why this file depends
// on each of them and neither depends back: that is what keeps the import graph a DAG.
import { browserFor } from "./browsers.ts";
// Moved to its own dependency-free file so portable/host-side code can IMPORT this number instead of
// regex-scraping this file's text for it — architecture-audit.md §5, item 3. See protocol-version.ts.
export { CAPTURE_PROTOCOL_VERSION } from "./protocol-version.ts";
// The pure half of this module. Moved to `capture-pure.ts` so tests can reach it without importing
// guidepup, which THROWS at import time where no screen reader exists — that is why CI was red on six
// files. Imported and re-exported here, so every existing caller of `capture-core` is unchanged and
// there is still exactly one definition of each.
import {
  addressesSamePage,
  createDiagnostics,
  phraseAction,
  failIfScreenReaderIsMute,
  failIfReadOnlyBlank,
  failIfCaptureIsOnWrongWindow,
  dedupeKey,
  sweepStepFromSpeech,
  elementsListRowName,
  crossCheckStructure,
  focusOrderCycled,
  isBrowserErrorTitle,
  samePath,
  landedVerdict,
  pageServedRefusal,
  DEFAULT_BUDGET_MS,
  budgetAfterLoginWait,
  screenReaderWasSilentAtStart,
  shouldInstallFocusEventListenerEarly,
} from "./capture-pure.ts";
import { calmingIncomplete, endAfterPreReadFailure, type PreReadFailureSteps } from "./clean-capture.ts";
import { captureFault, FAULT } from "./capture-faults.ts";
import { FOCUS_DESCRIPTOR_EXPRESSION, type FocusDescriptor, focusTypesIntoPage } from "./browse-mode-guard.ts";
import { currentModeOf, escapeHoldFor, isInBrowseMode } from "./pre-walk-dialog-state.ts";
import type { RecordHold } from "./pre-walk-dialog-state.types.ts";
import { calmPage, collectDialogWatch, currentPageUrl, tabbableCount, endCaptureUrls, installDocumentWatches, installFocusEventLog, installPageStateWatch, readOpenDialog, openPageSession, viewportMeasure, readPageContent, lastResolvedPageUrl, CDP_PORT } from "./browser-session.ts";
import { lastOfAttempt, markViewportChange } from "./capture-window.ts";
import { setHoldingTimers } from "./held-timers.ts";
import { beforeDialogs, dialogEventsFromWatch, joinDialogLogs, type DialogWatchEntry } from "./dialog-watch.ts";
import { joinFrameReports, type FrameWatchReport } from "./dialog-frame-watch.ts";
import type { DialogEvent } from "./capture-events.ts";
import { parkPointer } from "./pointer.ts";
import {
  openPage, openFrozenPage, finishLater, startTaken, assertLandedOnRequestedPage, assertPageWasServed, waitForPageToSettle,
  stopAndCleanup, failIfBrowserLost, endCaptureProfile, unmarkWindowNavigated, waitForDocument, requestedPageTitle, refreshBrowseBuffer, markBufferQuiet, markDocumentFocus, anchorToTop, nvda, recordStartupHealth, readWithRetry,
  focusBrowserWindow, startScreenReader, ensureSpeechChannel, resetSpeechLogs,
  errMsg,
  screenReaderReady, browserAvailable, warmUpScreenReader, screenReaderSettings, forgetScreenReader,
  shutdownScreenReader, noteReaderChannelLost, endCaptureBrowser, runningBrowserApp, prepareNextStart, endPreparedStart,
} from "./capture-setup.ts";
import { DEFAULT_BACKEND, documentApisRead, forBackend, runOnScreenReader, type ScreenReaderBackend } from "./screen-reader-backend.ts";
import { atOwnPace, type OwnPace } from "./own-nvda/pace.ts";
import { pageTimelineFor, toldToTimeline, type PageTimelineRecorder } from "./page-timeline/recorder.ts";
import type { TimelineWindow } from "./page-timeline/window.types.ts";
import { enterAndMarkSealedModal, navigateByStructureThenAudit, walkAndReturn } from "./capture-probes.ts";
import { DIAGNOSTIC_ONLY, runWalkReturnLoop, type WalkReturnLoop } from "./walk-return-loop.ts";
import { cleanStartRecord, type CleanStart } from "./clean-start.ts";
import { preparationFor } from "./walk-start-reload.ts";
import { failIfStructureSweepsSkipped } from "./structure-self-check.ts";
import { failIfPageNotRead } from "./page-not-read.ts";
import { failIfReadThroughUia } from "./read-through-uia.ts";
import { failIfEndedOnErrorPage } from "./ended-on-error-page.ts";
import { beginAuthentication } from "./capture-auth.ts";
import type { FrozenGuard, FrozenPage } from "./frozen-page.ts";

// JSON from the browser or the page (a CDP reply, a `page.evaluate` result, a request body): its shape is the other end's, and
// modelling it is a job of its own. Named once here so the boundary is greppable and `no-explicit-any` still bites everywhere else.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Untyped = any;

/**
 * The mark log, threaded through almost every function here. Aliased rather than re-described: this
 * file passes it to forty of them, and forty inline shapes is forty chances to disagree.
 */
type Diag = import("./capture-pure.ts").CaptureDiagnostics;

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
type Observation = { asked: boolean, complete?: boolean, why?: string, activated?: number,
            stop?: { prev: string, next: string } };

// Re-exported for callers that had these from `capture-core` before the split.
export {
  addressesSamePage,
  phraseAction,
  failIfScreenReaderIsMute,
  dedupeKey,
  sweepStepFromSpeech,
  elementsListRowName,
  crossCheckStructure,
  focusOrderCycled,
  isBrowserErrorTitle,
  samePath,
  landedVerdict,
  pageServedRefusal,
};

// Re-exported for callers that had these from `capture-core` before the split into
// `capture-setup.ts` -- same reason and same shape as the block above.
export {
  screenReaderReady,
  browserAvailable,
  warmUpScreenReader,
  noteReaderChannelLost,
  screenReaderSettings,
  forgetScreenReader,
  shutdownScreenReader,
  endCaptureBrowser,
  prepareNextStart,
  endPreparedStart,
  runningBrowserApp,
};

const DEFAULT_STEPS = 150; // read-through line count cap
const DEFAULT_BROWSER_WAIT_MS = 12_000; // UPPER BOUND on waiting for Edge, not a fixed sleep
// Deadlines for POLLS, not durations to sleep. Named as budgets so the distinction survives: every
// remaining wait in this file either checks a condition or is the interval between two such checks.

type CapturedStructure = { headings: string[], landmarks: string[], formFields: string[], graphics: string[], links: string[], lists: string[], tableCells: string[], frames: string[] };

type AnnouncedChange = { control: string, after: string, afterUnresolved?: boolean };

type CapturedInteraction = { controls: string[], stateChanges: AnnouncedChange[], formChanges: AnnouncedChange[], postSubmitFields: string[], focusOrder: string[], routeChange?: unknown, navigatedOnSubmit?: unknown, postSubmitNames?: string[], leftSite?: unknown };

/**
 * THE EVIDENCE SHAPE, named once. It was written out inline in this `@returns` and then built by three
 * separate object literals whose inferred types disagreed with it and with each other -- so the one
 * description that was accurate was the one nothing checked. The three optional fields are optional on
 * purpose and each has a recorded reason: absent and "we looked and found nothing" must stay
 * distinguishable, because the second IS the finding for 2.4.2, 3.3.1 and 1.4.2 respectively.
 */
type Capture = { url: string, screenReader: string, capturedAt: string, transcript: string[], structure: CapturedStructure, interaction: CapturedInteraction, media?: Record<string, unknown>[] | null, formInputs?: Record<string, unknown>[] | null, observed?: Record<string, Observation>, dialogEvents?: DialogEvent[] | null, cleanStart?: CleanStart, diagnostics: object[] };

/** A11-698: is a modal dialog open as the capture begins? A mark on every capture; `open: null` when unreadable. */
export async function markDialogAtStart(diag: Pick<Diag, "mark">, read: typeof readOpenDialog = readOpenDialog) {
  diag.mark("dialogAtStart", (await read()) ?? { open: null, name: null });
}

/** One focus read on its own socket: the first anchor runs before the capture's guard session exists. */
async function readFocusOnce(): Promise<FocusDescriptor> {
  const session = openPageSession();
  try { return await session.evaluate(FOCUS_DESCRIPTOR_EXPRESSION) as FocusDescriptor; } finally { session.close(); }
}

/**
 * The first anchor's Escape: held for the dialog the capture began in (A11-820), and for a modal that opened while our NVDA
 * waited for a quiet buffer (A11-969), unless focus types, or cannot be read, as for the first. And whenever our NVDA is in
 * browse mode, whatever modal is open: no probe has run that could have opened one (A11-1243).
 */
function firstAnchorHold(diag: Diag, modalOpenedInWait: boolean): () => Promise<boolean> {
  const record = (fields: Record<string, unknown>) => diag.mark("escapeHeld", { where: "firstAnchor", ...fields });
  const current = currentModeOf(nvda);
  if (modalOpenedInWait) return () => isHeldAfterModalInWait(current, record);
  const browse = { current, closesProbeModal: false };
  return escapeHoldFor(diag.entries, { readOpen: readOpenDialog, readFocus: readFocusOnce, browse }, record).shouldHold;
}

/** A11-969: held, and recorded on `record`, when focus reads clear, or else when NVDA says through `current` it is in browse mode. */
async function isHeldAfterModalInWait(current: Parameters<typeof isInBrowseMode>[0], record: RecordHold): Promise<boolean> {
  const isFocusClear = focusTypesIntoPage(await readFocusOnce().catch(() => null)) === "clear";
  if (!isFocusClear && !(await isInBrowseMode(current))) return false;
  record(isFocusClear ? { escapeHeldForDialogOfTheWait: true } : { escapeHeldInBrowseMode: true });
  return true;
}

/**
 * A11-743: the Tab walk's clock, from the last `walkPresses` mark of `entries`; `null` when no walk ran. A press that only tried the start
 * (A11-1220) is no step of the walk, so it is left out and a dialog is not counted past it.
 */
function walkClockFrom(entries: readonly object[]) {
  type Mark = { event?: string; pressTimes?: number[]; walkEndedAtMs?: number | null; rejectedPresses?: number; installed?: boolean };
  const all = entries as Mark[];
  // Only the walks after this attempt's install: the diagnostics sink is shared by a capture's retries, and an earlier attempt's walk is not this one's clock.
  const installedAt = all.map((entry) => entry.event).lastIndexOf("dialogWatchInstall");
  const marks = all.slice(installedAt + 1).filter((entry) => entry.event === "walkPresses");
  const last = marks[marks.length - 1];
  return last?.pressTimes ? { pressTimes: last.pressTimes.slice(last.rejectedPresses ?? 0), walkEndedAtMs: last.walkEndedAtMs ?? null } : null;
}

/**
 * A11-743: read the dialog watch and remove it, mark what happened, and return the capture's `dialogEvents`. `null` (never `[]`) when the watch
 * could not be read. A failure here never fails a capture.
 */
export async function finishDialogWatch(
  diag: Pick<Diag, "mark" | "entries">, captureStartEpochMs: number, collect: typeof collectDialogWatch = collectDialogWatch,
): Promise<DialogEvent[] | null> {
  const collected = await collect().catch((error: Error) => ({ entries: null, targetMatch: null, error: error.message }));
  const carried = (diag.entries as { event?: string; entries?: DialogWatchEntry[] | null; frames?: FrameWatchReport | null }[]).filter((mark) => mark.event === "dialogWatchCarried");
  const entries = joinDialogLogs(carried.map((mark) => mark.entries ?? null), collected.entries);
  const { events, dropped } = dialogEventsFromWatch(entries, walkClockFrom(diag.entries), captureStartEpochMs);
  const frames = joinFrameReports([...carried.map((mark) => mark.frames), "frames" in collected ? collected.frames : null]);
  const opened = beforeDialogs(entries); // A11-969: in the mark only, so `dialogEvents` keeps its shape
  diag.mark("dialogWatch", { entryCount: entries?.length ?? null, dropped, targetMatch: collected.targetMatch, error: collected.error ?? null, frames,
    ...(opened.length ? { opened } : {}) });
  return events;
}

/** A11-743: a capture that failed before its watch was read still takes the observer and listeners off a page the next capture may reuse. */
async function tearDownDialogWatch(diag: Pick<Diag, "mark" | "entries">, alreadyRead: boolean): Promise<void> {
  const installs = (diag.entries as { event?: string; installed?: boolean }[]).filter((entry) => entry.event === "dialogWatchInstall");
  // Nothing installed, nothing to take off: a capture that died before the page was read makes no CDP call here (a dead browser would cost seconds).
  if (alreadyRead || !installs[installs.length - 1]?.installed) return;
  const { error } = await collectDialogWatch();
  if (error) diag.mark("dialogWatchTeardownFailed", { error });
}

type OpenOpts = {
  frozenPage?: FrozenPage; screenReaderBackend?: ScreenReaderBackend; jsDialogWatch?: import("./js-dialog-watch.ts").JsDialogWatch; timeStart?: boolean; loadBeforeEveryProbe?: boolean; ownTreeRecording?: boolean;
  /** A11-1138: started before the navigation; `null` unless the request asked for a page timeline. */
  recorder?: PageTimelineRecorder | null;
};

/** This capture's browser on the requested page, and the guard a frozen copy opens before the page starts. */
async function openForCapture(url: string, diag: Diag, app: ReturnType<typeof browserFor>, opts: OpenOpts): Promise<{ browser: Awaited<ReturnType<typeof openPage>>; guard: FrozenGuard | null }> {
  const backend = opts.screenReaderBackend ?? DEFAULT_BACKEND;
  const timeStart = !!opts.timeStart;
  const willRecordTree = !!opts.ownTreeRecording;
  // A11-1046: a timed start has to be a start, and NVDA before Edge, so nothing made ahead is used for it.
  if (timeStart) await endPreparedStart("a timed start");
  const through = { app, backend, jsDialogWatch: opts.jsDialogWatch, recorder: opts.recorder, treeRecording: willRecordTree, beforeBrowser: () => startCleanScreenReader({ backend, timeStart, treeRecording: willRecordTree, diag }) };
  if (opts.frozenPage) return openFrozenPage(url, diag, { ...through, frozenPage: opts.frozenPage });
  return { browser: await openPage(url, diag, through), guard: null };
}

/** The record of how this capture started (A11-1046). */
function cleanStartOf(opts: { preparationWaitMs?: number }, marks: readonly { event?: unknown }[] = []) {
  return cleanStartRecord({ ...startTaken(), waitedMs: opts.preparationWaitMs ?? 0, marks });
}

/** A11-1046: nothing is kept for another capture. A successful one may be ended after its answer; any other is ended now. */
async function endOrLeaveForAfterAnswer({ opts, succeeded, browser, diag }: {
  opts: Parameters<typeof endsAfterAnswer>[0]; succeeded: boolean; browser: Parameters<typeof finishLater>[0]; diag: Diag;
}) {
  if (endsAfterAnswer(opts, succeeded)) finishLater(browser);
  else await stopAndCleanup(diag, browser).catch((e) => diag.mark("cleanupFailed", { error: errMsg(e) }));
}

/** What a request may leave out of the waits our NVDA's session makes. */
interface OwnNvdaWaits {
  /** A11-969: our NVDA's capture presses without resting after a scroll. */
  ownPressAtOnce?: boolean;
  /** A11-1091, for measuring only: `false` presses without waiting for the page and NVDA's buffer to catch up. */
  ownCatchUp?: boolean;
  /** A11-1124: record, or wait for, where the browser has the focus before each NVDA+Tab. Off when absent. */
  ownFocusPlace?: import("./focus-place.ts").FocusPlaceMode;
}

/**
 * @returns {Promise<Capture>}
 *
 * @param {string} url
 * @param {{
 *   task?: string, steps?: number, maxMs?: number, nav?: string, abandonsAtMs?: number,
 *   probeForms?: boolean, probeTables?: boolean, probeFocus?: boolean,
 *   probeNavigation?: boolean, probeElementsList?: boolean, probeOrder?: string,
 *   finishAfterAnswer?: boolean, preparationWaitMs?: number,
 *   auth?: import("./auth-flow.ts").AuthPlan,
 *   browserWaitMs?: number, diagnosticsSink?: object[],
 *   browser?: string, frozenPage?: { clock: string },
 * }} [opts]
 *
 * `browser` is on that list and is NOT read as `opts.browser` anywhere here -- it goes to `browserFor(opts)`
 * whole. So a list derived by grepping `opts.` missed the one option CLAUDE.md documents as arriving per
 * REQUEST (`{"url": "...", "browser": "chrome"}`), and typechecking is what noticed. Deriving a contract
 * from how it is READ finds the fields that are read.
 *
 * DERIVED from every `opts.` this file reads, not from memory. `captureOptions` in `server.ts` reads
 * KNOWN FIELDS ONLY -- which is what lets an older worker ignore a `captureId` it has never heard of --
 * so this list and that one are the same contract stated in two places, and the wire is the thing that
 * has to keep working across a deploy.
 */
export async function captureWithNvda(url: string, opts: CaptureRequest = {}): Promise<Capture> {
  // A11-1126: with `ownPace` every mark of this capture also tells the pace; without it `diag` is the one made here.
  return atOwnPace(opts.ownPace, createDiagnostics((opts.diagnosticsSink as { event: string }[] | undefined)), async (diag) => {
    // A11-1138: the same for `pageTimeline` and its recorder.
    const recorder = pageTimelineFor(opts, { port: CDP_PORT, mark: diag.mark });
    return await captureWithDiagnostics(url, opts, toldToTimeline(diag, recorder), recorder);
  });
}

type CaptureRequest = {
    task?: string; steps?: number; maxMs?: number; nav?: string; abandonsAtMs?: number;
    probeForms?: boolean; probeTables?: boolean; probeFocus?: boolean;
    probeNavigation?: boolean; probeElementsList?: boolean; probeOrder?: string;
    /** A11-1046: leave a successful capture's NVDA and browser for the caller to end after it has answered. */
    finishAfterAnswer?: boolean;
    /** A11-1046: how long the request waited for the cleanup and preparation before this capture. */
    preparationWaitMs?: number;
    auth?: import("./auth-flow.ts").AuthPlan;
    browserWaitMs?: number; diagnosticsSink?: object[];
    browser?: string;
    /** A11-697: capture a frozen copy: block outside requests, fix the clock and randomness, prepare lazy content. */
    frozenPage?: FrozenPage;
    /** A11-737: fails the capture when the page opens a JavaScript dialog; attached as soon as the browser exists. */
    jsDialogWatch?: import("./js-dialog-watch.ts").JsDialogWatch;
    /** A11-814: which screen-reader stack reads the page; guidepup when absent. */
    screenReaderBackend?: ScreenReaderBackend;
    /** A11-1046, for measuring only: a fresh NVDA with its log at debug level, and the stage times from that log. */
    timeStart?: boolean;
    loadBeforeEveryProbe?: boolean;
    /** A11-1258, for finding causes only: our NVDA records the buffer each key was read from. */
    ownTreeRecording?: boolean;
    /** A11-903: how long our NVDA's session waits after each key, in ms. */
    ownStepPauseMs?: number;
    /** A11-1049: end the wait after a press on the browser's and NVDA's signals, with our NVDA. */
    pressEnd?: "signals";
    /** A11-1049, for measuring only: listen on after a press's wait, and count what came, in ms. */
    pressEndCheckMs?: number;
    /** A11-1126, for measuring only: the moments our NVDA's keys are held to (`own-nvda/pace.ts`). */
    ownPace?: OwnPace;
    /** A11-1138, for finding causes only: record what the page did (`page-timeline/recorder.ts`). */
    pageTimeline?: boolean | TimelineWindow;
    /** A11-1183, for finding causes only: the Tab walk and the keyboard's return, over and over (`walk-return-loop.ts`). Never a reading. */
    walkReturnLoop?: WalkReturnLoop;
} & OwnNvdaWaits;

async function captureWithDiagnostics(url: string, opts: CaptureRequest, diag: Diag, recorder: PageTimelineRecorder | null): Promise<Capture> {
  const captureStartedAtMs = Date.now();
  // Which browser this capture drives. Resolved from an allow-list, so an unknown name fails the request
  // here rather than reaching a shell; and recorded on the result, because the browser is evidence — the
  // host's cache key already reserves a slot for it.
  const app = browserFor(opts);
  diag.mark("browserSelected", { id: app.id, name: app.name });
  // Frozen-page mode (A11-697) opens through its own path, which attaches the guard before the page starts. Without
  // `frozenPage` this is the call it always was.
  if (opts.frozenPage && opts.auth) throw new Error("frozenPage cannot be combined with auth");
  forBackend(opts.screenReaderBackend, opts.ownStepPauseMs, opts.ownPressAtOnce, { catchUp: opts.ownCatchUp, focusPlace: opts.ownFocusPlace, treeRecording: opts.ownTreeRecording, press: {
    signals: opts.pressEnd === "signals", checkMs: opts.pressEndCheckMs ?? 0, mark: (fields) => diag.mark("pressWait", fields),
  } });
  // A11-974: a held capture that never reached its `finally` must not leave this one's page scripts wrapped.
  setHoldingTimers(false);
  const { browser, guard } = await openForCapture(url, diag, app, { ...opts, recorder });
  // ADR 0038: an authenticated capture signs in HERE, in the window just launched and before anything reads the
  // page, so the transcript cannot begin during the login. `null` for every capture that asked for none, which
  // leaves everything below byte-for-byte what it was.
  const authentication = await signInIfAsked({ opts, url, diag, browser });
  let viewport;
  try {
    await assertLandedOnRequestedPage(url, diag);
    await assertPageWasServed(url, diag);
    await waitForPageToSettle(diag);
    // A11-697: network idle and a scroll pass, so lazy content is in the same state on every capture.
    await guard?.prepare();
    // A11-667: the same calming on every pass, once the page has settled and before anything reads it.
    const calmed = await calmPage();
    diag.mark("pageCalmed", { phase: "settled", ...calmed });
    // A11-762: the page's tab-stop count as it loaded, which the walk compares with its own at the walk's start.
    diag.mark("tabbableAtLoad", { count: await tabbableCount(), url: await currentPageUrl() });
    // A11-1046: and the page as it loaded, which the probes after the walk compare with before they load it again.
    await installPageStateWatch();
    const notCalmed = calmingIncomplete(calmed);
    if (notCalmed) throw captureFault(FAULT.PAGE_NOT_CALMED, `${notCalmed}, so this capture would read a moving page`);
    // #1513: the CSS viewport this capture is read at, once the page has settled and before any probe can move or
    // resize anything. `server.ts` merges it into this capture's environment (`viewportFromMarks`).
    viewport = await viewportMeasure();
    diag.mark("viewport", viewport);
    markViewportChange(diag, { between: "opening and start", from: lastOfAttempt(diag.entries, "windowSized"), to: viewport });
    // A11-698: is a modal dialog open as the capture begins? Recorded on every capture; `null` when unreadable.
    await markDialogAtStart(diag);
  } catch (error) {
    // A signed-in session must not outlive a capture that failed before it began, and the browser holding it
    // must close. So must the browser of an ordinary capture (A11-679): left running, it holds the profile and
    // fails the next capture's clean start. A wrong page ends the whole profile, since the window on screen may
    // belong to an earlier browser.
    await recorder?.finish();
    await guard?.close();
    await endAfterPreReadFailure(error, preReadFailureSteps({ authentication, diag, browser, app }));
    throw error;
  }
  let succeeded = false;
  let dialogWatchRead = false;
  try {
    const phaseOpts = withLoginWait(opts, authentication);
    const result = await runOnScreenReader(async () => await runCapturePhases(url, phaseOpts, diag, preparationFor(guard)), diag);
    // A11-743: the page dialogs that opened or closed while the capture ran, from the DOM; read once, here, and the watch removed.
    dialogWatchRead = true;
    const dialogEvents = await finishDialogWatch(diag, captureStartedAtMs);
    // A11-1151: the last thing before the answer. A browser that is gone by now took words with it.
    await failIfBrowserLost(browser, diag);
    // A request can complete without throwing while NVDA is silent or still attached to a
    // blank document. Never preserve that state for the next capture: reusing it turns one
    // transient readiness failure into a whole run of confident empty captures. The host-side
    // title verifier will reject the result, but cleanup must make the worker recoverable
    // before that verifier gets a chance to retry.
    const documentReady = (result.diagnostics || []).some(
      (event: Record<string, unknown>) => event.event === "documentReady" && event.ok === true,
    );
    // A11-1183: a loop's answer has no transcript, so it is never one of these: its browser is ended before the answer.
    succeeded = documentReady && Array.isArray(result.transcript) && result.transcript.length > 0;
    return { ...result, dialogEvents, cleanStart: cleanStartOf(opts, result.diagnostics) };
  } finally {
    // A11-1138: read while the browser and the page are still there, on success and on failure.
    await recorder?.finish();
    // A failed capture still takes the observer and listeners off the page.
    await tearDownDialogWatch(diag, dialogWatchRead);
    // A worker is long-lived and serves many captures, so an expectation set by THIS capture and never
    // cleared is not an edge case, it is the normal state between requests -- every `pageTarget()` call
    // outside a capture (`/diagnostics`, a `bringPageToFront` between cases) would otherwise compare the
    // live target against the PREVIOUS capture's URL. That mostly reads as a wrong "fallback" where
    // "no-expected-url" is the truth, and two same-path pages on different hosts would make it a false
    // "matched" -- this repo's most-repeated defect, a stale value read as a current one, in a new place.
    // #1200: BOTH urls, not just the expectation. `setExpectedPageUrl(null)` used to stand here and
    // cleared half the pair -- `resolvedPageUrl` kept the previous capture's landing URL, and its only
    // reset was the first statement of `navigateExisting`, which is per-NAVIGATION and does not run on a
    // capture that never navigates. Everything the paragraph above says about a stale expectation was
    // true of the value beside it, with nothing clearing it at this boundary.
    endCaptureUrls();
    // A11-697: the guard goes before the browser does, on success and on failure, and records what it blocked.
    await guard?.close();
    // The session is destroyed BEFORE the browser is closed (ADR 0038): the purge needs the protocol connection,
    // and a profile that persists on disk would otherwise carry the login into the next capture.
    if (authentication) await authentication.end();
    // Cleanup MUST be unconditional, and it was not.
    //
    // Edge was launched before NVDA was started (until A11-1046), and every phase in between could throw. When
    // `nvda.start` timed out, the throw skipped the cleanup call entirely and left the browser
    // running -- so each failed capture leaked one Edge. Measured on a stuck worker: EIGHT
    // orphaned msedge processes in the logged-on session, on a 4 GB guest, which is exactly
    // the load that makes the NEXT nvda.start time out. Failures compounded until the worker
    // could not capture at all, and all three workers reached that state.
    //
    // A failed capture and an authenticated one (ADR 0038) are ended here, before the answer.
    await endOrLeaveForAfterAnswer({ opts, succeeded, browser, diag });
  }
}

function endsAfterAnswer(opts: { finishAfterAnswer?: boolean; auth?: unknown }, succeeded: boolean) {
  return !!opts.finishAfterAnswer && !opts.auth && succeeded;
}

/**
 * DIAGNOSTIC ONLY: `A11Y_DIAG_SKIP_LOGIN_MARK=1` in the worker PROCESS's environment makes the login leave the window UNMARKED
 * (the launch's own navigation included, A11-879), so a control run can show whether that mark is what makes NVDA read the signed-in page (a11ign #4107). Read per capture, so whoever
 * drives the worker sets it on the server process for the control run and unsets it after. Nothing in the request protocol, the CLI
 * or the Action can set it. **A capture taken with it set is not a product reading**: the record says so with `loginMarkSuppressed`.
 * Only the exact value `1` turns it on; unset, empty or `0` returns nothing, and `beginAuthentication` marks exactly as it always has.
 *
 * @param {{ diag: Diag, env?: Record<string, string | undefined> }} ctx
 * @returns {{ markNavigated?: () => void }}
 */
export function loginMarkOverride({ diag, env = process.env }: { diag: Diag; env?: Record<string, string | undefined>; }): { markNavigated?: () => void; } {
  if (env.A11Y_DIAG_SKIP_LOGIN_MARK !== "1") return {};
  return { markNavigated: () => { unmarkWindowNavigated(); diag.mark("loginMarkSuppressed"); } };
}

/** The options the phases run with: a login that waited for a code window takes the wait out of the capture's budget. */
export function withLoginWait<T extends { maxMs?: number }>(opts: T, authentication: { codeWaitMs: number } | null): T {
  if (!authentication?.codeWaitMs) return opts;
  return { ...opts, maxMs: budgetAfterLoginWait(Number(opts.maxMs || DEFAULT_BUDGET_MS), authentication.codeWaitMs) };
}

/**
 * Sign in when the request carries `auth`; otherwise nothing. A login that fails closes the browser it opened:
 * nothing else can, because the capture never reached its own cleanup.
 *
 * @param {{ opts: any, url: string, diag: Diag, browser: any }} ctx
 * @returns {Promise<{ end: () => Promise<void> } | null>}
 */
async function signInIfAsked({ opts, url, diag, browser }: { opts: Untyped; url: string; diag: Diag; browser: Untyped; }): Promise<{ end: () => Promise<void>; codeWaitMs: number; } | null> {
  if (!opts.auth) return null;
  try {
    return await beginAuthentication({ plan: opts.auth, url, diag, ...loginMarkOverride({ diag }) });
  } catch (error) {
    endCaptureUrls();
    await stopAndCleanup(diag, browser)
      .catch((e) => diag.mark("cleanupFailed", { error: errMsg(e) }));
    throw error;
  }
}

/**
 * What a pre-read failure runs, bound to this capture's collaborators. Exported with its collaborators as `deps` so a
 * test runs the real wiring with fakes (A11-679).
 */
export function preReadFailureSteps(
  { authentication, diag, browser, app }: {
    authentication: { end: () => Promise<void>; } | null; diag: Diag; browser: Untyped; app: Parameters<typeof endCaptureProfile>[2];
  },
  deps = { endCaptureProfile, stopAndCleanup, abandonAuthenticated },
): PreReadFailureSteps {
  const cleanupFailed = (e: unknown) => diag.mark("cleanupFailed", { error: errMsg(e) });
  return {
    authenticated: !!authentication,
    abandonAuthenticated: () => deps.abandonAuthenticated({ authentication: authentication!, diag, browser }),
    endProfile: (why) => deps.endCaptureProfile(diag, why, app).catch(cleanupFailed),
    stopBrowser: () => deps.stopAndCleanup(diag, browser).catch(cleanupFailed),
  };
}

/**
 * The session's end for a capture that failed after signing in but before its own try/finally: purge, then close.
 * @param {{ authentication: { end: () => Promise<void> }, diag: Diag, browser: any }} ctx
 */
async function abandonAuthenticated({ authentication, diag, browser }: { authentication: { end: () => Promise<void>; }; diag: Diag; browser: Untyped; }) {
  await authentication.end();
  endCaptureUrls();
  await stopAndCleanup(diag, browser)
    .catch((e) => diag.mark("cleanupFailed", { error: errMsg(e) }));
}

// The capture proper. Split out so captureWithNvda is nothing but "launch, run, always clean
// up" -- the guarantee is the point, and it should be readable at a glance.
/** A11-1046: an NVDA that is new to this capture, or no capture. Its start time joins the clean-start record. `treeRecording` is the request's (A11-1258). */
async function startCleanScreenReader({ backend, timeStart, treeRecording, diag }: { backend: ScreenReaderBackend; timeStart: boolean; treeRecording: boolean; diag: Diag }) {
  const startedAt = Date.now();
  if (await startScreenReader(diag, { backend, timeStart, treeRecording }) === "adopted") {
    throw captureFault(FAULT.SCREEN_READER_START_FAILED,
      "nvda.start failed: an NVDA an earlier capture may have used is still running, so this capture cannot start clean");
  }
  startTaken().partsMs.screenReader ??= Date.now() - startedAt;
}

/**
 * Bring the machine to a state where a capture can start: window focused, pointer parked, NVDA speaking.
 *
 * One job -- everything here is setup that must succeed before the first keystroke means anything, and
 * every step of it is a condition being waited for rather than a duration being slept.
 *
 */
async function bringUpCaptureEnvironment({ browserWaitMs, timeStart, diag }: { browserWaitMs: number; timeStart: boolean; diag: Diag }) {
  await focusBrowserWindow(browserWaitMs, diag);
  // Own the pointer before anything sends a keystroke. It is a capture INPUT, not a bystander: it holds
  // hover state over whatever it rests on, and guidepup prefixes every captured action with Ctrl, which
  // Edge turns into a magnifier overlay when an image is underneath. See pointer.ts.
  await parkPointer((diag as Untyped));
  // A11-1046: said on the capture itself: its total is not a speed figure, because the logging takes time too.
  if (timeStart) diag.mark("timeStart", { nvdaLogLevel: "DEBUG", totalIsNotASpeedFigure: true });
  // Before anything expensive: prove speech actually comes back. A dead channel discovered here costs one
  // round trip; discovered after the read-through it costs the whole capture and a retry.
  await ensureSpeechChannel(diag);
  await resetSpeechLogs(diag);
}

/**
 * Install the focus-event listener before the capture's OWN first `anchorToTop()`, rather than
 * immediately before `probeFocusOrder` where it used to attach — `known-gaps.md` §42's fix.
 *
 * The listener used to install well after the sweep, `probeFocusContext` and `probeFocusReveal`, any of
 * which can move real DOM focus first (a sweep activating a control under `probeForms`;
 * `probeFocusContext`/`probeFocusReveal` each walking the tab order themselves). `probeFocusOrder`'s own
 * `anchorToTop()` then blurred whatever was left focused, and that blur was the log's first event — a
 * `focusout` with no matching `focusin`, byte-for-byte 2.4.7's F55 signature and nothing of the kind, on
 * all 37 conformant real pages measured (`not-working.md` §22). Installing here means even THIS
 * function's own first `anchorToTop()` call, two lines after this one runs, is a real paired event if the
 * page autofocused something on load.
 *
 * Gated on `shouldInstallFocusEventListenerEarly` (capture-pure.ts), not called unconditionally: without
 * `probeFocus` nothing downstream ever walks the tab order or reads this log, so installing would be a CDP
 * round trip and a page-level listener paid by every capture for evidence nothing will consume. Idempotent
 * either way -- `probeFocusOrderWithEventLog` still installs again immediately before its own walk, and
 * the page-side script's `already: true` branch makes the second call a no-op.
 *
 * INSTALLING THIS EARLY IS ALSO WHAT PUT `resetFocusToDocumentStart` (`browser-session.ts`) AT RISK.
 * `probeFocusReveal` (`§43`) blurs whatever an earlier probe left focused, before this listener existed
 * that blur's `focusout` had no watcher and could not be misread; now it does, and an unbracketed blur
 * would be F55's exact signature against a page that did nothing wrong. See that function's own comment
 * for the bracket that closes it — this file, `rules.ts`'s `focusLossEvidence` and `browser-session.ts`
 * are the three points of one interaction, and none of the three names the other two on its own.
 *
 * @param {Record<string, any>} opts @param {Diag} diag
 */
async function installFocusEventListenerBeforeFirstFocus(opts: Record<string, Untyped>, diag: Diag) {
  if (!shouldInstallFocusEventListenerEarly(opts)) return;
  const install = await installFocusEventLog();
  diag.mark("focusEventListenerEarlyInstall", install);
}

/** @param {string} url @param {Record<string, any>} opts @param {Diag} diag */
async function runCapturePhases(url: string, opts: Record<string, Untyped>, diag: Diag, prepare: () => Promise<unknown>) {
  const steps = Number(opts.steps || DEFAULT_STEPS);
  const browserWaitMs = Number(opts.browserWaitMs || DEFAULT_BROWSER_WAIT_MS);
  const navStrategy = opts.nav === "object" ? "object" : "line";
  const maxMs = Number(opts.maxMs || DEFAULT_BUDGET_MS);

  await bringUpCaptureEnvironment({ browserWaitMs, timeStart: opts.timeStart === true, diag });

  const deadline = Date.now() + maxMs;

  // Start from a known state (browse mode + document top). Safe now that --app
  // gives a chromeless single-page window — earlier this surfaced the browser
  // start page because the window was not controlled. Also cancels NVDA's
  // auto-say-all so it can't race the read.
  // Anchor ONCE, after the gate rather than either side of it.
  //
  // There used to be an anchor here too, from when the read-through followed immediately.
  // The gate does not care where the cursor is -- reporting the document title is
  // position-independent -- and the anchor below re-establishes browse mode and the top
  // regardless, so the earlier one was pure cost: measured at ~3s of a 15.8s capture, since
  // each anchorToTop is two keystroke round trips plus a settle.
  const documentTitle = await waitForDocument(diag);
  // A11-973: a title is the window's, not proof that NVDA is in the page. Before everything that needs the document.
  await markDocumentFocus(diag);
  // A11-819: after NVDA has named the document, so it hears the move, and before the listener, the buffer and the first anchor.
  // Marked on EVERY capture: the Escape hold, the probes and `observed` all go by this mark.
  await enterAndMarkSealedModal(diag, "sealedModal");
  // BEFORE the first `anchorToTop()` below -- `known-gaps.md` §42's fix. See
  // `installFocusEventListenerBeforeFirstFocus`'s own comment for why here, specifically.
  await installFocusEventListenerBeforeFirstFocus(opts, diag);
  // A11-743: on every capture, not only with `probeFocus`: a dialog that opens during a sweep changes what the sweep reads too.
  diag.mark("dialogWatchInstall", await installDocumentWatches());
  // Anchor AFTER the gate. waitForDocument asks NVDA to report the document title, which
  // leaves that title as `lastSpokenPhrase` -- and the read-through deliberately reads the
  // current line in place before its first move, so it captured the TITLE instead of the
  // page's first line. Measured: the h1's "heading, level 1, ..." announcement disappeared
  // from every page ("heading, level N" phrases fell from 105 to 15 across 90 captures) and
  // was replaced by the <title>. Ctrl+Home moves the caret back to the top, which makes the
  // first line the last thing spoken again.
  //
  // I first blamed this on reusing NVDA between captures. It was not: the same loss happens
  // with reuse off. Both changes landed in one run, and the phrase COUNT was unchanged, so
  // neither the benchmark nor capture-check saw it.
  // Rebuild the buffer BEFORE anchoring, so Ctrl+Home lands in the new document rather than moving to the
  // top of the previous one — which is what made the fault produce a first line from the page before.
  // A11-943: a key that reloaded the page took the two listeners just installed with it.
  if ((await refreshBrowseBuffer(diag))?.documentReplaced) {
    await installFocusEventListenerBeforeFirstFocus(opts, diag);
    diag.mark("dialogWatchInstall", await installDocumentWatches());
  }
  // A11-969: our NVDA reads once the page's buffer is quiet, so the first line is from the page as it is then.
  const waited = await markBufferQuiet(diag);
  // A11-820: this Escape closed a `showModal()` dialog before anything was read, so it is held for the dialog the capture began in.
  await anchorToTop(firstAnchorHold(diag, !!waited?.modalOpened));
  await recordStartupHealth(diag);
  if (opts.walkReturnLoop) return walkReturnOnly(url, { loop: opts.walkReturnLoop, abandonsAtMs: opts.abandonsAtMs, diag, prepare });
  const transcript = await readWithRetry({
    steps, navStrategy, deadline, diag,
    title: documentTitle,
    silentAtStart: screenReaderWasSilentAtStart(diag),
  });
  failIfScreenReaderIsMute(transcript, diag);
  const pageTitle = await requestedPageTitle();
  failIfCaptureIsOnWrongWindow(transcript, diag, pageTitle);
  failIfReadOnlyBlank(transcript, diag);
  // A11-1076: before the sweeps, which would be spent on a page that was not read.
  await failIfPageNotRead(transcript, diag, { pageTitle, addresses: [url, lastResolvedPageUrl()], read: readPageContent });
  const { structure, interaction, media, formInputs, observed } = await navigateByStructureThenAudit({
    deadline, diag,
    // A11-1071: when the worker will abandon this attempt, so the Tab walk can stop with its own fault before then.
    abandonsAtMs: opts.abandonsAtMs,
    // A11-782: the frozen guard's preparation, so the walk's reload prepares the page as the load did. Absent without `frozenPage`.
    prepare,
    // A11-750 / A11-760: the probes call this once, before the route probe leaves the page.
    checkReadDocument: () => failIfEndedOnErrorPage(url, diag),
    probeForms: !!opts.probeForms, probeFocus: !!opts.probeFocus, probeTables: !!opts.probeTables,
    probeNavigation: !!opts.probeNavigation,
    probeDialog: !!opts.probeDialog,
    probeFocusReveal: !!opts.probeFocusReveal,
    probeArrows: !!opts.probeArrows,
    probeTyping: !!opts.probeTyping,
    probeFocusContext: !!opts.probeFocusContext,
    // A11-1046: for the comparison of captures with and without the loads between the probes only.
    loadBeforeEveryProbe: opts.loadBeforeEveryProbe === true,
    // NOT a boolean, and the only capture option that is not: it carries the author's values. Passed
    // through rather than normalised here because the CLI validated it against the schema before it was
    // sent — a second, looser validation at this boundary is how two spellings of one contract begin.
    formState: opts.formState,
    probeElementsList: !!opts.probeElementsList,
    probeOrder: opts.probeOrder === "focus-first" ? "focus-first" : undefined,
    task: opts.task,
  });

  // A11-750 moved to A11-760: the end check runs inside the probes (`checkReadDocument`), right before the route probe,
  // because the route probe leaves the page on purpose and its 404 or blocked target is not a page the probes read.
  // A11-711: a page with structure whose sweeps found none of it is a failed capture, never a saved empty one.
  failIfStructureSweepsSkipped(structure, diag);
  failIfReadThroughUia({ frames: structure.frames, documentApis: documentApisRead() }, diag);
  await markViewportAtEnd(diag);
  diag.mark("done", { transcript: transcript.length });
  return {
    url,
    screenReader: "NVDA",
    capturedAt: new Date().toISOString(),
    transcript,
    structure,
    interaction,
    // 1.4.2 evidence, from the DOM. `null` means the probe did not run and is NOT the same as an empty
    // array, which means the page declares no media — the rule reading this makes no claim on null.
    media,
    // 1.3.5 evidence, from the DOM -- #170: each form control's `autocomplete` ATTRIBUTE, `{ tag, type,
    // autocomplete }`. The same contract as `media`: `null` means the census did not run, `[]` means the page
    // has no form control, and `autocomplete: null` on an entry means that control has no attribute.
    formInputs,
    // What this capture ASKED, beside what it heard. See the `Observation` typedef.
    observed,
    diagnostics: diag.entries,
  };
}

/**
 * A11-1262: the size again, after the last probe. Under its own name, because `viewportFromMarks` takes the last
 * `viewport` mark, and this one is read after the route probe. A window's size does not depend on its document.
 *
 * @param diag where the marks go, and where the first reading is
 */
async function markViewportAtEnd(diag: Diag) {
  const atEnd = await viewportMeasure();
  const same = markViewportChange(diag, { between: "start and end", from: lastOfAttempt(diag.entries, "viewport"), to: atEnd });
  diag.mark("viewportAtEnd", { ...atEnd, same });
}

/** A11-1183: what a `walkReturnLoop` capture does in place of the read-through and the probes, and its answer, which is no reading. */
async function walkReturnOnly(url: string, { loop, abandonsAtMs, diag, prepare }: {
  loop: WalkReturnLoop; abandonsAtMs: number | undefined; diag: Diag; prepare: () => Promise<unknown>;
}) {
  await runWalkReturnLoop({
    loop, diag, abandonsAtMs,
    round: (deadline, afterStep) => walkAndReturn({ deadline, abandonsAtMs, diag, prepare, afterStep }),
  });
  diag.mark("done", { transcript: 0 });
  return {
    url, screenReader: "NVDA", capturedAt: new Date().toISOString(), transcript: [] as string[],
    structure: {} as CapturedStructure, interaction: {} as CapturedInteraction,
    diagnosticOnly: DIAGNOSTIC_ONLY, diagnostics: diag.entries,
  };
}
