/**
 * Holding a frozen page still (A11-974, A11-985), for experiments. With `frozenPage.holdTimers` the page runs on a
 * clock of its own (`page-clock.ts`) that only the worker moves: a fixed amount before the reading and a fixed amount
 * for each input. No reference capture uses it.
 *
 * This file is the worker's side: the record that becomes the `timersHeld` mark, the moves, and the wrappers that give
 * the worker's OWN page scripts the real timers.
 */

import { HELD_BINDING, HELD_LIST_CAP, PAGE_KEY, SLICE_MS, TIMER_NAMES } from "./page-clock.ts";

export { HELD_BINDING, HELD_LIST_CAP };

/** The page time before the reading: after the load and network idle, and after the scroll pass. */
export const OPENING_MS = 2_000;
export const AFTER_SCROLL_MS = 1_000;
/** The page time each input is worth, however long the reader takes to make the next. */
export const PER_INPUT_MS = 1_000;
/** The real-time ceiling of the opening's moves (the network waits between them are bounded apart), and of an input's. */
export const OPENING_CEILING_MS = 10_000;
export const INPUT_CEILING_MS = 5_000;
/** Over this many unprompted changes a document did not come to rest, and its capture is void. */
export const UNPROMPTED_VOID_OVER = 1_000;
/** A page that cannot even answer (a dialog, an endless loop) is given this much longer than its ceiling. */
const REPLY_GRACE_MS = 500;
/** The longest an input's move keeps the worker waiting, in real time: its ceiling, then the grace for no answer. */
export const LONGEST_INPUT_MOVE_MS = INPUT_CEILING_MS + REPLY_GRACE_MS;
const DOCUMENT_CAP = 100;

// ---- the worker's own page scripts ------------------------------------------------------------------------------

/** What the screen-reader session asks of an open hold (`page-clock-session.ts`). */
export type PageMoves = {
  /** Resolves once no move is under way. */
  settle: () => Promise<void>;
  /** Makes the move each input so far is owed. */
  pay: () => Promise<void>;
};

/** Set while a guard that holds timers is open. One capture runs at a time on a worker. */
let holding: PageMoves | true | null = null;
export function setHoldingTimers(on: boolean | PageMoves): void { holding = on || null; }
export const heldMoves = (): PageMoves | null => (holding === true ? null : holding);

const REAL_NAMES = [...TIMER_NAMES, "performance"];
const REAL_TIMERS = `const { ${REAL_NAMES.join(", ")} } = globalThis.${PAGE_KEY}?.real ?? globalThis;`;

/** `expression` with the timer names and `performance` meaning the real ones. Returned UNCHANGED when nothing is held. */
export function withRealTimers(expression: string): string {
  return holding ? `(() => { ${REAL_TIMERS} return (${expression}\n); })()` : expression;
}

/** The same for a function declaration (`Runtime.callFunctionOn`). */
export function functionWithRealTimers(declaration: string): string {
  return holding ? `function (...args) { ${REAL_TIMERS} return (${declaration}\n).apply(this, args); }` : declaration;
}

// ---- the record -------------------------------------------------------------------------------------------------

export type HeldWait = "still" | "ceiling" | "notWaited";
export type VoidReason = "ceiling" | "framesPiledUp" | "keptChanging";
type Change = { msAfterHold: number; kind: string; element: string; text: boolean; attribute?: string };
type Changes = { count: number; first: Change[] };
type ParkedType = "intervals" | "chains" | "frameLoops" | "timeouts";
type Parked = Record<ParkedType, number> & { delays: number[] };

export type HeldDocument = {
  origin: string; path: string; wait: HeldWait;
  /** What was still waiting on the page's clock when last asked. */
  parked: Parked;
  /** Callbacks run in inputs' moves. */
  ranAfterInput: number;
  changes: { unprompted: Changes; afterInput: Changes };
  movedMs: number;
  inputs: number;
  spunMs: number;
  /** As the page last reported it: one that does not answer cannot be asked. */
  hidden: boolean;
  /** Its waiting frame callbacks are over `FRAMES_PILED_OVER`, as it last reported. */
  framesPiled: boolean;
  /** How many times they passed it: a pile that came and went during a move still counts for that move. */
  framePiles: number;
  /** Media loads that outlasted the move's wait for them, and that it then passed. */
  mediaGivenUp: number;
  /** Every report of it, the document's first one first, each at the time the WORKER got it: the page's clock is held. */
  visibility: { count: number; first: { hidden: boolean; atEpochMs: number }[] };
};

