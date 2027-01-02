/**
 * OUR NVDA behind `ScreenReaderSession` (A11-814, step 6): `lifecycle.ts` starts and stops it, and the add-on presses
 * the keys and says what NVDA said.
 *
 * WHEN A STEP ENDS. Every key ends no earlier than its `scriptDone`, the marker NVDA runs behind the key's script.
 * - An arrow, a letter or an NVDA command in browse mode ends there: everything it says, its script says.
 * - Tab, Enter, Space, the Elements List's NVDA+F7, and any other key but an NVDA command in focus mode or outside a
 *   document (a dialog) speak from browser events, so they wait for the event and then for NVDA's queue to empty
 *   (`settled`), within a window for the kind. No event in the window is a silent step, once NVDA's main thread has
 *   answered a ping.
 * - A Tab, an Enter or a Space that saw its event and an empty queue but heard nothing waits on for a first phrase,
 *   up to `firstSpeechMs` after `scriptDone`: NVDA has spoken as late as 366 ms after such a key.
 * - A step that waited ends with a ping while it is still under way, so what NVDA said before the `pong` is its own.
 * - A page load waits for the buffer, within the page budget.
 * - An Escape in browse mode goes to the page, which may answer by moving the focus: it waits for `gainFocus` and the empty
 *   queue, at most `escapeMs`, so the next key does not overtake that answer (A11-973).
 *
 * BEFORE AN ACTIVATION (`act()`, A11-1012) NVDA is brought to silence as guidepup does before every key: Control alone,
 * then `cancel` or the answer to a ping, which is behind any `cancel` there will be (A11-1116), then `cancelSettleMs`, again while anything but the page's live text was spoken
 * (A11-1122: a page whose text never rests is never silent). It is no step: it adds
 * nothing to the phrase log, and what is heard meanwhile is late. guidepup never gives up; this presses the key after
 * `stopReadingMs`, which is past the 5 s the worker gives an Enter on a page that is not held.
 *
 * BEFORE A KEY (A11-1091) the page near what it reads, and NVDA's buffer, are waited for where they are still changing:
 * the rule and its sources are in `page-caught-up.ts`. `press`, `act` and `type` (once a call) all pass through `step()`'s
 * one question. The wait is no part of the step's own times.
 *
 * BEFORE NVDA+Tab (A11-1124), where the request asked: where the page drew the focus and where NVDA has it are recorded,
 * then and again after the key (`focus-place.ts`). Nothing waits, and it is no part of the step's times.
 *
 * WHAT IS LOGGED is one phrase per key, and "" for a silent one: the utterance that answers the key (`page-speech.ts`,
 * A11-1122), which on a still page is the step's first. A page that speaks by itself does not answer.
 * A key with no answer keeps its "" until the next key: speech that comes later, before that key's `gesture`, is judged
 * the same way and takes the entry's place (A11-1133, `late-answer.ts`). However late it came, it is what NVDA said.
 * Every utterance, with its cause and time, goes to the capture's diagnostics; one that arrives after its step ended
 * is listed there as late.
 *
 * THE MODE is what the add-on says NVDA is in (`mode` on `scriptDone`, `buffer` and `pong`, A11-903), never the sound
 * NVDA plays for it: that is silent when the mode matches the last one NVDA reported. A waiting step asks again when it
 * has ended, since the browser's events can change the mode after the key's script.
 *
 * A WAIT ENDS ON WHAT NVDA SAYS, and its time limit only ends a wait that failed (A11-1116). Where the mode is asked
 * (`settledMode`) and NVDA has none, the add-on's `focus` question says where Windows has the focus. Some bounds are
 * instead a time listened for, since nothing says that an answer is not coming: `docs/own-nvda-waits-a11-1116.md`.
 *
 * A FAULT (the socket gone, a key that was never pressed, no `scriptDone`, a frozen main thread, events lost) ends the
 * session: every later call fails with it, and the capture fails on it (`fault()`), however its own calls caught it.
 */
import { setTimeout as sleep, setImmediate as yieldToIo } from "node:timers/promises";
import { captureFault, FAULT } from "../capture-faults.ts";
import { BUFFER_QUIET, waitForQuietBuffer, type BufferQuietBounds, type BufferQuietWait } from "../buffer-quiet.ts";
import { BUFFER_READY_BUDGET_MS } from "../capture-pure.ts";
import type { FocusAnswer } from "../document-focus.ts";
import { errorText } from "../error-text.ts";
import { FocusPlace, type FocusPlaceBounds, type FocusPlaceIo, type FocusPlaceMode, type FocusPlaceRecord, type FocusPlaceStep } from "../focus-place.ts";
import { CatchUp, type CatchUpBounds, type CatchUpRecord, type CaughtUp, type Question, type NearAnswer } from "../page-caught-up.ts";
import { PAGE_ANSWER_MS, type PageChanges } from "../page-changes.ts";
import { answerKindOf, answerOf, causedByLiveRegion, isLiveText, liveKeys, neverLive, type AnswerKind, type LiveTextSnapshot, type PageRead, type SpokenUtterance, type Stretch } from "../page-speech.ts";
import type { RouteDocumentEnd, RouteDocumentMark } from "../route-document.ts";
import type { Command, PressSpeech, ReadingMode, ScreenReaderSession } from "../screen-reader-session.ts";
import { AddonClient, type StreamEvent } from "./client.ts";
import { characterKey, nvdaKey, OWN_KEYBOARD_COMMANDS, type OwnCommand } from "./keys.ts";
import { LateAnswers } from "./late-answer.ts";
import { startOwnNvda, type OwnNvda, type OwnNvdaOptions } from "./lifecycle.ts";
import type { StartAsk } from "./session.types.ts";
import { spokenPhrase } from "./speech-text.ts";
import { EventOrder } from "./tree-recording.ts";
import type { EventOrderRecord, OrderPlace } from "./tree-recording.types.ts";

/** How long each thing is waited for, in ms. */
export const STEP_BOUNDS = {
  /** From sending a key to NVDA's `gesture` for it, and from there to its `scriptDone`. Passing either is a fault. */
  gestureMs: 5_000,
  scriptMs: 5_000,
  /**
   * From `scriptDone` to the browser's event and the empty queue. A key reaches its first utterance in 427 ms at the
   * slowest of A11-794's 5,915 steps, and a late Tab utterance in 348 ms after a 250 ms quiet window.
   */
  tabMs: 1_000,
  activationMs: 1_000,
  /**
   * From `scriptDone` of a browse-mode Escape: the latest focus seen to follow one came 328 ms after it (A11-973). A time
   * listened for where no focus follows: nothing says that a page will not answer from a timer of its own.
   */
  escapeMs: 400,
  /** From `scriptDone`, for a Tab or an activation that has heard nothing: the wait guidepup has for a first phrase. */
  firstSpeechMs: 500,
  /** Before `act()`'s key, after Control's `cancel`: a time listened for, as guidepup does (`NVDAClient.#stopReading`). */
  cancelSettleMs: 250,
  /** The most that preparation takes on a page that never stops talking. */
  stopReadingMs: 10_000,
  /** Typing and plain keys in focus mode: guidepup's own wait for a first phrase, which lost none. */
  fieldMs: 500,
  /** The worker's own budget for a document to become readable. */
  pageMs: BUFFER_READY_BUDGET_MS,
  /** A buffer a key set loading: with `activationMs`, under the 5 s the worker gives an Enter (more on a held page). */
  loadingAfterKeyMs: 3_000,
  pingMs: 2_000,
  /**
   * Before a mode is trusted: this long with no speech, browser event or buffer change (a late Tab utterance came
   * 348 ms after a 250 ms quiet window), giving up on quiet after `modeSettleMs` on a page that never stops.
   */
  modeQuietMs: 500,
  modeSettleMs: 3_000,
  /** The limit on the wait for a document that can say its mode: reaching it is an error. */
  modeDocumentMs: 5_000,
  /** The wait for a quiet buffer before the read-through (A11-969). */
  bufferQuietMs: BUFFER_QUIET.quietMs,
  bufferCeilingMs: BUFFER_QUIET.ceilingMs,
  /**
   * After the focus is asked for again (A11-973), the limit on its `gainFocus` in a document. Outside one, how long a
   * mode is waited for.
   */
  refocusMs: 5_000,
  /** After a key replaced the page: the most its new document is waited for, and of that, for its load to complete. */
  routeCeilingMs: 5_000,
  routeCompleteMs: 1_000,
};

