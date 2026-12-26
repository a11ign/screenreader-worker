/**
 * Holding a frozen page still (A11-974), for experiments. `frozenPage.holdTimers` gives every timer the page starts a
 * FIXED AMOUNT OF PAGE TIME and then parks it, so two captures stop a carousel or a typed text at the same place,
 * however slow the machine. It counts what the timers asked for, never the clock. No reference capture uses it.
 *
 * Three parts: the page source that goes into the prelude, the wrappers that give the worker's OWN page scripts the
 * real timers, and the record on the worker's side that becomes the `timersHeld` mark.
 */

import { CALM_PAGE_EXPRESSION, CALM_STYLE_ID } from "./clean-capture.ts";

/** The page time a timer family has, in delays and again in frames. Long enough to finish building, short of a carousel's turn. */
export const HELD_BUDGET_MS = 2_000;
/** What a nested timeout or an interval turn costs at least, and what one animation frame costs. */
const MIN_NESTED_MS = 4;
const FRAME_MS = 16;
/** A one-shot started this soon after a trusted input answers it, and runs whatever its delay. */
export const INPUT_WINDOW_MS = 1_000;
/** A family that forks in every callback is stopped here: its page time alone would allow exponentially many. */
const FAMILY_TIMER_CAP = 10_000;
/** How many parked delays and changes a document's record lists; the counts beside them are whole. */
export const HELD_LIST_CAP = 20;
const DOCUMENT_CAP = 100;

/** The function each document reports through (`Runtime.addBinding`). */
export const HELD_BINDING = "__a11yHeldReport";
/** Where the page keeps the real timers, the count still to run and the change watch. */
const PAGE_KEY = "__a11yHeld";

const TIMER_NAMES = ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame"];

/*
 * The page source, in four parts that share one function's scope. A timer's `lineage` is the page time spent getting to it.
 */

/** The real timers, the input the page had, and what decides whether a timer fits its family's page time. */
const STATE_SOURCE = `  const real = {};
  for (const name of ${JSON.stringify(TIMER_NAMES)}) if (typeof globalThis[name] === "function") real[name] = globalThis[name].bind(globalThis);
  const send = (message) => { try { globalThis[${JSON.stringify(HELD_BINDING)}](JSON.stringify(message)); } catch (error) { void error; } };
  const scheduled = new Map(), frames = new Map();
  // The lineage of the callback now running, kept through the microtasks it leaves behind: a message arrives after them.
  let current = null, running = false, lastInput = -Infinity;
  const channel = new MessageChannel();
  channel.port1.onmessage = () => { current = null; };
  // A script's own focus is trusted too, and is not somebody using the page: it would let a carousel run.
  let focusing = 0;
  const ownFocus = (owner, name) => {
    const original = owner && owner.prototype[name];
    if (original) owner.prototype[name] = function (...args) {
      focusing++;
      try { return original.apply(this, args); } finally { focusing--; }
    };
  };
  ownFocus(globalThis.HTMLElement, "focus");
  ownFocus(globalThis.SVGElement, "focus");
  ownFocus(globalThis.HTMLDialogElement, "show");
  ownFocus(globalThis.HTMLDialogElement, "showModal");
  // A focus the page made: by a method above, or before anything was pressed, while it loads or by \`autofocus\`.
  const pageFocused = (target) => focusing > 0
    || (lastInput === -Infinity && (document.readyState !== "complete" || target.autofocus === true));
  const onInput = (event) => {
    if (!event.isTrusted || (event.type === "focusin" && pageFocused(event.target))) return;
    // A script cannot make a trusted key or click, but in a timer's own microtasks it can cause these two.
    const scriptCanCause = event.type === "focusin" || event.type === "input";
    if (scriptCanCause && current !== null) return;
    current = null;
    lastInput = performance.now();
  };
  for (const type of ["keydown", "keyup", "click", "focusin", "input"]) addEventListener(type, onInput, true);
  // The browser's own events start their own families, even when they come before the message that ends the last one's.
  for (const type of ["DOMContentLoaded", "load", "scroll"]) addEventListener(type, () => { if (!running) current = null; }, true);
  const answersInput = () => current === null && !running && performance.now() - lastInput < ${INPUT_WINDOW_MS};
  // Timer delays and animation frames are counted apart: a wait and then a fade must not end on a frame more or less.
  const lineageAt = (spent, frameTime, parent) => ({ spent, frameTime, family: parent ? parent.family : { started: 0 } });
  const after = (parent, ms) => lineageAt((parent ? parent.spent : 0) + ms, parent ? parent.frameTime : 0, parent);
  const fits = ({ spent, frameTime, family }) => Math.max(spent, frameTime) <= ${HELD_BUDGET_MS} && ++family.started <= ${FAMILY_TIMER_CAP};
  const park = (type, delay) => send({ kind: "parked", type, delay });
  /** A parked timer still has an id of its own that the page can clear. */
  const deadId = (set, clear) => { const id = set(() => {}); clear(id); return id; };
  const run = (lineage, handler, self, args) => {
    current = lineage;
    running = true;
    try {
      if (typeof handler === "function") handler.apply(self, args); else (0, eval)(String(handler));
    } finally {
      running = false;
      channel.port2.postMessage(0);
    }
  };
`;

