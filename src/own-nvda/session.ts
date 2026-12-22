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
 * - A page load waits for the buffer, within the page budget.
 *
 * WHAT IS LOGGED is what guidepup logs: one phrase per key, the first utterance of its step, and "" for a silent one.
 * Every utterance, with its cause and time, goes to the capture's diagnostics; one that arrives after its step ended
 * is listed there as late and is in no step's phrase.
 *
 * A FAULT (the socket gone, a key that was never pressed, no `scriptDone`, a frozen main thread, events lost) ends the
 * session: every later call fails with it, and the capture fails on it (`fault()`), however its own calls caught it.
 */
import { setImmediate as yieldToIo } from "node:timers/promises";
import { captureFault, FAULT } from "../capture-faults.ts";
import { BUFFER_READY_BUDGET_MS } from "../capture-pure.ts";
import { errorText } from "../error-text.ts";
import type { Command, ScreenReaderSession } from "../screen-reader-session.ts";
import { AddonClient, type StreamEvent } from "./client.ts";
import { characterKey, nvdaKey, OWN_KEYBOARD_COMMANDS, type OwnCommand } from "./keys.ts";
import { startOwnNvda, type OwnNvda, type OwnNvdaOptions } from "./lifecycle.ts";
import { spokenPhrase } from "./speech-text.ts";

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
  /** Typing and plain keys in focus mode: guidepup's own wait for a first phrase, which lost none. */
  fieldMs: 500,
  /** The worker's own budget for a document to become readable. */
  pageMs: BUFFER_READY_BUDGET_MS,
  /** A buffer a key set loading: with `activationMs`, under the 5 s the worker gives an Enter. */
  loadingAfterKeyMs: 3_000,
  pingMs: 2_000,
};

export type StepBounds = typeof STEP_BOUNDS;

type Kind = "script" | "tab" | "activation" | "field" | "page";

/** The browser events that end a step of each waiting kind. */
const ENDING_EVENTS: Record<"tab" | "activation" | "field", readonly string[]> = {
  tab: ["gainFocus"],
  activation: ["gainFocus", "valueChange", "stateChange", "documentLoadComplete", "liveRegionChange", "alert", "nameChange"],
  field: ["typedCharacter", "valueChange", "gainFocus", "stateChange", "nameChange"],
};

interface Utterance {
  phrase: string;
  /** Milliseconds after the gesture of its step (for late speech, of the step it came after), on the add-on's clock. */
  ms: number;
  cause: StreamEvent["trigger"];
  from?: StreamEvent["source"];
}

interface Step {
  key: string;
  id: number;
  kind: Kind;
  gestureAt: number;
  utterances: Utterance[];
  cancels: number;
  sounds: string[];
  /** The browser events NVDA ran since the key. */
  events: Set<string>;
  endedBy?: "scriptDone" | "event" | "window" | "buffer" | "page-budget";
  /** The window that bounded the wait after `scriptDone`, for the kinds that have one. */
  windowMs?: number;
}

/** What the capture's diagnostics carry of this backend. */
export interface OwnNvdaRecord {
  steps: Omit<Step, "events" | "gestureAt" | "id">[];
  /** Speech that arrived after its step had ended, with its cause. */
  late: (Utterance & { afterStep: number })[];
}

export interface OwnSession extends ScreenReaderSession {
  /** Forget the previous capture's record. Its phrase log is cleared by the worker's own reset. */
  beginCapture(): void;
  record(): OwnNvdaRecord;
  /** The fault that ended this session, as the error to fail the capture with; `null` when there is none. */
  fault(): Error | null;
}

export interface OwnSessionDeps {
  start?: (options: OwnNvdaOptions) => Promise<OwnNvda>;
  bounds?: Partial<StepBounds>;
}

interface Running {
  nvda: OwnNvda;
  client: AddonClient;
}

/** A step as the record keeps it, without what only the wait needed. */
function recorded({ key, kind, utterances, cancels, sounds, endedBy, windowMs }: Step): OwnNvdaRecord["steps"][number] {
  return { key, kind, utterances, cancels, sounds, ...(endedBy ? { endedBy } : {}), ...(windowMs ? { windowMs } : {}) };
}