/** Why a move reached its ceiling: the page answered with callbacks still due ('slow'), or not at all ('silent'). */
export type Ceiling = {
  /** 'null' for an opening that ran out over its slices, with no single move at its ceiling. */
  path: string | null;
  /** The input the move paid, counted from 1; 'null' for an opening. */
  input: number | null;
  why: "slow" | "silent";
  /** Real time the move took. */
  realMs: number;
  hidden: boolean;
  /** Its frame callbacks had piled up: the capture's reason is then `framesPiledUp`, not `ceiling`. */
  framesPiled?: true;
};

const emptyDocument = (origin: string, path: string, hidden: boolean, atEpochMs: number): HeldDocument => ({
  origin, path, hidden, wait: "notWaited", framesPiled: false, framePiles: 0, mediaGivenUp: 0,
  visibility: { count: 1, first: [{ hidden, atEpochMs }] },
  parked: { intervals: 0, chains: 0, frameLoops: 0, timeouts: 0, delays: [] },
  ranAfterInput: 0,
  changes: { unprompted: { count: 0, first: [] }, afterInput: { count: 0, first: [] } },
  movedMs: 0, inputs: 0, spunMs: 0,
});

type Untyped = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- CDP's JSON and a payload the page wrote

export type HeldEvents = { input: (activation: boolean) => void; activated: () => void; loaded: (contextId: number) => void };

function noteVisibility(record: HeldDocument, hidden: boolean, atEpochMs: number) {
  record.hidden = hidden;
  record.visibility.count += 1;
  if (record.visibility.first.length < HELD_LIST_CAP) record.visibility.first.push({ hidden, atEpochMs });
}

const positive = (value: unknown) => (Number.isFinite(value) && (value as number) > 0 ? (value as number) : 0);

/** How far a move under way has got, and the input's callbacks run in it: kept though the move is never answered. */
function noteMoved(record: HeldDocument, { ms, ran }: Untyped) {
  record.movedMs += positive(ms);
  record.ranAfterInput += positive(ran);
}

function noteFrames(record: HeldDocument, piled: boolean) {
  record.framesPiled = piled;
  if (piled) record.framePiles += 1;
}

/** One report into its document's record. The page can call the binding too: what is not understood is dropped. */
function note(record: HeldDocument, message: Untyped, { contextId, now, events }: { contextId: number; now: () => number; events?: HeldEvents }) {
  if (message.kind === "input") {
    record.inputs += 1;
    events?.input(message.activation === true);
  } else if (message.kind === "moved") noteMoved(record, message);
  else if (message.kind === "visibility") noteVisibility(record, message.hidden === true, now());
  else if (message.kind === "frames") noteFrames(record, message.piled === true);
  else if (message.kind === "mediaGivenUp") record.mediaGivenUp += 1;
  else if (message.kind === "watching") record.changes.unprompted = { count: 0, first: [] };
  else if (message.kind === "activated") events?.activated();
  else if (message.kind === "loaded") events?.loaded(contextId);
  else if (message.kind === "changed" && Array.isArray(message.first)) {
    const changes = record.changes[message.bucket === "afterInput" ? "afterInput" : "unprompted"];
    changes.count += Number(message.count) || 0;
    changes.first.push(...message.first.slice(0, HELD_LIST_CAP - changes.first.length));
  }
}

/**
 * The documents of the main frame and its same-process frames, from the guard session's `Runtime` events. A document
 * that goes keeps its record; only its context stops being one to ask.
 */
