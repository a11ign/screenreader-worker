/**
 * The page timeline's recorder (A11-1138), FOR FINDING CAUSES ONLY: what the page did while it was read, on the clock the
 * capture's keys use. It starts before the page is navigated to and writes one `pageTimeline` mark before the browser
 * closes. A recorder that cannot start or read never fails a capture: the mark says `error`.
 *
 * A request may name a window of capture marks (A11-1245): the sessions, the script and the lists are the same, and only
 * the trace is on inside it (`window.ts`). The keys' `defaultPrevented` is said into the trace, so at
 * `to` it is flushed while the trace is still on. A mark made before the session is open does not use the window up. A window's start or end that is
 * still queued when the last look gives up is waited for before the trace is read.
 *
 * Three sources, joined after the last key: Chromium's trace, the `Media` domain and the listener lists. `join.ts` says how.
 */
import { randomUUID } from "node:crypto";
import { errorText } from "../error-text.ts";
import { recordOf, type Readings } from "./assemble.ts";
import { openDevtools, type Devtools, type Open } from "./devtools.ts";
import type { Listed, MediaAction } from "./join.ts";
import { listListeners } from "./listeners.ts";
import { HANDLE, pageScript, WORLD } from "./page-script.ts";
import { LIMITS, PAGE_TIMELINE_MARK, type Limits } from "./record.ts";
import type { TimelineWindow, TraceWindow } from "./window.types.ts";
import { pageTimelineOptionFor } from "./request.ts";
import { addStyleRules } from "./style-rule.ts";
import { READ_EVENTS, type TraceEvent } from "./trace.ts";
import { createTraceWindow } from "./window.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- CDP's JSON, shaped by the other end
type Untyped = any;

type Mark = (event: string, info?: Record<string, unknown>) => unknown;

/**
 * The capture's marks before the sweeps and the walk press their keys: where listeners are listed and elements watched.
 * Both run on the page's main thread, so neither runs at a mark that has keys right behind it.
 */
const PHASE_MARKS = new Set(["pageSettled", "documentReady", "bufferQuiet", "walkStartReload"]);

const CATEGORIES = ["devtools.timeline", "devtools.timeline.stack", "disabled-by-default-devtools.timeline.stack",
  "disabled-by-default-devtools.timeline.inputs", "disabled-by-default-devtools.timeline.invalidationTracking"];

const START_TIMEOUT_MS = 10_000;
const READ_TIMEOUT_MS = 60_000;
/** A page that answers nothing (a JavaScript dialog is open) holds the last look at it no longer than this. */
const LAST_LOOK_TIMEOUT_MS = 5_000;
/** Chromium's media log sends at most once a second. */
const MEDIA_BATCH_MS = 1_200;
/** Room left in the byte bound for everything but the entries. */
const HEAD_BYTES = 8 * 1024;

const MEDIA_ACTIONS: Record<string, MediaAction["action"]> = { kPlay: "play", kPause: "pause", kSeek: "seek" };

/** `work`, or `what` as an error once it has taken `ms`. */
async function within<T>(ms: number, what: string, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const tooLong = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`page timeline: ${what}`)), ms); });
  try { return await Promise.race([work, tooLong]); } finally { clearTimeout(timer); }
}

/** What the browser has sent so far. Chromium's own buffer is what bounds the trace events held here. */
function collected() {
  const events: TraceEvent[] = [];
  const media: MediaAction[] = [];
  const frames = new Map<string, boolean>();
  let buffer: number | null = null;
  let players = false;
  let complete: (lost: boolean) => void = () => undefined;
  const completed = new Promise<boolean>((resolve) => { complete = resolve; });
  const readers: Record<string, (params: Untyped) => void> = {
    "Tracing.dataCollected": ({ value }) => { for (const event of value) if (READ_EVENTS.has(event.name)) events.push(event); },
    "Tracing.tracingComplete": ({ dataLossOccurred }) => complete(dataLossOccurred === true),
    "Tracing.bufferUsage": ({ percentFull }) => { buffer = Math.max(buffer ?? 0, Math.round((percentFull ?? 0) * 100)); },
    "Media.playerCreated": () => { players = true; },
    "Media.playerEventsAdded": ({ events: added }) => {
      for (const { timestamp, value } of added) {
        const action = MEDIA_ACTIONS[/"event":"(k\w+)"/.exec(value)?.[1] ?? ""];
        if (action) media.push({ at: timestamp * 1e6, action });
      }
    },
    // A frame's new document has no style rule yet.
    "Page.frameNavigated": ({ frame }) => frames.set(frame.id, false),
  };
  return {
    events, media, frames, completed,
    bufferPercent: () => buffer,
    hasMedia: () => players,
    read: (method: string, params: Untyped) => readers[method]?.(params),
  };
}