/** The page's timers, wrapped. */
const TIMERS_SOURCE = `  // As the browser reads a delay: a 32-bit integer, so \`Infinity\` and 3e9 fire at once.
  const delayOf = (delay) => Math.max(0, Number(delay) | 0);
  globalThis.setTimeout = function (handler, delay, ...rest) {
    const asked = delayOf(delay);
    const exempt = answersInput();
    const nested = current !== null;
    const lineage = after(current, nested ? Math.max(asked, ${MIN_NESTED_MS}) : asked);
    if (!exempt && !fits(lineage)) { park(nested ? "chains" : "timeouts", asked); return deadId(real.setTimeout, real.clearTimeout); }
    const id = real.setTimeout(function () {
      scheduled.delete(id);
      if (exempt) send({ kind: "ranAfterInput" });
      run(exempt ? lineageAt(0, 0, null) : lineage, handler, this, rest);
    }, asked);
    scheduled.set(id, true);
    return id;
  };
  globalThis.setInterval = function (handler, delay, ...rest) {
    const asked = delayOf(delay);
    const step = Math.max(asked, ${MIN_NESTED_MS});
    const parent = current;
    let lineage = after(parent, step);
    if (!fits(lineage)) { park("intervals", asked); return deadId(real.setTimeout, real.clearTimeout); }
    const id = real.setInterval(function () {
      const turn = lineage;
      lineage = after(turn, step);
      // Parked before the last turn runs, so a callback that clears or re-arms sees nothing of ours in the way.
      if (!fits(lineage)) { real.clearInterval(id); scheduled.delete(id); park("intervals", asked); }
      run(turn, handler, this, rest);
    }, asked);
    scheduled.set(id, true);
    return id;
  };
  // One id space, and either call stops either kind.
  globalThis.clearTimeout = (id) => { scheduled.delete(Number(id)); real.clearTimeout(id); };
  globalThis.clearInterval = (id) => { scheduled.delete(Number(id)); real.clearInterval(id); };
  if (real.requestAnimationFrame) {
    globalThis.requestAnimationFrame = function (handler) {
      if (typeof handler !== "function") return real.requestAnimationFrame(handler);
      const lineage = lineageAt(current ? current.spent : 0, (current ? current.frameTime : 0) + ${FRAME_MS}, current);
      if (!fits(lineage)) { park("frameLoops", ${FRAME_MS}); return deadId(real.requestAnimationFrame, real.cancelAnimationFrame); }
      const id = real.requestAnimationFrame((time) => { frames.delete(id); run(lineage, handler, globalThis, [time]); });
      frames.set(id, true);
      return id;
    };
    globalThis.cancelAnimationFrame = (id) => { frames.delete(Number(id)); real.cancelAnimationFrame(id); };
  }

`;