export function createHeldRecord(events?: HeldEvents, now: () => number = Date.now) {
  const documents: HeldDocument[] = [];
  const live = new Map<number, HeldDocument>();
  const onReport = (contextId: number, payload: string) => {
    let message: Untyped;
    try { message = JSON.parse(payload); } catch { return; }
    if (message?.kind === "document") {
      const record = emptyDocument(String(message.origin), String(message.path), message.hidden === true, now());
      live.set(contextId, record);
      if (documents.length < DOCUMENT_CAP) documents.push(record);
    } else {
      const record = live.get(contextId);
      if (record && message) note(record, message, { contextId, now, events });
    }
  };
  const handlers: Record<string, (params: Untyped) => void> = {
    "Runtime.bindingCalled": (p) => { if (p.name === HELD_BINDING) onReport(p.executionContextId, p.payload); },
    "Runtime.executionContextDestroyed": (p) => { live.delete(p.executionContextId); },
    "Runtime.executionContextsCleared": () => { live.clear(); },
  };
  return {
    /** Only the page's own session: a frame or worker in another process is not held. */
    handle: (message: Untyped) => { if (!message.sessionId) handlers[message.method]?.(message.params ?? {}); },
    live: () => [...live],
    documents: () => documents,
  };
}

type Send = (method: string, params?: object) => Promise<Untyped>;

export type PageClockSeams = {
  record: Pick<ReturnType<typeof createHeldRecord>, "live">;
  /** Awaits the expression's promise; `null` for a context that went while it was asked. */
  evaluate: (expression: string, contextId: number) => Promise<unknown>;
  /** Resolves once the page's reports so far have arrived. */
  flush: () => Promise<unknown>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};

type Advanced = { ceiling: boolean; movedMs: number; waiting: Parked; spunMs: number };

const advanceExpression = (ms: number, ceilingMs: number, forInput: boolean) =>
  `globalThis.${PAGE_KEY}?.advance(${ms}, ${ceilingMs}, ${forInput})`;
const WAITING_EXPRESSION = `globalThis.${PAGE_KEY}?.waiting()`;
const watchExpression = (again: boolean) => `globalThis.${PAGE_KEY}?.watch(${again})`;

/** 'input' is the number of the input the move pays, 'null' for an opening. */
type Move = { ms: number; ceilingMs: number; input: number | null };
type NoteCeiling = (ceiling: Ceiling) => void;

/** One document's clock moved, its record brought up to date. Answers how far it went, or that it never came to rest. */
async function moveDocument(seams: PageClockSeams, [contextId, document]: [number, HeldDocument], { ms, ceilingMs, input }: Move, noteCeiling: NoteCeiling) {
  const forInput = input !== null;
  const started = seams.now();
  // A pile at the start, or one that rose since: a move that runs part of a pile ends with less than the limit waiting.
  const [piledBefore, pilesBefore] = [document.framesPiled, document.framePiles];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const silent = new Promise<"silent">((resolve) => { timer = setTimeout(() => resolve("silent"), ceilingMs + REPLY_GRACE_MS); });
  const answer = await Promise.race([seams.evaluate(advanceExpression(ms, ceilingMs, forInput), contextId), silent]);
  clearTimeout(timer);
  const result = answer === "silent" ? null : answer as Advanced | null | undefined;
  if (result) {
    document.parked = result.waiting;
    document.spunMs = result.spunMs;
  }
  const ceiling = answer === "silent" || Boolean(result?.ceiling);
  const piled = piledBefore || document.framePiles > pilesBefore;
  if (ceiling) {
    document.wait = "ceiling";
    noteCeiling({
      path: document.path, input, why: answer === "silent" ? "silent" : "slow", realMs: seams.now() - started, hidden: document.hidden,
      ...(piled ? { framesPiled: true } : {}),
    });
  }
  return { ceiling, piled, movedMs: result?.movedMs ?? 0 };
}

/** One move at a time, in the order asked. */
function createQueue() {
  let last: Promise<unknown> = Promise.resolve();
  return {
    queued<T>(work: () => Promise<T>): Promise<T> {
      const result = last.then(work);
      last = result.catch(() => undefined);
      return result;
    },
    idle: async () => { await last; },
  };
}

type Mover = {
  queued: ReturnType<typeof createQueue>["queued"];
  moveAll: (move: Move, documents: [number, HeldDocument][]) => Promise<{ ceiling: boolean; piled: boolean; movedMs: number }>;
  totals: { beforeReadingMs: number; movedMs: number };
  ceilings: Ceiling[];
  noteCeiling: NoteCeiling;
};