/** The trace's clock against the worker's: epoch ms minus trace ms, read between two looks at the worker's. */
async function clockOffset(session: Devtools, now: () => number): Promise<number> {
  const before = now();
  const { metrics } = await session.send("Performance.getMetrics");
  const after = now();
  const trace = metrics.find((metric: { name: string }) => metric.name === "Timestamp")?.value;
  if (typeof trace !== "number") throw new Error("page timeline: the browser gave no timestamp");
  return (before + after) / 2 - trace * 1000;
}

/** The isolated world of every frame, asked to do `what`. */
async function inEveryFrame(session: Devtools, what: "flush" | "watch") {
  const { frameTree } = await session.send("Page.getFrameTree");
  const walk = async (node: Untyped): Promise<void> => {
    // A frame may go while it is asked; the others are still asked.
    try {
      const { executionContextId } = await session.send("Page.createIsolatedWorld", { frameId: node.frame.id, worldName: WORLD });
      await session.send("Runtime.evaluate", { contextId: executionContextId, expression: `globalThis.${HANDLE}?.${what}()` });
    } catch { /* gone */ }
    for (const child of node.childFrames ?? []) await walk(child);
  };
  await walk(frameTree);
}

async function startSources(session: Devtools, token: string) {
  for (const domain of ["Page", "Performance", "DOM", "CSS", "Media"]) await session.send(`${domain}.enable`);
  await session.send("Page.addScriptToEvaluateOnNewDocument", { source: pageScript(token, LIMITS), worldName: WORLD, runImmediately: true });
}

export type PageTimelineRecorder = {
  /** Called once the page target exists and before it is navigated. */
  beforeNavigation: () => Promise<void>;
  /** A mark the capture made: at some of them no key is on its way, and a window opens and closes at others. */
  phase: (event: string, info?: object) => void;
  /** Writes the `pageTimeline` mark, once. Called before the browser closes. */
  finish: () => Promise<void>;
};

type Dependencies = { port: number; mark: Mark; open?: Open; now?: () => number; limits?: Limits; window?: TimelineWindow };