/** What changes after the wait. No page text: a kind, an element's name and whether text changed. */
const CHANGES_SOURCE = `  let heldAt = null;
  const listed = { unprompted: 0, afterInput: 0 };
  const elementName = (node) => {
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el) return "#document";
    const classes = (Element.prototype.getAttribute.call(el, "class") || "").trim();
    return (el.localName + (el.id ? "#" + el.id : "") + (classes ? "." + classes.split(/\\s+/).join(".") : "")).slice(0, 80);
  };
  const isCalming = (record) => record.target.id === ${JSON.stringify(CALM_STYLE_ID)}
    || [...record.addedNodes].some((node) => node.id === ${JSON.stringify(CALM_STYLE_ID)});
  const changedText = (record) => record.type === "characterData"
    || [...record.addedNodes, ...record.removedNodes].some((node) => (node.textContent || "").trim() !== "");
  // A node put in and taken out again before anyone could read it (the worker's focus anchor is one) changed nothing.
  const passing = (records) => {
    const added = new Set(records.flatMap((record) => [...record.addedNodes]));
    const gone = new Set(records.flatMap((record) => [...record.removedNodes]).filter((node) => added.has(node) && !node.isConnected));
    return (record) => {
      const nodes = [...record.addedNodes, ...record.removedNodes];
      return nodes.length > 0 && nodes.every((node) => gone.has(node));
    };
  };
  const onChanges = (records) => {
    const passed = passing(records);
    const own = records.filter((record) => !isCalming(record) && !passed(record));
    if (!own.length) return;
    const bucket = performance.now() - lastInput < ${INPUT_WINDOW_MS} ? "afterInput" : "unprompted";
    const msAfterHold = Math.round(performance.now() - heldAt);
    const first = own.slice(0, ${HELD_LIST_CAP} - listed[bucket]).map((record) => ({
      msAfterHold, kind: record.type, element: elementName(record.target), text: record.type !== "attributes" && changedText(record),
      ...(record.attributeName ? { attribute: record.attributeName } : {}),
    }));
    listed[bucket] += first.length;
    send({ kind: "changed", bucket, count: own.length, first });
  };
`;

/** What the worker asks the document: the real timers, what is left to run, and the start of the change watch. */
const PUBLISH_SOURCE = `  Object.defineProperty(globalThis, ${JSON.stringify(PAGE_KEY)}, { value: {
    real,
    pending: () => scheduled.size + frames.size,
    watch: () => {
      if (heldAt !== null) return;
      heldAt = performance.now();
      new MutationObserver(onChanges).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    },
  } });
  send({ kind: "document", origin: location.origin, path: location.pathname });
`;

/** Runs in every new document, BEFORE the runaway-interval rule wraps the timers, so that rule still sees the page's own callbacks. */
export function heldTimersSource(): string {
  return `(() => {
${STATE_SOURCE}${TIMERS_SOURCE}${CHANGES_SOURCE}${PUBLISH_SOURCE}})();`;
}

/** What one document still has to run, and the start of its change watch. */
export const PENDING_EXPRESSION = `globalThis.${PAGE_KEY} ? globalThis.${PAGE_KEY}.pending() : 0`;
export const WATCH_EXPRESSION = `globalThis.${PAGE_KEY} && globalThis.${PAGE_KEY}.watch()`;

// ---- the worker's own page scripts ------------------------------------------------------------------------------

/** Set while a guard that holds timers is open. One capture runs at a time on a worker. */
let holding = false;
export function setHoldingTimers(on: boolean): void { holding = on; }

const REAL_TIMERS = `const { ${TIMER_NAMES.join(", ")} } = globalThis.${PAGE_KEY}?.real ?? globalThis;`;

/** `expression` with the timer names meaning the real ones. Returned UNCHANGED when nothing is held. */
export function withRealTimers(expression: string): string {
  return holding ? `(() => { ${REAL_TIMERS} return (${expression}\n); })()` : expression;
}

/** The same for a function declaration (`Runtime.callFunctionOn`). */
export function functionWithRealTimers(declaration: string): string {
  return holding ? `function (...args) { ${REAL_TIMERS} return (${declaration}\n).apply(this, args); }` : declaration;
}

// ---- the record -------------------------------------------------------------------------------------------------

export type HeldWait = "still" | "ceiling" | "notWaited";
type Change = { msAfterHold: number; kind: string; element: string; text: boolean; attribute?: string };
type Changes = { count: number; first: Change[] };
const PARKED_TYPES = ["intervals", "chains", "frameLoops", "timeouts"] as const;
type ParkedType = (typeof PARKED_TYPES)[number];

export type HeldDocument = {
  origin: string; path: string; wait: HeldWait;
  parked: Record<ParkedType, number> & { delays: number[] };
  ranAfterInput: number;
  changes: { unprompted: Changes; afterInput: Changes };
};

const emptyDocument = (origin: string, path: string): HeldDocument => ({
  origin, path, wait: "notWaited",
  parked: { intervals: 0, chains: 0, frameLoops: 0, timeouts: 0, delays: [] },
  ranAfterInput: 0,
  changes: { unprompted: { count: 0, first: [] }, afterInput: { count: 0, first: [] } },
});

type Untyped = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- CDP's JSON and a payload the page wrote

