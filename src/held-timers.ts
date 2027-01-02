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
/**
 * How long a load holds the page's clock, and how long a whole preparation or input waits for its loads (A11-1264). The
 * length of `IDLE_MAX_MS`, which `frozen-page.ts` takes for "never ends"; not imported, for that file imports this one.
 */
export const LOAD_LIMIT_MS = 10_000;
/** An XHR or fetch address asked for more often than this at one page time no longer holds the clock there. */
export const REPEATS_HELD = 10;
/** The longest an input's move keeps the worker waiting, in real time: its ceiling, its loads, the grace for no answer. */
export const LONGEST_INPUT_MOVE_MS = INPUT_CEILING_MS + LOAD_LIMIT_MS + REPLY_GRACE_MS;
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
  origin, path, hidden, wait: "notWaited", framesPiled: false, framePiles: 0,
  visibility: { count: 1, first: [{ hidden, atEpochMs }] },
  parked: { intervals: 0, chains: 0, frameLoops: 0, timeouts: 0, delays: [] },
  ranAfterInput: 0,
  changes: { unprompted: { count: 0, first: [] }, afterInput: { count: 0, first: [] } },
  movedMs: 0, inputs: 0, spunMs: 0,
});

type Untyped = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- CDP's JSON and a payload the page wrote

export type HeldEvents = {
  input: (activation: boolean) => void; activated: () => void; loaded: (contextId: number) => void;
  ask?: (contextId: number, question: ReturnType<typeof questionOf>) => void;
};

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
    "Runtime.bindingCalled": (p) => { if (p.name === HELD_BINDING && !isQuestion(p, events)) onReport(p.executionContextId, p.payload); },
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

/** Whether a binding's report, its `executionContextId` and `payload`, is a document's question before its clock goes on, handed to `events` if it is. */
function isQuestion({ executionContextId, payload }: Untyped, events?: HeldEvents) {
  const question = questionIn(String(payload));
  if (question) events?.ask?.(executionContextId, question);
  return question !== null;
}

/** The question in a binding's `payload`, or null: the page can call the binding too, with anything. */
function questionIn(payload: string) {
  const message = payload.startsWith('{"kind":"ask"') ? parsedOrNull(payload) : null;
  return Array.isArray(message?.media) ? questionOf(message) : null;
}

function parsedOrNull(text: string) {
  try { return JSON.parse(text); } catch { return null; }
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
  /** The wait for loads (`createLoadGate`); absent where nothing reports any. */
  gate?: Pick<ReturnType<typeof createLoadGate>, "begin" | "waitedMs">;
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
  const silence = silenceAfter(ceilingMs + REPLY_GRACE_MS, () => seams.gate?.waitedMs() ?? 0);
  const answer = await Promise.race([seams.evaluate(advanceExpression(ms, ceilingMs, forInput), contextId), silence.isOver]);
  silence.stop();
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

/** "silent" after `ms` with no answer. A page that waits for its loads is not silent: what is `waited` is added. */
function silenceAfter(ms: number, waited: HeldGuardSeams["now"]) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let granted = waited();
  const wait = (forMs: number, done: (silent: "silent") => void) => {
    timer = setTimeout(() => {
      const [more, added] = [waited() - granted, granted];
      granted = added + more;
      return more > 0 ? wait(more, done) : done("silent");
    }, forMs);
  };
  return { isOver: new Promise<"silent">((resolve) => wait(ms, resolve)), stop: () => clearTimeout(timer) };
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
      if (untilMs === OPENING_MS) seams.gate?.begin();
      if (untilMs === OPENING_MS) {
        spentMs = 0;
        met = { ceiling: false, piled: false };
      }
      for (let documents = short(untilMs); documents.length > 0 && spentMs < OPENING_CEILING_MS; documents = short(untilMs)) {
        const [start, waited] = [seams.now(), seams.gate?.waitedMs() ?? 0];
        const moved = await step(untilMs, documents);
        spentMs += seams.now() - start - ((seams.gate?.waitedMs() ?? 0) - waited);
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
      seams.gate?.begin();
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
      seams.gate?.begin();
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
 * `openingMove` and `startWatching` prepare the reading and `writeMark` ends the capture. A load is given up after
 * `loadLimitMs`.
 */
export function createTimerHold(seams: Pick<HeldGuardSeams, "send" | "now" | "sleep">, loadLimitMs = LOAD_LIMIT_MS) {
  const gate = createLoadGate(seams, loadLimitMs);
  const record = createHeldRecord({
    ask: gate.ask,
    input: (activation) => clock.input(activation),
    activated: () => clock.activated(),
    loaded: (contextId) => clock.loaded(contextId),
  }, seams.now);
  const clock = createPageClock({
    ...seams, record, gate,
    flush: () => seams.send("Runtime.evaluate", { expression: "0" }).catch(() => undefined),
    evaluate: async (expression, contextId) => {
      try {
        return (await seams.send("Runtime.evaluate", { expression, contextId, returnByValue: true, awaitPromise: true })).result?.value;
      } catch { return null; }
    },
  });
  return {
    handle: (message: Untyped) => { record.handle(message); gate.handle(message); },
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
        outOfProcessFrames: byType.iframe ?? 0, loads: gate.closingReport(),
        ...verdict,
      });
      setHoldingTimers(false);
    },
  };
}