export function createPageTimeline({
  port, mark, open = openDevtools, now = () => Date.now(), limits = { entries: LIMITS.entries, bytes: LIMITS.bytes - HEAD_BYTES }, window,
}: Dependencies): PageTimelineRecorder {
  const token = `a11y-page-timeline:${randomUUID()}:`;
  const seen = collected();
  // Listed again at each mark, so each is kept once; two that differ only in `once` are both kept.
  const listeners = new Map<string, Listed>();
  const found = (one: Listed) => { listeners.set(`${one.scriptId}:${one.lineNumber}:${one.columnNumber}:${one.type}:${one.once}`, one); };
  const readings: Readings = { startedAt: now(), endedAt: 0, startOffset: null, endOffset: null, startMs: 0, listMs: 0, readMs: 0, lost: false, error: null };
  let session: Devtools | null = null;
  let queue = Promise.resolve();
  let finished: Promise<void> | null = null;
  const traceWindow = window ? createTraceWindow(window) : null;
  let isTraceEnded = false;

  /** Each step's failure is said on the record and stops no other step. */
  const attempt = async (step: () => Promise<unknown>) => {
    try { await step(); } catch (error) { readings.error ??= errorText(error); }
  };
  const atPhase = (live: Devtools) => attempt(async () => {
    const from = now();
    await addStyleRules(live, seen.frames);
    await inEveryFrame(live, "watch");
    await listListeners(live, LIMITS.watched, found);
    readings.listMs += now() - from;
  });
  const enqueue = (step: (live: Devtools) => Promise<unknown>) => {
    const live = session;
    if (live && !finished) queue = queue.then(async () => { await step(live); });
  };
  const endTrace = async (live: Devtools) => {
    await live.send("Tracing.end");
    isTraceEnded = true;
  };
  const atWindow = {
    open: ({ opened }: TraceWindow, live: Devtools) => attempt(async () => {
      await startTrace(live);
      opened(now());
    }),
    close: ({ record, closed }: TraceWindow, live: Devtools) => attempt(async () => {
      if (record.openedAtEpochMs === null) return;
      await attempt(() => inEveryFrame(live, "flush"));
      await endTrace(live);
      closed(now());
    }),
  };
  const onEvent = (method: string, params: Untyped) => {
    seen.read(method, params);
    if (method === "Page.frameNavigated") enqueue((live) => attempt(() => addStyleRules(live, seen.frames)));
  };

  /** The page's last answers: what is still queued, the listeners, and the keys whose `defaultPrevented` is not yet read. */
  const lastLook = async (live: Devtools) => {
    await queue;
    await atPhase(live);
    await attempt(() => inEveryFrame(live, "flush"));
  };
  const readTraceToEnd = async (live: Devtools) => {
    if (traceWindow) await attempt(() => within(READ_TIMEOUT_MS, "the window's trace was not started or ended", queue));
    if (traceWindow && traceWindow.record.openedAtEpochMs === null) {
      readings.error ??= `page timeline: no mark ${JSON.stringify(traceWindow.record.from)} came while the recorder ran`;
      return;
    }
    // A trace not read to its end is missing events from the last one that came.
    readings.lost = true;
    await attempt(() => within(READ_TIMEOUT_MS, "the trace did not end", (async () => {
      if (!isTraceEnded) await endTrace(live);
      readings.lost = await seen.completed;
    })()));
  };
  const read = async (live: Devtools) => {
    const from = now();
    // The browser sends a media element's events in batches, so the last of them is waited for where there is one.
    if (seen.hasMedia()) await new Promise((resolve) => setTimeout(resolve, MEDIA_BATCH_MS));
    await attempt(() => within(LAST_LOOK_TIMEOUT_MS, "the page did not answer", lastLook(live)));
    await attempt(async () => { readings.endOffset = await within(LAST_LOOK_TIMEOUT_MS, "the clock was not read", clockOffset(live, now)); });
    await readTraceToEnd(live);
    readings.readMs = now() - from;
  };
  const finish = async () => {
    if (session) await read(session);
    session?.close();
    readings.endedAt = now();
    try { mark(PAGE_TIMELINE_MARK, recordOf({ seen, listeners: [...listeners.values()], readings, token, window: traceWindow?.record }, limits)); }
    catch (error) { mark(PAGE_TIMELINE_MARK, { version: 1, measuringOnly: true, error: errorText(error), entries: [] }); }
  };

  const atWindowMark = (traceWindow: TraceWindow, event: string, info?: object) => {
    const step = traceWindow.marked(event, info);
    if (step) enqueue((live) => atWindow[step](traceWindow, live));
  };

  return {
    beforeNavigation: () => attempt(async () => {
      readings.startedAt = now();
      await within(START_TIMEOUT_MS, "the recorder did not start", (async () => {
        const live = await open(port, onEvent);
        session = live;
        await startSources(live, token);
        if (!traceWindow) await startTrace(live);
        readings.startOffset = await clockOffset(live, now);
      })());
      readings.startMs = now() - readings.startedAt;
    }) as Promise<void>,
    phase: (event, info) => {
      if (traceWindow && session) atWindowMark(traceWindow, event, info);
      if (PHASE_MARKS.has(event)) enqueue(atPhase);
    },
    finish: () => (finished ??= finish()),
  };
}

async function startTrace(session: Devtools) {
  await session.send("Tracing.start", {
    transferMode: "ReportEvents",
    bufferUsageReportingInterval: 1000,
    traceConfig: { recordMode: "recordUntilFull", traceBufferSizeInKb: LIMITS.traceBufferKb, includedCategories: CATEGORIES, excludedCategories: ["*"] },
  });
}

/** The recorder, made with `dependencies`, of a capture whose `request` asked for one; `null` otherwise: with the option off nothing here touches the browser. */
export function pageTimelineFor(
  request: { pageTimeline?: boolean | TimelineWindow; auth?: unknown }, dependencies: Dependencies,
): PageTimelineRecorder | null {
  const { pageTimeline } = pageTimelineOptionFor(request);
  if (!pageTimeline) return null;
  return createPageTimeline({ ...dependencies, ...(pageTimeline !== true && { window: pageTimeline }) });
}

/** The capture's marks in `diag`, each also told to `recorder`; `diag` itself when there is none. */
export function toldToTimeline<T extends { mark: Mark }>(diag: T, recorder: PageTimelineRecorder | null): T {
  if (!recorder) return diag;
  return { ...diag, mark: (event: string, info?: Record<string, unknown>) => { const made = diag.mark(event, info); recorder.phase(event, info); return made; } };
}