export type StepBounds = typeof STEP_BOUNDS;

type Kind = "script" | "tab" | "activation" | "field" | "escape" | "page";

/** The browser events that end a step of each waiting kind. */
const ENDING_EVENTS: Record<Exclude<Kind, "script" | "page">, readonly string[]> = {
  tab: ["gainFocus"],
  escape: ["gainFocus"],
  activation: ["gainFocus", "valueChange", "stateChange", "documentLoadComplete", "liveRegionChange", "alert", "nameChange"],
  field: ["typedCharacter", "valueChange", "gainFocus", "stateChange", "nameChange"],
};

interface Utterance {
  phrase: string;
  /** Milliseconds after the gesture of its step (for late speech, of the step it came after), on the add-on's clock. */
  ms: number;
  cause: StreamEvent["trigger"];
  from?: StreamEvent["source"];
  /** Whether a key's script made it, and not an event handler meanwhile. */
  inScript?: boolean;
}

interface Step {
  key: string;
  id: number;
  kind: Kind;
  gestureAt: number;
  /** When the key was sent, on the worker's clock in epoch ms: the clock of the `dialogWatch` mark's scrolls (A11-969). */
  sentAtEpochMs: number;
  /** When this process read the key's `scriptDone`, on its own clock. */
  scriptDoneAt: number;
  utterances: Utterance[];
  cancels: number;
  sounds: string[];
  /** The browser events NVDA ran since the key, each with when it first ran, in ms after the gesture. */
  events: Map<string, number>;
  /** The first of them that could end this step, for an activation: what NVDA saw when nothing was said. */
  endingEvent?: { name: string; ms: number };
  /** What was done before the key, for `act()`. */
  preparation?: Preparation;
  /** The wait before the key for the page and the buffer to catch up, on a step that waited. */
  caughtUp?: CaughtUp;
  /** What asking and waiting before the key took, whether or not it was held; absent where the page was not asked. */
  heldMs?: number;
  /** What the questions before the key answered (A11-1091). */
  question?: Question;
  /** A11-1124: where the page and NVDA had the focus before an NVDA+Tab. */
  focusPlace?: FocusPlaceStep;
  endedBy?: "scriptDone" | "event" | "window" | "buffer" | "page-budget";
  /** When the step closed, in ms after its key was sent, on the worker's clock (A11-1133). */
  closedMs?: number;
  /** The utterance that answered the key after the step had closed, and its time after the key on the add-on's clock. */
  lateAnswer?: { phrase: string; ms: number };
  /** The window that bounded the wait after `scriptDone`, for the kinds that have one. */
  windowMs?: number;
  /** The mode NVDA was in when the step had ended. */
  mode?: ReadingMode | null;
}

/** How NVDA was brought to silence before an activation. */
interface Preparation {
  /** Control presses, and in how many NVDA's `cancel` came. */
  rounds: number;
  cancels: number;
  ms: number;
  /** Speech was still arriving after `stopReadingMs`, and the key was pressed over it. */
  gaveUp: boolean;
}

/** What the capture's diagnostics carry of this backend. */
export interface OwnNvdaRecord {
  steps: Omit<Step, "events" | "gestureAt" | "scriptDoneAt" | "id">[];
  /**
   * Speech that was not its step's own, or arrived after it had ended, with its cause. `readMs` is when the worker read
   * it, in ms after that step's key was sent (A11-1133).
   */
  late: (Utterance & { afterStep: number; readMs?: number })[];
  /** The pause after each key that the request asked for (A11-903), in ms. */
  stepPauseMs: number;
  /** The request left out the rest before a press (`ownPressAtOnce`, A11-969). */
  pressAtOnce: boolean;
  /** Why the add-on could not read the mode, when it could not: it then says `null`, as for no document. */
  modeErrors: string[];
  /** A11-1046: each API the add-on said NVDA read a document through (`virtualBuffer`, `uia`); empty from an older add-on. */
  documentApis: string[];
  /** A11-1091: what the waits before the keys came to; absent from a capture that did not ask the page. */
  catchUp?: CatchUpRecord;
  /** A11-1124: what the questions and waits before NVDA+Tab came to; absent unless the request asked. */
  focusPlace?: FocusPlaceRecord;
  /** A11-1296: the order the add-on's events came in; absent unless the request asked for the tree record. */
  order?: EventOrderRecord;
}

/**
 * `page` is the watch the waits before the keys ask (A11-1091): without one, no key waits, and with `catchUp` false none
 * waits for a change. `focusPlace` is the request's `ownFocusPlace` (A11-1124), off when absent. `liveText` reads the page's
 * live-text log (A11-1122): without it, only an utterance's cause says it was the page's own.
 */
export type CaptureOptions = {
  stepPauseMs?: number; pressAtOnce?: boolean; page?: PageChanges | null; liveText?: ReadLiveText | null;
  catchUp?: boolean; focusPlace?: FocusPlaceMode; treeRecording?: boolean;
};
export type ReadLiveText = () => Promise<LiveTextSnapshot | null>;

export interface OwnSession extends ScreenReaderSession {
  /** Forget the previous capture's record and take this one's pause. The phrase log is cleared by the worker's own reset. */
  beginCapture(options?: CaptureOptions): void;
  record(): OwnNvdaRecord;
  /** Bring in what the add-on still holds, before the record of a capture that asked for the tree is read (A11-1296). */
  closeRecord(): Promise<void>;
  /** Close the capture's page watch: no later key waits. The record stays. */
  endCapture(): void;
  /** The fault that ended this session, as the error to fail the capture with; `null` when there is none. */
  fault(): Error | null;
}

export interface OwnSessionDeps {
  start?: (options: OwnNvdaOptions) => Promise<OwnNvda>;
  bounds?: Partial<StepBounds>;
  catchUpBounds?: Partial<CatchUpBounds>;
  focusPlaceBounds?: Partial<FocusPlaceBounds>;
}

interface Running {
  nvda: OwnNvda;
  client: AddonClient;
}

/** A step as the record keeps it, without what only the wait needed. */
function recorded({ key, kind, sentAtEpochMs, utterances, cancels, sounds, endedBy, windowMs, endingEvent, preparation, caughtUp, question, focusPlace, heldMs }: Step,
  mode: ReadingMode | null): OwnNvdaRecord["steps"][number] {
  return { key, kind, sentAtEpochMs, utterances, cancels, sounds, mode, ...(endedBy ? { endedBy } : {}), ...(windowMs === undefined ? {} : { windowMs }),
    ...(endingEvent ? { endingEvent } : {}), ...(preparation ? { preparation } : {}), ...(caughtUp ? { caughtUp } : {}), ...(question ? { question } : {}), ...(heldMs === undefined ? {} : { heldMs }),
    ...(focusPlace ? { focusPlace } : {}) };
}