/** The opening's part of the moves: before the reading, and for a document that loads after it. */
function createOpening(seams: PageClockSeams, { queued, moveAll, totals, noteCeiling }: Mover) {
  let spentMs = 0;
  let opened = false;
  let ranOut = false;
  /** What this preparation's moves met: a ceiling of their own, and piled frame callbacks. */
  let met = { ceiling: false, piled: false };
  /** How much of an opening each document has had: a reloaded one is opened by its load, then only topped up. */
  const had = new WeakMap<HeldDocument, number>();
  const short = (untilMs: number) => seams.record.live().filter(([, document]) => (had.get(document) ?? 0) < untilMs);
  const step = async (untilMs: number, documents: [number, HeldDocument][]) => {
    const ms = Math.min(SLICE_MS, ...documents.map(([, document]) => untilMs - (had.get(document) ?? 0)));
    const moved = await moveAll({ ms, ceilingMs: OPENING_CEILING_MS - spentMs, input: null }, documents);
    for (const [, document] of documents) had.set(document, (had.get(document) ?? 0) + ms);
    met = { ceiling: met.ceiling || moved.ceiling, piled: met.piled || moved.piled };
    return moved;
  };
  /** Its time is used up. Where no single move reached its ceiling, the whole of it is the reason. */
  const runOut = () => {
    ranOut = true;
    if (met.ceiling) return;
    met.ceiling = true;
    const hidden = seams.record.live().some(([, document]) => document.hidden);
    noteCeiling({ path: null, input: null, why: "slow", realMs: spentMs, hidden, ...(met.piled ? { framesPiled: true } : {}) });
  };
  return {
    /**
     * Moves every document that has had less than `untilMs` of the opening up to it, in slices with the network waited
     * for between them. `OPENING_MS` begins a preparation, which has its own real-time ceiling.
     */
    move: (untilMs: number, networkIdle: () => Promise<unknown>) => queued(async () => {
      if (untilMs === OPENING_MS) {
        spentMs = 0;
        met = { ceiling: false, piled: false };
      }
      for (let documents = short(untilMs); documents.length > 0 && spentMs < OPENING_CEILING_MS; documents = short(untilMs)) {
        const start = seams.now();
        const moved = await step(untilMs, documents);
        spentMs += seams.now() - start;
        // The capture's clock counts the first preparation; a later one brings a reloaded document to the same place.
        if (!opened) {
          totals.beforeReadingMs += moved.movedMs;
          totals.movedMs += moved.movedMs;
        }
        await networkIdle();
      }
      if (spentMs >= OPENING_CEILING_MS) runOut();
    }),
    /** A document that loads after the preparation (a link, the route probe) may have nobody else to open it. */
    loaded: (contextId: number) => queued(async () => {
      if (!opened) return;
      const documents = seams.record.live().filter(([id]) => id === contextId);
      const moved = await moveAll({ ms: OPENING_MS, ceilingMs: OPENING_CEILING_MS, input: null }, documents);
      for (const [, document] of documents) if (!moved.ceiling) had.set(document, OPENING_MS);
      await seams.evaluate(watchExpression(false), contextId);
    }),
    end: () => { opened = true; },
    ranOut: () => ranOut,
  };
}

/**
 * The moves of every held document of a capture, one at a time: the opening before the reading, one for each input,
 * and the opening of a document nobody prepares.
 */