/** One report into its document's record. The page can call the binding too: what is not understood is dropped. */
function note(record: HeldDocument, message: Untyped) {
  if (message.kind === "parked" && PARKED_TYPES.includes(message.type)) {
    record.parked[message.type as ParkedType] += 1;
    if (record.parked.delays.length < HELD_LIST_CAP) record.parked.delays.push(Number(message.delay));
  } else if (message.kind === "ranAfterInput") record.ranAfterInput += 1;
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
export function createHeldRecord() {
  const documents: HeldDocument[] = [];
  const live = new Map<number, HeldDocument>();
  const onReport = (contextId: number, payload: string) => {
    let message: Untyped;
    try { message = JSON.parse(payload); } catch { return; }
    if (message?.kind === "document") {
      const record = emptyDocument(String(message.origin), String(message.path));
      live.set(contextId, record);
      if (documents.length < DOCUMENT_CAP) documents.push(record);
    } else {
      const record = live.get(contextId);
      if (record && message) note(record, message);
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

export const HELD_WAIT_MAX_MS = 10_000;
/** Nothing left to run for this long: a timer's answer from the network may start the next one. */
const HELD_QUIET_MS = 500;
const HELD_POLL_MS = 50;

export type HeldWaitSeams = {
  record: Pick<ReturnType<typeof createHeldRecord>, "live">;
  /** `null` for a context that went while it was asked. */
  evaluate: (expression: string, contextId: number) => Promise<unknown>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};

/** Timers only: a request the page never ends (18170 has one) says nothing about whether it stands still. */
async function leftToRun({ record, evaluate }: HeldWaitSeams): Promise<number> {
  let left = 0;
  for (const [contextId] of record.live()) left += Number(await evaluate(PENDING_EXPRESSION, contextId)) || 0;
  return left;
}

/** Waits until no document has a timer left to run, then starts each one's change watch and records how it ended. */
export async function waitForHeld(seams: HeldWaitSeams): Promise<HeldWait> {
  const start = seams.now();
  let quietSince: number | null = null;
  let ended: HeldWait | null = null;
  while (!ended) {
    const left = await leftToRun(seams);
    const now = seams.now();
    quietSince = left === 0 ? quietSince ?? now : null;
    if (quietSince !== null && now - quietSince >= HELD_QUIET_MS) ended = "still";
    else if (now - start >= HELD_WAIT_MAX_MS) ended = "ceiling";
    else await seams.sleep(HELD_POLL_MS);
  }
  for (const [contextId, document] of seams.record.live()) {
    await seams.evaluate(WATCH_EXPRESSION, contextId);
    document.wait = ended;
  }
  return ended;
}

type Send = (method: string, params?: object) => Promise<Untyped>;

export type HeldGuardSeams = Pick<HeldWaitSeams, "now" | "sleep"> & {
  send: Send;
  /** The targets the browser started for this page, by type. */
  targetsByType: () => Record<string, number>;
  mark: (event: string, detail: Record<string, unknown>) => void;
};

/**
 * The frozen guard's side of the hold: `install` goes in before the prelude, `handle` takes the session's events,
 * `holdStill` ends a preparation and `writeMark` ends the capture.
 */
export function createTimerHold() {
  const record = createHeldRecord();
  return {
    handle: record.handle,
    async install(send: Send) {
      await send("Runtime.enable");
      await send("Runtime.addBinding", { name: HELD_BINDING });
      setHoldingTimers(true);
    },
    /** Calms first, so only what a timer does is waited for; then until no document has a timer left to run. */
    async holdStill(seams: HeldGuardSeams) {
      await seams.send("Runtime.evaluate", { expression: CALM_PAGE_EXPRESSION });
      await waitForHeld({
        ...seams, record,
        evaluate: async (expression, contextId) => {
          try { return (await seams.send("Runtime.evaluate", { expression, contextId, returnByValue: true })).result?.value; } catch { return null; }
        },
      });
    },
    async writeMark({ send, targetsByType, mark }: HeldGuardSeams) {
      await send("Runtime.evaluate", { expression: "0" }).catch(() => undefined); // the reply follows every report the page had sent
      const byType = targetsByType();
      mark("timersHeld", {
        documents: record.documents(),
        workers: (byType.worker ?? 0) + (byType.shared_worker ?? 0) + (byType.service_worker ?? 0),
        outOfProcessFrames: byType.iframe ?? 0,
      });
      setHoldingTimers(false);
    },
  };
}