const CARRIES_MODE: readonly string[] = ["scriptDone", "buffer", "pong"];

/** What shows NVDA has not caught up yet. */
const NEWS: readonly string[] = ["speech", "event", "buffer"];
const isNews = (event: StreamEvent) => NEWS.includes(event.type);

/** How often NVDA has run a `gainFocus`, and reported a buffer that exists. */
interface FocusNews {
  gainFocuses: number;
  buffers: number;
}

/**
 * What the `focus` question came to: the mode, or `null` where there is none to wait for; a buffer to wait for; or what
 * is missing, and why (the rest of the error's sentence), until there is news past `seen`.
 */
type Looked = { mode: ReadingMode | null } | "loading" | { missing: string; why: string; seen: FocusNews };

/** Chromium's document gets no buffer while `BUSY`, where `loadChromiumVBufOnBusyState` is off (`chromium.py`). */
const isBusy = (source: StreamEvent["source"]) => source?.states?.includes("BUSY") === true;

/** The first event NVDA ran since the key that could end an activation; `events` keeps them in the order they ran. */
function endingEventOf({ events }: Step): Step["endingEvent"] {
  const first = [...events].find(([name]) => ENDING_EVENTS.activation.includes(name));
  return first && { name: first[0], ms: first[1] };
}

/** What asking the page came to before a key. */
interface Asked {
  caughtUp: CaughtUp | null;
  question: Question | null;
  heldMs?: number;
}
const NOT_ASKED: Asked = { caughtUp: null, question: null };

class Session {
  private running: Running | null = null;
  private log: string[] = [];
  private steps: OwnNvdaRecord["steps"] = [];
  private late: OwnNvdaRecord["late"] = [];
  /** The keys with no answer yet. */
  private readonly unanswered = new LateAnswers();
  /** The command id of each step in `steps`. */
  private stepIds: number[] = [];
  private current: Step | null = null;
  /** The key sent and not yet run, a step's or a preparation's: an add-on error for it is the key not pressed. */
  private pressing: { key: string; id: number } | null = null;
  /** Every speech and `cancel` since the session was made: a preparation asks whether either grew. */
  private speechHeard = 0;
  private cancelsHeard = 0;
  private bufferChanges = 0;
  private readonly focusNews: FocusNews = { gainFocuses: 0, buffers: 0 };
  /** When the focused document's buffer was last updated, and how many updates there had been at the last key. */
  private bufferChangedAt: number | null = null;
  private bufferChangesAtKey = 0;
  private page: PageChanges | null = null;
  private liveText: ReadLiveText | null = null;
  /** When the last call that could change the page ended (A11-1122). */
  private changedPageAt = 0;
  /** The stretch of the last step where it was an Escape: an Escape right after it is judged by it. */
  private escapeStretch: Stretch | null = null;
  private catchUp: CatchUp | null = null;
  private readonly catchUpBounds: Partial<CatchUpBounds>;
  private focusPlace: FocusPlace | null = null;
  private readonly focusPlaceBounds: Partial<FocusPlaceBounds>;
  /** When the last Tab or Shift+Tab was sent, in epoch ms; `null` before the capture's first. */
  private tabSentAt: number | null = null;
  private failure: (Error & { code: string }) | null = null;
  private nextId = 0;
  private lastGestureAt = 0;
  private mode: ReadingMode | null = null;
  /** A mode sound between two steps: what NVDA last reported may no longer hold. */
  private modeInDoubt = false;
  private stepPauseMs = 0;
  private pressAtOnce = false;
  /** The next key is not sent before this: the request's pause after the last one. */
  private pausedUntil = 0;
  private modeErrors: string[] = [];
  private documentApis = new Set<string>();
  /** A11-1296: collected only for a capture that asked for the tree record. */
  private order: EventOrder | null = null;
  /** NVDA last reported no document under the focus: a dialog, where keys are the application's. */
  private outsideDocument = false;
  private buffer: { state: string; document: number | null } = { state: "none", document: null };
  /** How many `documentLoadComplete` events NVDA has run. */
  private loads = 0;
  /** The add-on has said NVDA's queue is empty since the last news from it. */
  private queueEmpty = false;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly options: OwnNvdaOptions;
  private readonly startNvda: (options: OwnNvdaOptions) => Promise<OwnNvda>;
  private readonly bounds: StepBounds;

  constructor(options: OwnNvdaOptions, { start = startOwnNvda, bounds = {}, catchUpBounds = {}, focusPlaceBounds = {} }: OwnSessionDeps = {}) {
    this.catchUpBounds = catchUpBounds;
    this.focusPlaceBounds = focusPlaceBounds;
    this.options = options;
    this.startNvda = start;
    this.bounds = { ...STEP_BOUNDS, ...bounds };
  }

  /** One thing at a time: a caller that gave up on a key does not take its events from the next one's. */
  private serially<T>(run: () => Promise<T>): Promise<T> {
    const done = this.queue.then(run);
    this.queue = done.catch(() => undefined);
    return done;
  }

  start(asked: StartAsk = {}): Promise<void> {
    return this.serially(async () => {
      await this.shutDown(); // a session forgotten without being stopped is cold-started, never adopted
      const nvda = await this.startNvda({ ...this.options, ...asked });
      this.running = { nvda, client: new AddonClient(nvda.channel) };
      this.failure = null;
      // Here, and not at first use: the check that NVDA speaks would judge an outdated add-on mute, and restart it.
      try {
        this.requireBuild();
      } catch (outdated) {
        // A refused NVDA is not left running; a stop that fails must not take the refusal's place.
        await this.shutDown().catch(() => undefined);
        throw outdated;
      }
      this.mode = null;
      this.modeInDoubt = false;
      this.outsideDocument = false;
      this.buffer = { state: "none", document: null };
      this.loads = 0;
      this.queueEmpty = false;
      this.forgetLog();
    });
  }

  private forgetLog(): void {
    this.log = [];
    this.unanswered.forget();
  }

  stop(): Promise<void> {
    return this.serially(() => this.shutDown());
  }

  private async shutDown(): Promise<void> {
    const running = this.running;
    if (!running) return;
    this.running = null;
    running.client.close();
    await running.nvda.stop();
  }

  beginCapture({ stepPauseMs = 0, pressAtOnce = false, page = null, liveText = null, catchUp = true, focusPlace = "off", treeRecording = false }: CaptureOptions = {}): void {
    this.endCapture();
    this.order = treeRecording ? new EventOrder() : null;
    this.page = page;
    this.liveText = liveText;
    this.changedPageAt = 0;
    this.escapeStretch = null;
    this.catchUp = page && catchUp ? new CatchUp(this.catchUpBounds) : null;
    this.focusPlace = page && focusPlace !== "off" ? new FocusPlace(this.focusPlaceBounds) : null;
    this.tabSentAt = null;
    this.bufferChangedAt = null;
    this.bufferChangesAtKey = this.bufferChanges;
    this.stepPauseMs = stepPauseMs;
    this.pressAtOnce = pressAtOnce;
    this.steps = [];
    this.late = [];
    this.unanswered.forget();
    this.stepIds = [];
    this.modeErrors = [];
    this.documentApis = new Set();
    this.pausedUntil = 0;
  }