class Session {
  private running: Running | null = null;
  private log: string[] = [];
  private steps: OwnNvdaRecord["steps"] = [];
  private late: OwnNvdaRecord["late"] = [];
  private current: Step | null = null;
  private failure: (Error & { code: string }) | null = null;
  private nextId = 0;
  private lastGestureAt = 0;
  private focusMode = false;
  /** NVDA last reported no document under the focus: a dialog, where keys are the application's. */
  private outsideDocument = false;
  private buffer: { state: string; document: number | null } = { state: "none", document: null };
  private queue: Promise<unknown> = Promise.resolve();
  private readonly options: OwnNvdaOptions;
  private readonly startNvda: (options: OwnNvdaOptions) => Promise<OwnNvda>;
  private readonly bounds: StepBounds;

  constructor(options: OwnNvdaOptions, { start = startOwnNvda, bounds = {} }: OwnSessionDeps = {}) {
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

  start(): Promise<void> {
    return this.serially(async () => {
      await this.shutDown(); // a session forgotten without being stopped is cold-started, never adopted
      const nvda = await this.startNvda(this.options);
      this.running = { nvda, client: new AddonClient(nvda.channel) };
      this.failure = null;
      this.focusMode = false;
      this.outsideDocument = false;
      this.buffer = { state: "none", document: null };
      this.log = [];
    });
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

  beginCapture(): void {
    this.steps = [];
    this.late = [];
  }

  record(): OwnNvdaRecord {
    return { steps: this.steps, late: this.late };
  }

  fault(): Error | null {
    const lost = this.running?.client.lost; // lost after the last key: no step met it
    if (lost) this.failure ??= captureFault(FAULT.OWN_NVDA_SOCKET_CLOSED, lost.message);
    return this.failure;
  }

  press(key: string): Promise<void> {
    return this.serially(() => this.step(nvdaKey(key), () => this.kindOf(nvdaKey(key))));
  }

  type(text: string): Promise<void> {
    return this.serially(async () => {
      // The record names no character: what was typed is the author's, and a field may hold a secret.
      for (const character of text) await this.step(characterKey(character), () => this.kindOf(characterKey(character)), "typed");
    });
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
      return [...this.log];
    });
  }

  clearSpokenPhraseLog(): Promise<void> {
    return this.serially(async () => {
      this.connected();
      this.takeArrived();
      this.log = [];
    });
  }

  private kindOf(key: string): Kind {
    const name = key.toLowerCase();
    if (name === "nvda+f5") return "page";
    if (name === "tab" || name === "shift+tab") return "tab";
    if (name === "enter" || name === "space" || name === "nvda+f7") return "activation"; // NVDA+F7 opens a dialog
    if (name.startsWith("nvda+")) return "script";
    return this.focusMode || this.outsideDocument ? "field" : "script";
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
    switch (event.type) {
      case "speech":
        this.heard(event);
        break;
      case "sound":
        this.played(event.file ?? "");
        break;
      case "buffer":
        this.bufferIs(event);
        break;
      case "cancel":
        if (step) step.cancels += 1;
        break;
      case "event":
        step?.events.add(event.name ?? "");
        break;
      case "dropped":
        this.fail(FAULT.OWN_NVDA_EVENTS_LOST, `the add-on lost ${event.count} events, so this step's record is not whole`);
        break;
      case "error":
        if (step && event.commandId === step.id) this.fail(FAULT.OWN_NVDA_NO_GESTURE, `NVDA did not press ${step.key}: ${event.message}`);
        break;
    }
  }

  /** The mode sounds are how NVDA says which mode it is in: it speaks nothing for them. */
  private played(file: string): void {
    if (/focusMode\.wav$/i.test(file)) this.focusMode = true;
    if (/browseMode\.wav$/i.test(file)) this.focusMode = false;
    this.current?.sounds.push(file);
  }