const ENDLESS_TYPES = new Set(["EventSource", "WebSocket"]);
const UNTOLD_TYPES = new Set(["Ping", "Prefetch", "Preflight", "CSPViolationReport", "Manifest"]);
const REPEATABLE_TYPES = new Set(["XHR", "Fetch"]);

const askedMedia = (element: Untyped) => ({ id: Number(element?.id), url: String(element?.url) });

/** What a document asks before its clock goes on, out of its report, `message`. */
const questionOf = (message: Untyped) => ({
  seq: Number(message.seq), media: (message.media as Untyped[]).map(askedMedia), isReading: message.reading === true,
});

const pendingOf = (seq: number, askedAt: number) => ({ seq, askedAt });

const loadGateState = ({ now, send }: Pick<HeldGuardSeams, "now" | "send">, limitMs: number) => ({
  now, send, limitMs,
  book: new LoadBook(now, limitMs),
  asking: new Map<number, ReturnType<typeof pendingOf>>(),
  endsSeen: new Map<number, number>(),
  totalMs: 0,
  atBeginMs: 0,
  since: undefined as number | undefined,
  timer: undefined as ReturnType<typeof setTimeout> | undefined,
});

/**
 * The page's question before its clock goes to a later time (A11-1264). "go": nothing it can act on is open and nothing
 * has ended since it last asked. "again": a load ended, so what it causes has still to happen at the present time. While
 * loads are open and none ends, the question waits, `limitMs` at most for a load. The clock stands for `limitMs` at
 * most in a whole preparation or input, between questions too: after that the answer is "go", whatever the page loads.
 * `seams` are the worker's clock and the session the answer goes back on.
 */
export function createLoadGate(seams: Pick<HeldGuardSeams, "now" | "send">, limitMs = LOAD_LIMIT_MS) {
  const gate = loadGateState(seams, limitMs);
  return {
    handle: (message: Untyped) => onSessionEvent(gate, message),
    ask: (contextId: number, question: ReturnType<typeof questionOf>) => ask(gate, contextId, question),
    begin: () => begin(gate),
    waitedMs: () => waitedMs(gate),
    closingReport: () => closingReport(gate),
  };
}

/** A preparation or an input has the whole limit of the `gate`: what the clock stood for before it is not counted to it. */
function begin(gate: ReturnType<typeof loadGateState>) {
  stopWaiting(gate);
  Object.assign(gate, { atBeginMs: gate.totalMs, since: gate.asking.size > 0 ? gate.now() : undefined });
}

/** Every session's events, `message`, reach the `gate`: a worker and a frame in another process load for the page too. */
function onSessionEvent(gate: ReturnType<typeof loadGateState>, message: Untyped) {
  if (message.method === "Runtime.executionContextDestroyed") forget(gate, message.params?.executionContextId);
  else if (message.method === "Runtime.executionContextsCleared") forgetAll(gate);
  else gate.book.handle(message);
  if (gate.asking.size > 0) settle(gate);
}