  record(): OwnNvdaRecord {
    return { steps: this.steps, late: this.late, stepPauseMs: this.stepPauseMs, pressAtOnce: this.pressAtOnce, modeErrors: this.modeErrors,
      documentApis: [...this.documentApis], ...(this.catchUp ? { catchUp: this.catchUp.record() } : {}),
      ...(this.focusPlace ? { focusPlace: this.focusPlace.record() } : {}),
      ...(this.order && { order: this.order.record(this.running?.nvda.channel.hello) }) };
  }

  /** The add-on holds a run of reads until another event follows it, which a `pong` is. A capture is not failed for this. */
  closeRecord(): Promise<void> {
    return this.serially(async () => {
      if (!(await this.answersStill())) this.order?.cutShort();
    });
  }

  private async answersStill(): Promise<boolean> {
    try {
      return await this.pong();
    } catch {
      return false;
    }
  }

  endCapture(): void {
    this.page?.close();
    this.page = null;
    this.liveText = null;
  }

  fault(): Error | null {
    const lost = this.running?.client.lost; // lost after the last key: no step met it
    if (lost) this.failure ??= captureFault(FAULT.OWN_NVDA_SOCKET_CLOSED, lost.message);
    return this.failure;
  }

  press(key: string): Promise<void> {
    return this.serially(async () => {
      await this.pause();
      await this.step(nvdaKey(key), () => this.kindOf(nvdaKey(key)));
      this.pausedUntil = Date.now() + this.stepPauseMs;
    });
  }

  /** Enter on what NVDA is on, from silence, and logged as guidepup logs it (A11-1012). */
  act(): Promise<void> {
    return this.serially(async () => {
      await this.pause();
      const asked = await this.awaitCaughtUp(true); // before NVDA is silenced: the wait may let it speak
      const preparation = await this.stopReading();
      await this.step(nvdaKey("Enter"), () => "activation", { preparation, asked });
      this.pausedUntil = Date.now() + this.stepPauseMs;
    });
  }

  /** guidepup's `#stopReading`: Control until a round in which nothing is spoken, within `stopReadingMs`. */
  private async stopReading(): Promise<Preparation> {
    const startedAt = Date.now();
    let rounds = 0;
    let cancels = 0;
    let spoke = true;
    this.takeArrived(); // what is already here is no part of the first round
    while (spoke && Date.now() - startedAt < this.bounds.stopReadingMs) {
      const heardBefore = this.late.length;
      const cancelled = this.cancelsHeard;
      await this.pressControl();
      rounds += 1;
      if (this.cancelsHeard > cancelled) cancels += 1;
      await this.until(() => false, this.bounds.cancelSettleMs);
      spoke = await this.anyButLiveText(this.late.slice(heardBefore));
    }
    return { rounds, cancels, ms: Date.now() - startedAt, gaveUp: spoke };
  }

  /** Was anything said that the page did not say by itself (A11-1122)? No step is under way, so all speech is `late`. */
  private async anyButLiveText(heard: readonly Utterance[]): Promise<boolean> {
    const rest = heard.filter((utterance) => !causedByLiveRegion(utterance));
    if (rest.length === 0 || rest.some(neverLive)) return rest.length > 0;
    const page = await this.readLiveText();
    const texts = page ? liveKeys(page.snapshot) : new Set<string>();
    return rest.some((utterance) => !isLiveText(utterance, texts));
  }

  /** The page's live-text log, `null` when there is none or the page does not answer in time (an open dialog can keep it). */
  private async readLiveText(): Promise<PageRead | null> {
    if (!this.liveText) return null;
    const askedAtMs = Date.now();
    const limit = new AbortController();
    const snapshot = await Promise.race([
      this.liveText().catch(() => null),
      sleep(PAGE_ANSWER_MS, null, { signal: limit.signal }).catch(() => null),
    ]);
    limit.abort();
    return snapshot && { snapshot, askedAtMs, answeredAtMs: Date.now() };
  }

  /** Control alone, and NVDA's `cancel` for it, which does not come when speech was already cancelled. */
  private async pressControl(): Promise<void> {
    const { client } = this.connected();
    const sent = { key: "control", id: ++this.nextId };
    const cancelled = this.cancelsHeard;
    this.pressing = sent;
    try {
      this.send(() => client.sendKey(sent.key, sent.id));
      await this.marker(sent);
    } finally {
      this.pressing = null;
    }
    // NVDA cancels speech before the key's script runs, so a ping sent now is behind the `cancel`, if one is coming.
    if (this.cancelsHeard === cancelled) await this.ping();
  }

  type(text: string): Promise<void> {
    return this.serially(async () => {
      await this.pause();
      // The record names no character: what was typed is the author's, and a field may hold a secret.
      // The page is asked once a call, before the first character.
      let asked = await this.awaitCaughtUp(true);
      // Judged as a whole, from before its first character: a field's message after "1" is not the page talking by "3".
      const stretch = { afterMs: this.changedPageAt, beforeMs: Date.now() };
      for (const character of text) {
        await this.step(characterKey(character), () => this.kindOf(characterKey(character)), { recordAs: "typed", asked, stretch });
        asked = NOT_ASKED;
      }
      this.pausedUntil = Date.now() + this.stepPauseMs;
    });
  }

  /**
   * The wait after the last key, taken before the next one: a caller's bound on a key then never holds that key's own
   * pause (an Enter has 5 s, of which a page load can use 4). Typed text is one call, so it is paused after as a whole.
   */
  private async pause(): Promise<void> {
    const left = this.pausedUntil - Date.now();
    if (left > 0) await sleep(left);
  }

  async lastSpokenPhrase(): Promise<string> {
    return (await this.spokenPhraseLog()).at(-1) ?? "";
  }

  spokenPhraseLog(): Promise<string[]> {
    return this.serially(async () => {
      // The worker polls this for quiet, so each read lets the socket and the timers run.
      await yieldToIo();
      this.connected();
      this.takeArrived();
      await this.answerLate();
      return [...this.log];
    });
  }

  clearSpokenPhraseLog(): Promise<void> {
    return this.serially(async () => {
      this.connected();
      this.takeArrived();
      this.forgetLog();
    });
  }

  private answerLate(): Promise<void> {
    return this.unanswered.answer(this.log, () => this.readLiveText());
  }

  /**
   * The mode once NVDA has caught up; `null` where its focus has no document. `pageExpected` says the page holds the
   * keyboard or was just brought to the front, so a focus outside any document is one its focus event has yet to move.
   * Throws, with the reason, when `modeDocumentMs` passes on a wait.
   */
  settledMode({ pageExpected = false }: { pageExpected?: boolean } = {}): Promise<ReadingMode | null> {
    return this.serially(async () => {
      this.takeArrived();
      const deadline = Date.now() + this.bounds.modeDocumentMs;
      const failed = (missing: string, why: string) => new Error(`${missing} in ${this.bounds.modeDocumentMs} ms${why}`);
      for (;;) {
        if (this.buffer.state === "loading") await this.until(() => this.buffer.state !== "loading", this.bounds.pageMs);
        await this.quiet();
        await this.ping(); // answered behind everything already in NVDA's queue
        if (this.mode !== null) return this.mode;
        const looked = this.buffer.state === "loading" ? "loading" : await this.lookForDocument(pageExpected, deadline);
        if (looked === "loading") {
          if (Date.now() >= deadline) throw failed("no mode", ": NVDA's document is still loading");
          continue;
        }
        if ("mode" in looked) return looked.mode;
        if (Date.now() >= deadline || !(await this.newsPast(looked.seen, deadline - Date.now()))) throw failed(looked.missing, looked.why);
      }
    });
  }