  private bufferIs(event: StreamEvent): void {
    // A new document opens in browse mode, and NVDA plays no sound to say so.
    if (event.document !== null && event.document !== this.buffer.document) this.focusMode = false;
    this.outsideDocument = event.state === "none" && event.document === null;
    this.buffer = { state: event.state ?? "none", document: event.document ?? this.buffer.document };
  }

  private heard(event: StreamEvent): void {
    const step = this.current;
    // What NVDA was asked to say (`raw`) is not what guidepup logs, so there is nothing to fall back to.
    if (!event.strings) this.fail(FAULT.OWN_NVDA_BUILD_OUTDATED, "our NVDA's speech has no queued strings: install the build this worker was made for");
    const utterance = { phrase: spokenPhrase(event.strings), cause: event.trigger, from: event.source, ms: Math.round(event.t - this.lastGestureAt) };
    // Speech that another key caused is late, whenever it arrives. A waiting step owns what browser events say
    // during it; a script's step owns only its own.
    const trigger = event.trigger;
    const own = trigger?.kind === "key" ? trigger.commandId === step?.id : step?.kind !== "script";
    if (step && step.gestureAt >= 0 && own) step.utterances.push(utterance);
    else this.late.push({ ...utterance, afterStep: this.steps.length - 1 });
  }

  private async step(key: string, kindNow: () => Kind, recordAs: string = key): Promise<void> {
    this.takeArrived(); // what is already here belongs to earlier steps, and says which mode this key meets
    const { client } = this.connected();
    const kind = kindNow();
    const step: Step = { key: recordAs, id: ++this.nextId, kind, gestureAt: -1, utterances: [], cancels: 0, sounds: [], events: new Set() };
    this.current = step;
    try {
      this.send(() => client.sendKey(key, step.id));
      await this.marker(step);
      await this.settle(step);
    } finally {
      this.current = null;
      this.steps.push(recorded(step));
    }
    this.log.push(step.utterances[0]?.phrase ?? "");
  }

  private send(write: () => void): void {
    try {
      write();
    } catch (error) {
      this.fail(FAULT.OWN_NVDA_SOCKET_CLOSED, errorText(error));
    }
  }

  /** The key's `gesture` and then its `scriptDone`, each in time or a fault. */
  private async marker(step: Step): Promise<void> {
    const gesture = await this.until((event) => {
      const mine = event.type === "gesture" && event.commandId === step.id;
      if (mine) step.gestureAt = this.lastGestureAt = event.t;
      return mine;
    }, this.bounds.gestureMs);
    if (!gesture) await this.missed(FAULT.OWN_NVDA_NO_GESTURE, `no gesture for ${step.key} in ${this.bounds.gestureMs} ms`);
    const done = await this.until((event) => event.type === "scriptDone" && event.commandId === step.id, this.bounds.scriptMs);
    if (!done) await this.missed(FAULT.OWN_NVDA_NO_SCRIPT_DONE, `no scriptDone for ${step.key} in ${this.bounds.scriptMs} ms`);
  }

  /** What a step waits for after its marker. */
  private async settle(step: Step): Promise<void> {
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
    if (this.buffer.state === "loading") await this.untilPageLoaded(step, this.bounds.loadingAfterKeyMs);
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
    // guidepup's per-call options say how it captures; a step here ends on what NVDA says it has done.
    start: () => session.start(),
    stop: () => session.stop(),
    press: (key) => session.press(key),
    perform,
    type: (text) => session.type(text),
    act: () => session.press("Enter"),
    next: () => session.press("ArrowDown"),
    itemText: () => session.lastSpokenPhrase(),
    lastSpokenPhrase: () => session.lastSpokenPhrase(),
    spokenPhraseLog: () => session.spokenPhraseLog(),
    clearSpokenPhraseLog: () => session.clearSpokenPhraseLog(),
    clearItemTextLog: () => session.clearSpokenPhraseLog(), // guidepup keeps one log under both names
    getSettings: () => null,
    beginCapture: () => session.beginCapture(),
    record: () => session.record(),
    fault: () => session.fault(),
  };
}