function ask(gate: ReturnType<typeof loadGateState>, contextId: number, question: ReturnType<typeof questionOf>) {
  gate.book.reads(contextId, question);
  gate.book.media(contextId, question.media);
  gate.asking.set(contextId, pendingOf(question.seq, gate.now()));
  Object.assign(gate, { since: gate.since ?? gate.now() });
  settle(gate);
}

/** What the mark says of the `gate`'s loads; nothing waits on it afterwards. */
function closingReport(gate: ReturnType<typeof loadGateState>) {
  gate.asking.clear();
  settle(gate);
  stopWaiting(gate);
  return { waitedMs: Math.round(waitedMs(gate)), ...gate.book.report() };
}

/** Answers what the `gate` can answer, and wakes at the limit for what cannot. */
function settle(gate: ReturnType<typeof loadGateState>) {
  clearTimeout(gate.timer);
  if (gate.asking.size > 0) giveUpWhatIsDue(gate);
  for (const [contextId, pending] of gate.asking) answerIfDue(gate, contextId, pending);
  if (gate.asking.size > 0) waitForLimit(gate);
}

function giveUpWhatIsDue(gate: ReturnType<typeof loadGateState>) {
  gate.book.giveUpOverdue();
  if (leftMs(gate) <= 0) gate.book.giveUpAll();
}

function answerIfDue(gate: ReturnType<typeof loadGateState>, contextId: number, { seq, askedAt }: ReturnType<typeof pendingOf>) {
  const hasEnded = gate.book.ends() > (gate.endsSeen.get(contextId) ?? 0);
  const isSpent = leftMs(gate) <= 0;
  if (!isSpent && !hasEnded && gate.book.size() > 0) return;
  gate.asking.delete(contextId);
  gate.endsSeen.set(contextId, gate.book.ends());
  const isAgain = hasEnded && !isSpent;
  if (!isAgain) goOn(gate);
  const word = `${seq}, "${isAgain ? "again" : "go"}", ${gate.now() - askedAt}`;
  answer(gate, contextId, `globalThis.${PAGE_KEY}?.word(${word})`);
}

/** The `gate` lets the clock go to a later time: it stands no longer unless another document still asks. */
function goOn(gate: ReturnType<typeof loadGateState>) {
  gate.book.moved();
  if (gate.asking.size === 0) stopWaiting(gate);
}

/** `send`s the `expression` to the document `contextId`; one that went while it waited cannot be told. */
function answer({ send }: ReturnType<typeof loadGateState>, contextId: number, expression: string) {
  void send("Runtime.evaluate", { expression, contextId }).catch(() => undefined);
}

function waitForLimit(gate: ReturnType<typeof loadGateState>) {
  const untilLimitMs = Math.min(leftMs(gate), gate.book.nextLimitMs());
  const timer = setTimeout(() => settle(gate), Math.max(1, untilLimitMs));
  Object.assign(gate, { timer });
}

function stopWaiting(gate: ReturnType<typeof loadGateState>) {
  Object.assign(gate, { totalMs: waitedMs(gate), since: undefined });
}

/** Real time spent waiting so far on the clock `now`: `totalMs`, and the wait under way `since` it began. */
function waitedMs({ totalMs, since, now }: ReturnType<typeof loadGateState>) {
  return totalMs + (since === undefined ? 0 : now() - since);
}

function leftMs(gate: ReturnType<typeof loadGateState>) {
  return gate.limitMs - (waitedMs(gate) - gate.atBeginMs);
}

function forget(gate: ReturnType<typeof loadGateState>, contextId: number) {
  gate.asking.delete(contextId);
  gate.book.forget(contextId);
  if (gate.asking.size === 0) stopWaiting(gate);
}

function forgetAll(gate: ReturnType<typeof loadGateState>) {
  for (const contextId of gate.asking.keys()) forget(gate, contextId);
  stopWaiting(gate);
}

/** One load from the moment `since`, on the `session` and in the frame and document its `event` names. */
const loadOf = (event: Untyped, session: string, since: number) => ({
  type: String(event.type ?? "Other"), url: String(event.request?.url ?? ""), since, session,
  frameId: String(event.frameId ?? ""), loaderId: String(event.loaderId ?? ""),
  contextId: -1,
  isAnswered: false,
});