  /** Ask where Windows has the focus, and where it is in a document, wait for NVDA to have taken it. */
  private async lookForDocument(pageExpected: boolean, deadline: number): Promise<Looked> {
    const before = { ...this.focusNews };
    const { source, inDocument } = await this.askFocus();
    await this.ping(); // the question's own `gainFocus` is queued ahead of this pong, so it is not news
    const seen = { gainFocuses: Math.min(this.focusNews.gainFocuses, before.gainFocuses + (source ? 1 : 0)), buffers: before.buffers };
    if (!source) return { missing: "no document", why: ": NVDA found no focus object", seen };
    const role = source.role ?? "control"; // never its name: that is the page's text (ADR 0047)
    if (inDocument !== true) {
      return pageExpected ? { missing: "no document", why: `: NVDA's focus is on a ${role} outside any document`, seen } : { mode: null };
    }
    if (!(await this.tookFocus(before.gainFocuses, deadline - Date.now()))) {
      return { missing: "no gainFocus", why: ` for the ${role} it was asked to take`, seen };
    }
    if (this.mode !== null) return { mode: this.mode };
    if (this.buffer.state === "loading") return "loading";
    if (!isBusy(source)) return { mode: null };
    return { missing: "no document", why: `: NVDA's focus is on a busy ${role}`, seen: { ...this.focusNews } };
  }

  /** The add-on asks Windows where the focus is, and queues that as a `gainFocus` where there is an object. */
  private async askFocus(): Promise<StreamEvent> {
    const { client } = this.connected();
    const id = ++this.nextId;
    // What NVDA says for a focus it is asked to take again is the question's, not the last key's (A11-1133).
    this.unanswered.close();
    this.send(() => client.sendFocus(id));
    return await this.until((event) => event.type === "focusRetaken" && event.id === id, this.bounds.scriptMs)
      ?? await this.missed(FAULT.OWN_NVDA_NO_SCRIPT_DONE, `no answer to the focus question in ${this.bounds.scriptMs} ms`);
  }

  /**
   * A `gainFocus` past `before`, then the queue's `settled`, before which the add-on reports a buffer that changed, then
   * a ping. `false` when no `gainFocus` came in `ms`.
   */
  private async tookFocus(before: number, ms: number): Promise<boolean> {
    const deadline = Date.now() + ms;
    const ran = () => this.focusNews.gainFocuses > before;
    if (!ran() && !(await this.until(ran, ms))) return false;
    if (!this.queueEmpty) await this.until(() => this.queueEmpty, deadline - Date.now());
    await this.ping();
    return true;
  }

  private async newsPast(seen: FocusNews, ms: number): Promise<boolean> {
    const news = () => this.focusNews.gainFocuses > seen.gainFocuses || this.focusNews.buffers > seen.buffers;
    return news() || !!(await this.until(news, ms));
  }

  /**
   * An add-on whose `hello` lacks `bufferChanges` never reports an update, and its silence would be read as a still page.
   * One that lacks `focusCommand` cannot be asked for its focus, which would only show on the capture that needs it.
   * One that lacks `documentApi` never says a document is read through UIA, and its silence would pass the capture (A11-1046).
   * One that lacks `nearLine` cannot say where the next key reads, and no step would wait for the page there (A11-1091).
   * One that lacks `scriptSpeech` cannot tell a browser's notice from the title, and would have no title here (A11-1046).
   */
  private requireBuild(): void {
    const { hello } = this.connected().nvda.channel;
    const lacks = hello.bufferChanges !== true ? "report buffer changes"
      : hello.focusCommand !== true ? "take its focus again when asked"
      : hello.documentApi !== true ? "say which API a document is read through"
      : hello.scriptSpeech !== true ? "say which speech a key's script made"
      : hello.nearLine !== true ? "say where its next key reads" : null;
    if (lacks) this.fail(FAULT.OWN_NVDA_BUILD_OUTDATED, `our NVDA does not ${lacks}: install the build this worker was made for`);
  }

  /** The mode NVDA is in now, `null` when its focus is in no document; a document still loading is waited for. */
  documentMode(): Promise<ReadingMode | null> {
    return this.serially(async () => {
      this.takeArrived();
      return this.loadedMode();
    });
  }

  /** The mode after everything already in NVDA's queue, a buffer it shows loading waited for within the page budget. */
  private async loadedMode(): Promise<ReadingMode | null> {
    await this.ping();
    if (this.buffer.state === "loading") {
      await this.until(() => this.buffer.state !== "loading", this.bounds.pageMs);
      await this.ping();
    }
    return this.mode;
  }

  /** Ask for the focus again, and wait for the document that puts NVDA in, if it does (A11-973). */
  takeFocusAgain(): Promise<FocusAnswer> {
    return this.serially(async () => {
      this.takeArrived();
      const before = this.focusNews.gainFocuses;
      const answer = await this.askFocus();
      const { source } = answer;
      // With no object the add-on queued no focus, so there is no document to wait for. In a document that is not busy,
      // NVDA's `gainFocus` settles whether it has a buffer; elsewhere only a mode says so.
      if (source && answer.inDocument === true && !isBusy(source)) await this.tookFocus(before, this.bounds.refocusMs);
      else if (source) await this.until(() => this.mode !== null, this.bounds.refocusMs);
      return {
        inDocument: answer.inDocument === true, mode: await this.loadedMode(),
        source: source ? { role: source.role ?? null, states: source.states ?? [], name: source.name ?? null } : null,
      };
    });
  }

  pressSpeech(): PressSpeech {
    const read = <T>(value: () => T) => this.serially(async () => {
      this.takeArrived();
      return value();
    });
    return {
      mark: () => read(() => this.steps.length),
      since: (mark) => read(() => this.saidSince(mark)),
      revision: () => read(() => ({ speech: this.speechHeard, bufferChanges: this.bufferChanges })),
      marker: () => this.serially(async () => {
        this.takeArrived();
        return this.pong();
      }),
      listen: (ms) => this.serially(async () => {
        this.takeArrived();
        await this.until(() => false, ms);
      }),
      unsettled: () => this.serially(() => this.unsettled()),
    };
  }

  /** Why silence cannot be recorded yet (A11-1133): NVDA has not caught up. `null` once it has. */
  private async unsettled(): Promise<string | null> {
    this.takeArrived();
    if (!(await this.pong())) return `NVDA did not answer a marker in ${this.bounds.pingMs} ms`;
    if (!this.queueEmpty && !(await this.until(() => this.queueEmpty, this.bounds.pingMs))) return "NVDA's queue was not empty";
    return this.buffer.state === "loading" ? "a document was still loading" : null;
  }

  /**
   * The step at `mark` and what arrived late after it. Speech from before the key is late to an earlier step, and late
   * speech another key caused is that key's.
   */
  private saidSince(mark: number): { phrases: string[]; keySentAtMs: number | null } {
    const step = this.steps[mark];
    if (!step) return { phrases: [], keySentAtMs: null };
    const itsOwn = ({ afterStep, cause }: OwnNvdaRecord["late"][number]) =>
      afterStep >= mark && (cause?.kind !== "key" || cause.commandId === this.stepIds[mark]);
    const phrases = [...step.utterances, ...this.late.filter(itsOwn)];
    return { phrases: phrases.map(({ phrase }) => phrase), keySentAtMs: step.sentAtEpochMs };
  }

  /** Where NVDA's documents stand, to be read before the key that may replace the page. */
  documentMark(): Promise<RouteDocumentMark> {
    return this.serially(async () => {
      this.takeArrived();
      return { document: this.buffer.document, loads: this.loads };
    });
  }