export function createPageClock(seams: PageClockSeams) {
  const totals = { beforeReadingMs: 0, movedMs: 0, inputs: 0 };
  let owed = 0;
  let ceilingReached = false;
  let framesPiledUp = false;
  const { queued, idle } = createQueue();
  const ceilings: Ceiling[] = [];
  const noteCeiling: NoteCeiling = (ceiling) => {
    if (ceiling.framesPiled) framesPiledUp = true;
    else ceilingReached = true;
    if (ceilings.length < HELD_LIST_CAP) ceilings.push(ceiling);
  };
  const moveAll = async (move: Move, documents = seams.record.live()) => {
    const moved = await Promise.all(documents.map((entry) => moveDocument(seams, entry, move, noteCeiling)));
    const ceiling = moved.some((one) => one.ceiling);
    return { ceiling, piled: moved.some((one) => one.piled), movedMs: ceiling ? Math.max(...moved.map((one) => one.movedMs)) : move.ms };
  };
  const pay = () => queued(async () => {
    await seams.flush();
    while (owed > 0) {
      owed -= 1;
      const input = totals.inputs - owed;
      totals.movedMs += (await moveAll({ ms: PER_INPUT_MS, ceilingMs: INPUT_CEILING_MS, input })).movedMs;
    }
  });
  const opening = createOpening(seams, { queued, moveAll, totals, ceilings, noteCeiling });
  return {
    openingMove: opening.move,
    pay,
    settle: idle,
    /** The reading may begin: each document's change watch starts, or starts again. */
    async startWatching() {
      for (const [contextId, document] of seams.record.live()) {
        await seams.evaluate(watchExpression(true), contextId);
        document.wait = ceilingReached || framesPiledUp || opening.ranOut() ? "ceiling" : "still";
      }
      opening.end();
    },
    /** A click, an `input`, Enter, Space or Escape is paid at once, for the probe waits for what it opens. */
    input(activation: boolean) {
      owed += 1;
      totals.inputs += 1;
      if (activation) void pay().catch(() => undefined);
    },
    /** A second event of an action already counted asks for its move at once. */
    activated: () => { void pay().catch(() => undefined); },
    loaded(contextId: number) {
      void opening.loaded(contextId).catch(() => undefined);
    },
    /** Pays what is owed, asks each document what still waits, and says whether the capture counts. */
    async finish(documents: HeldDocument[]) {
      await pay();
      for (const [contextId, document] of seams.record.live()) {
        const answer = await seams.evaluate(WAITING_EXPRESSION, contextId) as Pick<Advanced, "waiting" | "spunMs"> | null | undefined;
        if (answer) { document.parked = answer.waiting; document.spunMs = answer.spunMs; }
      }
      const voidReasons: VoidReason[] = [];
      if (ceilingReached) voidReasons.push("ceiling");
      if (framesPiledUp) voidReasons.push("framesPiledUp");
      // Each document by itself: the worker's own loads of a page each add a record (A11-1104).
      if (documents.some((document) => document.changes.unprompted.count > UNPROMPTED_VOID_OVER)) voidReasons.push("keptChanging");
      return { clock: { perInputMs: PER_INPUT_MS, ...totals }, void: voidReasons.length > 0, voidReasons, ...(ceilings.length > 0 ? { ceilings } : {}) };
    },
  };
}

export type HeldGuardSeams = Pick<PageClockSeams, "now" | "sleep"> & {
  send: Send;
  /** The targets the browser started for this page, by type. */
  targetsByType: () => Record<string, number>;
  mark: (event: string, detail: Record<string, unknown>) => void;
};

/**
 * The frozen guard's side of the hold: `install` goes in before the prelude, `handle` takes the session's events,
 * `openingMove` and `startWatching` prepare the reading and `writeMark` ends the capture.
 */
export function createTimerHold(seams: Pick<HeldGuardSeams, "send" | "now" | "sleep">) {
  const record = createHeldRecord({
    input: (activation) => clock.input(activation),
    activated: () => clock.activated(),
    loaded: (contextId) => clock.loaded(contextId),
  }, seams.now);
  const clock = createPageClock({
    ...seams, record,
    flush: () => seams.send("Runtime.evaluate", { expression: "0" }).catch(() => undefined),
    evaluate: async (expression, contextId) => {
      try {
        return (await seams.send("Runtime.evaluate", { expression, contextId, returnByValue: true, awaitPromise: true })).result?.value;
      } catch { return null; }
    },
  });
  return {
    handle: record.handle,
    clock,
    async install() {
      await seams.send("Runtime.enable");
      await seams.send("Runtime.addBinding", { name: HELD_BINDING });
      setHoldingTimers(clock);
    },
    async writeMark({ targetsByType, mark }: Pick<HeldGuardSeams, "targetsByType" | "mark">) {
      const verdict = await clock.finish(record.documents());
      const byType = targetsByType();
      mark("timersHeld", {
        // Places each `visibility` time among the marks' `atMs`.
        markedAtEpochMs: seams.now(),
        documents: record.documents(),
        workers: (byType.worker ?? 0) + (byType.shared_worker ?? 0) + (byType.service_worker ?? 0),
        outOfProcessFrames: byType.iframe ?? 0,
        ...verdict,
      });
      setHoldingTimers(false);
    },
  };
}