const lostLoad = ({ type, url }: ReturnType<typeof loadOf>, openMs: number) => ({ type, ...addressOf(url), openMs });

/** Never a query string, and of a `data:` or `blob:` `url` only its kind: the rest of one is the page's content. */
function addressOf(url: string) {
  if (!URL.canParse(url)) return { origin: "", path: "" };
  const { origin, pathname, protocol } = new URL(url);
  const isContent = protocol === "data:" || protocol === "blob:";
  return isContent ? { origin: protocol, path: "" } : { origin, path: pathname };
}

const withoutQuery = (url: string) => url.split(/[#?]/, 1)[0];

/**
 * What the page can act on and has not had: every request the browser reports, and the media the page asks with. A load
 * `isAnswered` is a `fetch` of the page's whose response has come: it holds only while the page reads a body.
 */
class LoadBook {
  private endCount = 0;
  private readonly open = new Map<string, ReturnType<typeof loadOf>>();
  private readonly askedAt = new Map<string, number>();
  private readonly neverAgain = new Set<string>();
  private readonly reading = new Set<number>();
  private readonly endless: Record<string, number> = {};
  private readonly givenUp = { count: 0, first: [] as ReturnType<typeof lostLoad>[] };
  private readonly handlers = new Map(Object.entries({
    "Network.requestWillBeSent": (event: Untyped, session: string) => this.sent(event, session),
    "Network.responseReceived": (event: Untyped, session: string) => this.answered(event, session),
    "Network.loadingFinished": (event: Untyped, session: string) => this.finished(event, session),
    "Network.loadingFailed": (event: Untyped, session: string) => this.finished(event, session),
    "Network.webSocketCreated": () => this.countEndless("WebSocket"),
    "Page.frameNavigated": (event: Untyped, session: string) => this.navigated(event.frame, session),
    "Page.frameStoppedLoading": (event: Untyped) => this.stopped(event.frameId),
    "Page.frameDetached": (event: Untyped) => this.detached(event),
    "Target.detachedFromTarget": (event: Untyped) => this.endWhere((load) => load.session === event.sessionId),
  }));

  private readonly now: HeldGuardSeams["now"];
  private readonly limitMs: number;

  constructor(now: HeldGuardSeams["now"], limitMs: number) {
    this.now = now;
    this.limitMs = limitMs;
  }

  handle({ method, params, sessionId }: Untyped) {
    this.handlers.get(method)?.(params ?? {}, sessionId ?? "");
  }

  /** The media one document, `contextId`, says it still waits for: one it no longer names in `asked` has ended. */
  media(contextId: number, asked: ReturnType<typeof askedMedia>[]) {
    const named = new Map(asked.map(({ id, url }) => [`media:${contextId}:${id}`, url]));
    for (const [key, load] of this.open) if (load.contextId === contextId && !named.has(key)) this.end(key);
    for (const [key, url] of named) this.openMedia(key, { ...loadOf({ type: "Media", request: { url } }, "", this.now()), contextId });
  }

  /** Whether one document, `contextId`, `isReading` a response's body as it asks: its limit counts from the read. */
  reads(contextId: number, { isReading }: ReturnType<typeof questionOf>) {
    if (!isReading) return void this.reading.delete(contextId);
    if (this.reading.size === 0) this.restartAnswered();
    this.reading.add(contextId);
  }

  forget(contextId: number) {
    this.reading.delete(contextId);
    this.endWhere((load) => load.contextId === contextId);
  }

  /** Gives up what has been open for the limit, so that none of it is waited for again. */
  giveUpOverdue() {
    for (const [key, load] of this.holding()) if (this.now() - load.since >= this.limitMs) this.giveUp(key, load);
  }

  giveUpAll() {
    for (const [key, load] of this.holding()) this.giveUp(key, load);
  }

  /** Real time until the oldest open load reaches the limit. */
  nextLimitMs() {
    return Math.min(...this.holding().map(([, load]) => load.since + this.limitMs - this.now()));
  }

  size() {
    return this.holding().length;
  }

  ends() {
    return this.endCount;
  }

  /** The clock goes on: the repeats are counted from here. */
  moved() {
    this.askedAt.clear();
  }

  report() {
    return { givenUp: this.givenUp, endless: this.endless };
  }

  private holding() {
    return [...this.open].filter(([, load]) => !load.isAnswered || this.reading.size > 0);
  }

  private sent(event: Untyped, session: string) {
    const key = `${session}:${event.requestId}`;
    const known = this.open.get(key);
    if (known) this.open.set(key, { ...known, url: String(event.request?.url) });
    else this.begin(key, loadOf(event, session, this.now()));
  }

  private begin(key: string, load: ReturnType<typeof loadOf>) {
    if (ENDLESS_TYPES.has(load.type)) this.countEndless(load.type);
    else if (this.holds(load)) this.open.set(key, load);
  }

  /** By `type` and `url`. Media is the page's to say: a browser may stop fetching a file it has enough of. */
  private holds({ type, url }: ReturnType<typeof loadOf>) {
    if (type === "Media" || UNTOLD_TYPES.has(type)) return false;
    return !REPEATABLE_TYPES.has(type) || this.isNewEnough(withoutQuery(url));
  }

  private isNewEnough(address: string) {
    if (this.neverAgain.has(address)) return false;
    const times = (this.askedAt.get(address) ?? 0) + 1;
    this.askedAt.set(address, times);
    return times <= REPEATS_HELD;
  }

  private openMedia(key: string, load: ReturnType<typeof loadOf>) {
    if (!this.open.has(key) && !this.neverAgain.has(key)) this.open.set(key, load);
  }

  /**
   * Chromium reports the end of a `fetch` body only once the page has read it, so one the page leaves alone would never
   * end. The response of `requestId` is what the page waits for. A worker's `session` has no page script to say what it reads.
   */
  private answered({ requestId }: Untyped, session: string) {
    const load = this.open.get(`${session}:${requestId}`);
    if (session !== "" || load?.type !== "Fetch") return;
    load.isAnswered = true;
    this.endCount += 1;
  }

  /** The end of `requestId`: a dedicated worker's script is sent on one `session` and finished on another (A11-1046). */
  private finished({ requestId }: Untyped, session: string) {
    const key = `${session}:${requestId}`;
    if (this.open.has(key)) return this.end(key);
    for (const other of this.open.keys()) if (other.endsWith(`:${requestId}`)) this.end(other);
  }

  /** A replaced `frame` document takes its loads (A11-943): the top one all of its `session`'s, another's its own. */
  private navigated(frame: Untyped, session: string) {
    const isOfFrame = (load: ReturnType<typeof loadOf>) => load.session === session && (!frame.parentId || load.frameId === frame.id);
    this.endWhere((load) => isOfFrame(load) && load.loaderId !== String(frame.loaderId));
  }

  /** A navigation of `frameId` answered with 204 ends with no network event of its own. */
  private stopped(frameId: string) {
    this.endWhere((load) => load.type === "Document" && load.frameId === frameId);
  }

  private detached({ frameId, reason }: Untyped) {
    if (reason === "remove") this.endWhere((load) => load.frameId === frameId);
  }

  private restartAnswered() {
    for (const load of this.open.values()) if (load.isAnswered) load.since = this.now();
  }

  private giveUp(key: string, load: ReturnType<typeof loadOf>) {
    this.refuse(key, load);
    this.givenUp.count += 1;
    if (this.givenUp.first.length < HELD_LIST_CAP) this.givenUp.first.push(lostLoad(load, this.now() - load.since));
    this.end(key);
  }

  private refuse(key: string, { type, url }: ReturnType<typeof loadOf>) {
    if (REPEATABLE_TYPES.has(type)) this.neverAgain.add(withoutQuery(url));
    if (type === "Media") this.neverAgain.add(key);
  }

  private countEndless(type: string) {
    this.endless[type] = (this.endless[type] ?? 0) + 1;
  }

  private endWhere(isMatch: (load: ReturnType<typeof loadOf>) => boolean) {
    for (const [key, load] of this.open) if (isMatch(load)) this.end(key);
  }

  private end(key: string) {
    if (this.open.delete(key)) this.endCount += 1;
  }
}