  /**
   * A document newer than `before`'s, ready, its load complete and NVDA's queue empty. What arrived since `before` counts,
   * whoever read it. A load not completed `routeCompleteMs` after the ready buffer is not waited for longer.
   */
  newDocument(before: RouteDocumentMark): Promise<RouteDocumentEnd> {
    return this.serially(async () => {
      const deadline = Date.now() + this.bounds.routeCeilingMs;
      let readyAt: number | null = null;
      for (;;) {
        this.takeArrived();
        const ready = this.buffer.state === "ready" && this.buffer.document !== before.document;
        readyAt = ready ? readyAt ?? Date.now() : null;
        const completed = ready && this.loads > before.loads;
        const giveUpAt = readyAt === null ? deadline : readyAt + this.bounds.routeCompleteMs;
        if (ready && this.queueEmpty && (completed || Date.now() >= giveUpAt)) return completed ? "complete" : "ready";
        if (Date.now() >= deadline) return "ceiling";
        const wakeAt = !completed && Date.now() < giveUpAt ? Math.min(deadline, giveUpAt) : deadline;
        await this.until(() => true, wakeAt - Date.now());
      }
    });
  }

  quietBuffer(bounds?: BufferQuietBounds): Promise<BufferQuietWait> {
    return this.serially(async () => {
      this.takeArrived(); // an update from before the wait is not one during it
      const ofThisBuffer = (event: StreamEvent) => event.type === "buffer" || (event.type === "bufferChange" && event.document === this.buffer.document);
      return waitForQuietBuffer({ buffer: () => this.buffer, next: (ms) => this.until(ofThisBuffer, ms) },
        bounds ?? { quietMs: this.bounds.bufferQuietMs, ceilingMs: this.bounds.bufferCeilingMs });
    });
  }

  private async quiet(): Promise<void> {
    const deadline = Date.now() + this.bounds.modeSettleMs;
    while (Date.now() < deadline && await this.until(isNews, this.bounds.modeQuietMs));
  }

  private kindOf(key: string): Kind {
    const name = key.toLowerCase();
    if (name === "nvda+f5") return "page";
    if (name === "tab" || name === "shift+tab") return "tab";
    if (name === "enter" || name === "space" || name === "nvda+f7") return "activation"; // NVDA+F7 opens a dialog
    if (name === "escape" && this.mode === "browse" && !this.outsideDocument) return "escape";
    if (name.startsWith("nvda+")) return "script";
    return this.mode === "focus" || this.outsideDocument ? "field" : "script";
  }

  private connected(): Running {
    if (this.failure) throw this.failure;
    if (!this.running) throw new Error("our NVDA is not running");
    return this.running;
  }

  private fail(code: string, message: string): never {
    this.failure ??= captureFault(code, message);
    throw this.failure;
  }

  private takeArrived(): void {
    const { client } = this.connected();
    for (let event = client.take(); event; event = client.take()) this.observe(event);
    if (client.lost) this.fail(FAULT.OWN_NVDA_SOCKET_CLOSED, client.lost.message);
  }

  /** Reads events until one matches, `null` when `ms` passes first. */
  private async until(match: (event: StreamEvent) => boolean, ms: number): Promise<StreamEvent | null> {
    const { client } = this.connected();
    const deadline = Date.now() + ms;
    for (;;) {
      let event: StreamEvent | null;
      try {
        event = await client.next(deadline - Date.now());
      } catch (error) {
        this.fail(FAULT.OWN_NVDA_SOCKET_CLOSED, errorText(error));
      }
      if (!event) return null;
      this.observe(event);
      if (match(event)) return event;
    }
  }

  /** What every event says about the session and the step under way, whoever is waiting for it. */
  private observe(event: StreamEvent): void {
    const step = this.current;
    if (CARRIES_MODE.includes(event.type)) this.modeIs(event);
    this.noteAny(event);
    let said: OrderPlace["said"];
    switch (event.type) {
      case "gesture":
        this.pressed(event);
        break;
      case "speech":
        said = this.heard(event);
        break;
      case "sound":
        this.played(event.file ?? "");
        break;
      case "buffer":
        this.bufferIs(event);
        break;
      case "cancel":
        this.cancelsHeard += 1;
        if (step) step.cancels += 1;
        break;
      case "event":
        this.noteEvent(event);
        break;
      case "settled":
        this.queueEmpty = true;
        break;
      case "dropped":
        this.order?.lose(event);
        this.fail(FAULT.OWN_NVDA_EVENTS_LOST, `the add-on lost ${event.count} events, so this step's record is not whole`);
        break;
      case "error":
        this.errored(event);
        break;
    }
    this.order?.note(event, this.placeNow(said));
  }

  /** Which step an event belongs to, by the rule for late speech: after a step's `gesture` is that step. `said` is speech's own. */
  private placeNow(said: OrderPlace["said"]): OrderPlace {
    const under = this.current && this.current.gestureAt >= 0 ? this.current : null;
    const step = under ? this.steps.length : this.steps.length - 1;
    const key = under ? under.key : this.steps[step]?.key;
    return { step, typed: key === "typed", ...(said && { said }) };
  }

  /** What an event of any type can say. */
  private noteAny(event: StreamEvent): void {
    if (event.api) this.documentApis.add(event.api);
    if (isNews(event)) this.queueEmpty = false;
    if (event.type === "bufferChange") {
      this.bufferChanges += 1;
      if (event.document === this.buffer.document) this.bufferChangedAt = Date.now();
    }
  }

  /** A step's own gesture is what its speech is timed from; a preparation's Control is no step's. Either closes the last key. */
  private pressed({ commandId, t }: StreamEvent): void {
    this.unanswered.close();
    if (this.current && commandId === this.current.id) this.current.gestureAt = this.lastGestureAt = t;
  }

  /** An NVDA event: the step's, and a load counted whether or not a step is under way. */
  private noteEvent({ name = "", t }: StreamEvent): void {
    const step = this.current;
    if (step && !step.events.has(name)) step.events.set(name, Math.round(t - this.lastGestureAt));
    if (name === "documentLoadComplete") this.loads += 1;
    if (name === "gainFocus") this.focusNews.gainFocuses += 1;
  }

  /** A mode the add-on could not read is kept for the record; an error for the key just sent is the key not pressed. */
  private errored({ where, commandId, message }: StreamEvent): void {
    const sent = this.pressing;
    if (where === "mode") this.modeErrors.push(message ?? "");
    else if (sent && commandId === sent.id) this.fail(FAULT.OWN_NVDA_NO_GESTURE, `NVDA did not press ${sent.key}: ${message}`);
  }

  private modeIs(event: StreamEvent): void {
    if (event.mode === undefined) this.fail(FAULT.OWN_NVDA_BUILD_OUTDATED, `our NVDA's ${event.type} says no mode: install the build this worker was made for`);
    this.mode = event.mode;
    this.modeInDoubt = false;
  }

  /** NVDA speaks nothing for a change of mode, and its sound does not say which mode it is in now: it is asked. */
  private played(file: string): void {
    if (!this.current && /(focus|browse)Mode\.wav$/i.test(file)) this.modeInDoubt = true;
    this.current?.sounds.push(file);
  }

  private bufferIs(event: StreamEvent): void {
    if (event.state !== "none") this.focusNews.buffers += 1;
    this.outsideDocument = event.state === "none" && event.document === null;
    this.buffer = { state: event.state ?? "none", document: event.document ?? this.buffer.document };
  }

  private heard(event: StreamEvent): OrderPlace["said"] {
    this.speechHeard += 1;
    const step = this.current;
    // What NVDA was asked to say (`raw`) is not what guidepup logs, so there is nothing to fall back to.
    if (!event.strings) this.fail(FAULT.OWN_NVDA_BUILD_OUTDATED, "our NVDA's speech has no queued strings: install the build this worker was made for");
    const utterance = { phrase: spokenPhrase(event.strings), cause: event.trigger, from: event.source, inScript: event.inScript, ms: Math.round(event.t - this.lastGestureAt) };
    // Speech that another key caused is late, whenever it arrives. A waiting step owns what browser events say
    // during it; a script's step owns only its own.
    const own = utterance.cause?.kind === "key" ? utterance.cause.commandId === step?.id : step?.kind !== "script";
    const pressedNow = !!step && step.gestureAt >= 0;
    if (!(pressedNow && own)) return this.heardLate(utterance, pressedNow);
    step.utterances.push(utterance);
    return { utterance: step.utterances.length - 1 };
  }

  /** Speech after a step's `gesture` is after that step, whether or not the step has ended. */
  private heardLate(utterance: Utterance, pressedNow: boolean): OrderPlace["said"] {
    const afterStep = pressedNow ? this.steps.length : this.steps.length - 1;
    const sentAt = pressedNow ? this.current?.sentAtEpochMs : this.steps[afterStep]?.sentAtEpochMs;
    this.late.push({ ...utterance, afterStep, ...(sentAt === undefined ? {} : { readMs: Date.now() - sentAt }) });
    this.unanswered.heard(utterance);
    return { late: this.late.length - 1 };
  }

  private async step(key: string, kindNow: () => Kind,
    { recordAs = key, preparation, asked, stretch }: { recordAs?: string; preparation?: Preparation; asked?: Asked; stretch?: Stretch } = {}): Promise<void> {
    this.takeArrived(); // what is already here belongs to earlier steps, and says which mode this key meets
    await this.answerLate(); // judged now, against the page it was said on: this key may replace it (A11-1133)
    // `act()` and `type()` have asked already.
    const { caughtUp, question, heldMs } = asked ?? await this.awaitCaughtUp(["activation", "field"].includes(kindNow()));
    if (this.modeInDoubt) await this.ping();
    const place = await this.askFocusPlace(key); // the last question before the key is this one
    const { client } = this.connected();
    const kind = kindNow();
    const step: Step = { key: recordAs, id: ++this.nextId, kind, gestureAt: -1, sentAtEpochMs: 0, scriptDoneAt: 0, utterances: [], cancels: 0, sounds: [], events: new Map(), ...(heldMs === undefined ? {} : { heldMs }),
      ...(preparation ? { preparation } : {}), ...(caughtUp ? { caughtUp } : {}), ...(question ? { question } : {}), ...(place ? { focusPlace: place } : {}) };
    this.current = step;
    this.pressing = step;
    let record: OwnNvdaRecord["steps"][number];
    try {
      step.sentAtEpochMs = Date.now();
      this.noteTab(key, step.sentAtEpochMs);
      this.bufferChangesAtKey = this.bufferChanges;
      this.send(() => client.sendKey(key, step.id));
      await this.marker(step);
      step.scriptDoneAt = Date.now();
      await this.settle(step);
    } finally {
      this.current = null;
      this.pressing = null;
      record = recorded(step, this.mode);
      record.closedMs = Date.now() - step.sentAtEpochMs;
      this.steps.push(record);
      this.stepIds.push(step.id);
    }
    const answers = answerKindOf(key, { typed: recordAs === "typed", inField: kind === "field" });
    await this.logAnswer(step, record, { key, kind: answers, stretch: this.stretchOf(key, stretch ?? { afterMs: this.changedPageAt, beforeMs: step.sentAtEpochMs }) });
    if (answers !== "script") this.changedPageAt = Date.now();
    // After the key's own record is made: what is asked later is no part of the step.
    if (record.focusPlace) await this.focusPlace?.afterKey(this.focusPlaceIo(), record.focusPlace, { tabAt: this.tabSentAt, sentAt: step.sentAtEpochMs });
  }

  /** The step's log entry: its answer, or "" that speech before the next key can still take the place of. */
  private async logAnswer(step: Step, record: OwnNvdaRecord["steps"][number], judged: { key: string; kind: AnswerKind; stretch: Stretch }): Promise<void> {
    const phrase = await this.logged(step, judged);
    this.log.push(phrase);
    if (!phrase) this.awaitAnswer(step.id, record, judged);
    await this.answerLate();
  }

  private awaitAnswer(commandId: number, record: OwnNvdaRecord["steps"][number], judged: { key: string; kind: AnswerKind; stretch: Stretch }): void {
    const afterStep = this.steps.length - 1;
    const took = ({ phrase, ms }: SpokenUtterance) => { record.lateAnswer = { phrase, ms }; };
    this.unanswered.wait({ ...judged, commandId, index: this.log.length - 1, took },
      this.late.filter((utterance) => utterance.afterStep === afterStep));
  }

  /** NVDA+Tab alone says "off screen", so no other key is asked about. */
  private async askFocusPlace(key: string): Promise<FocusPlaceStep | undefined> {
    return key.toLowerCase() === "nvda+tab" ? this.focusPlace?.beforeKey(this.focusPlaceIo(), this.tabSentAt) : undefined;
  }

  private noteTab(key: string, sentAt: number): void {
    if (/^(shift\+)?tab$/i.test(key)) this.tabSentAt = sentAt;
  }

  private focusPlaceIo(): FocusPlaceIo {
    return {
      page: async () => (await this.page?.focused()) ?? null,
      near: () => this.near(),
      listen: async (ms) => { await this.until(() => false, ms); },
      now: Date.now,
    };
  }

  /** The one place a key waits for the page near it, and NVDA's buffer, to have caught up (`page-caught-up.ts`). */
  private async awaitCaughtUp(short: boolean): Promise<Asked> {
    if (!this.catchUp || !this.page) return NOT_ASKED;
    const startedAt = Date.now();
    const caughtUp = await this.catchUp.beforeKey({
      page: this.page,
      near: () => this.near(),
      marker: () => this.ping(),
      listen: async (ms) => { await this.until(() => false, ms); },
      bufferChangedAt: () => this.bufferChangedAt,
      changedSinceKey: () => this.bufferChanges > this.bufferChangesAtKey,
      bufferLoading: () => this.buffer.state === "loading",
      now: Date.now,
    }, { short });
    return { caughtUp, question: this.catchUp.lastQuestion(), heldMs: Date.now() - startedAt };
  }

  /** Where the next key reads. `null` when the add-on could not be asked, with NVDA's main thread still answering. */
  private async near(): Promise<NearAnswer | null> {
    const { client } = this.connected();
    const id = ++this.nextId;
    this.send(() => client.sendNear(id));
    const answer = await this.until((event) => (event.type === "near" && event.id === id) || (event.type === "error" && event.commandId === id), this.bounds.pingMs);
    if (!answer) await this.ping(); // a frozen NVDA is a fault, not an unanswered question
    if (answer?.type !== "near") return null;
    return { rect: answer.rect ?? null, text: answer.text ?? null, focus: answer.focus ?? null, ...(answer.wholeDocument ? { wholeDocument: true } : {}) };
  }

  private send(write: () => void): void {
    try {
      write();
    } catch (error) {
      this.fail(FAULT.OWN_NVDA_SOCKET_CLOSED, errorText(error));
    }
  }

  /** The key's `gesture` and then its `scriptDone`, each in time or a fault. */
  private async marker({ key, id }: { key: string; id: number }): Promise<void> {
    const gesture = await this.until((event) => event.type === "gesture" && event.commandId === id, this.bounds.gestureMs);
    if (!gesture) await this.missed(FAULT.OWN_NVDA_NO_GESTURE, `no gesture for ${key} in ${this.bounds.gestureMs} ms`);
    const done = await this.until((event) => event.type === "scriptDone" && event.commandId === id, this.bounds.scriptMs);
    if (!done) await this.missed(FAULT.OWN_NVDA_NO_SCRIPT_DONE, `no scriptDone for ${key} in ${this.bounds.scriptMs} ms`);
  }

  /**
   * When only the page could have changed itself before this key. An Escape right after an Escape is one ask with it,
   * as one `type()` call is: the dialog probe's two leave no time between them. No other key: a page may load between.
   */
  private stretchOf(key: string, own: Stretch): Stretch {
    const escape = key.toLowerCase() === "escape";
    const stretch = (escape && this.escapeStretch) || own;
    this.escapeStretch = escape ? stretch : null;
    return stretch;
  }

  /** The step's phrase in the log: what answers its key, however long after the key it came (A11-1133). */
  private async logged({ utterances }: Step, { key, kind, stretch }: { key: string; kind: AnswerKind; stretch: Stretch }): Promise<string> {
    const first = await answerOf({ utterances, key, kind, stretch, read: () => this.readLiveText() });
    return first?.phrase ?? "";
  }

  /**
   * What a step waits for after its marker. A step that waited ends with a ping while it is still under way (A11-1133):
   * what NVDA said before the `pong` is its own. It also asks for the mode, which the browser's events may have changed.
   */
  private async settle(step: Step): Promise<void> {
    await this.waitOut(step);
    if (step.kind !== "script") await this.ping();
  }

  private async waitOut(step: Step): Promise<void> {
    if (step.kind === "script") {
      step.endedBy = "scriptDone";
      return;
    }
    if (step.kind === "page") {
      await this.untilPageLoaded(step, this.bounds.pageMs);
      return;
    }
    const windowMs = this.bounds[`${step.kind}Ms`];
    step.windowMs = windowMs;
    const deadline = Date.now() + windowMs;
    const names = ENDING_EVENTS[step.kind];
    const seen = () => names.some((name) => step.events.has(name));
    const arrived = seen() || !!(await this.until(seen, windowMs));
    const settled = arrived && !!(await this.until((event) => event.type === "settled", deadline - Date.now()));
    step.endedBy = settled ? "event" : "window";
    if (!settled) await this.ping();
    if (step.kind === "activation") step.endingEvent = endingEventOf(step);
    if (this.buffer.state === "loading") await this.untilPageLoaded(step, this.loadBudget(step));
    // After the load, which has its own budget: what is left of this wait by then is all a silent step still gets.
    // Not for an Escape the page answered with a silent focus either: its window is all it may cost.
    if (settled && step.kind !== "field" && step.kind !== "escape") await this.untilFirstSpeech(step);
  }

  /**
   * What an activation's page load is waited for. A preparation's time comes out of it: after one, the load gets no more
   * than leaves the whole of `act()` at `activationMs + loadingAfterKeyMs`, under the 5 s the worker gives an Enter
   * (a held page's is longer, A11-1038, and this does not use the difference). A preparation that used all of that leaves the load no wait at all.
   */
  private loadBudget({ preparation, sentAtEpochMs, heldMs = 0 }: Step): number {
    const { activationMs, loadingAfterKeyMs } = this.bounds;
    if (!preparation) return Math.max(0, loadingAfterKeyMs - heldMs);
    const spent = Date.now() - sentAtEpochMs + preparation.ms + heldMs;
    return Math.max(0, Math.min(loadingAfterKeyMs, activationMs + loadingAfterKeyMs - spent));
  }

  private async untilFirstSpeech(step: Step): Promise<void> {
    const left = step.scriptDoneAt + this.bounds.firstSpeechMs - Date.now();
    if (step.utterances.length === 0 && left > 0) await this.until(() => step.utterances.length > 0, left);
  }

  /**
   * The buffer is read again when NVDA's queue next empties, which reports `loading` before `settled`. A buffer that
   * is still loading then is waited for, and the queue after it.
   */
  private async untilPageLoaded(step: Step, budgetMs: number): Promise<void> {
    const deadline = Date.now() + budgetMs;
    const left = () => deadline - Date.now();
    const settled = () => this.until((event) => event.type === "settled", left());
    step.windowMs = budgetMs;
    let done = !!(await settled());
    if (done && this.buffer.state === "loading") {
      done = !!(await this.until(() => this.buffer.state === "ready", left())) && !!(await settled());
    }
    step.endedBy = done ? "buffer" : "page-budget";
    if (!done) await this.ping();
  }

  private async pong(): Promise<boolean> {
    const { client } = this.connected();
    const id = ++this.nextId;
    this.send(() => client.sendPing(id));
    return !!(await this.until((event) => event.type === "pong" && event.id === id, this.bounds.pingMs));
  }

  private async ping(): Promise<void> {
    if (!(await this.pong())) this.fail(FAULT.OWN_NVDA_FROZEN, `NVDA's main thread did not answer in ${this.bounds.pingMs} ms`);
  }

  private async missed(code: string, message: string): Promise<never> {
    await this.ping(); // a frozen NVDA is named as that, not as the thing it failed to do
    return this.fail(code, message);
  }
}

export function ownNvdaSession(options: OwnNvdaOptions, deps: OwnSessionDeps = {}): OwnSession {
  const session = new Session(options, deps);
  const perform = (command: Command) => session.press((command as OwnCommand).key);
  return {
    keyboardCommands: OWN_KEYBOARD_COMMANDS,
    quietBuffer: (bounds) => session.quietBuffer(bounds),
    pressSpeech: session.pressSpeech(),
    documentFocus: { mode: () => session.documentMode(), takeAgain: () => session.takeFocusAgain() },
    routeDocument: { mark: () => session.documentMark(), waitForNew: (before) => session.newDocument(before) },
    readingMode: {
      current: (expected) => session.settledMode(expected),
      leaveFocusMode: async () => {
        await session.press(OWN_KEYBOARD_COMMANDS.toggleBetweenBrowseAndFocusMode!.key); // never reaches the page, as Escape can
        await session.press("Control+Home");
      },
    },
    // guidepup's per-call options say how it captures; a step here ends on what NVDA says it has done.
    start: (options) => session.start(options as StartAsk | undefined),
    stop: () => session.stop(),
    press: (key) => session.press(key),
    perform,
    type: (text) => session.type(text),
    act: () => session.act(),
    next: () => session.press("ArrowDown"),
    itemText: () => session.lastSpokenPhrase(),
    lastSpokenPhrase: () => session.lastSpokenPhrase(),
    spokenPhraseLog: () => session.spokenPhraseLog(),
    clearSpokenPhraseLog: () => session.clearSpokenPhraseLog(),
    clearItemTextLog: () => session.clearSpokenPhraseLog(), // guidepup keeps one log under both names
    getSettings: () => null,
    beginCapture: (capture) => session.beginCapture(capture),
    record: () => session.record(),
    closeRecord: () => session.closeRecord(),
    endCapture: () => session.endCapture(),
    fault: () => session.fault(),
  };
}
