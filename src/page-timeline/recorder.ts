/**
 * The page timeline's recorder (A11-1138), FOR FINDING CAUSES ONLY: what the page did while it was read, on the clock the
 * capture's keys use. It starts before the page is navigated to and writes one `pageTimeline` mark before the browser
 * closes. A recorder that cannot start or read never fails a capture: the mark says `error`.
 *
 * Three sources, joined after the last key: Chromium's trace, the `Media` domain and the listener lists. `join.ts` says how.
 */
import { randomUUID } from "node:crypto";
import { errorText } from "../error-text.ts";
import { bounded } from "./bounds.ts";
import { openDevtools, type Devtools, type Open } from "./devtools.ts";
import { join, type Listed, type MediaAction } from "./join.ts";
import { listListeners } from "./listeners.ts";
import { HANDLE, pageScript, WORLD } from "./page-script.ts";
import { LIMITS, PAGE_TIMELINE_MARK, type Entry, type Limits, type PageTimeline } from "./record.ts";
import { pageTimelineOptionFor } from "./request.ts";
import { READ_EVENTS, readTrace, type TraceEvent } from "./trace.ts";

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

/**
 * The attributes a screen reader reads that may draw nothing. A style rule that names them, in a sheet only DevTools can
 * see, makes Chromium put a change of one in the trace, with its node and the script's line. Its selector can never match
 * (`:not(*)`) and it declares nothing, so no computed style changes.
 */
const READ_ATTRIBUTES = ["role", "title", "alt", "hidden", "disabled", "checked", "selected", "open", "inert", "readonly", "required",
  "tabindex", "placeholder", "value",
  ...["activedescendant", "atomic", "autocomplete", "braillelabel", "brailleroledescription", "busy", "checked", "colcount", "colindex",
    "colindextext", "colspan", "controls", "current", "describedby", "description", "details", "disabled", "errormessage", "expanded",
    "flowto", "haspopup", "hidden", "invalid", "keyshortcuts", "label", "labelledby", "level", "live", "modal", "multiline",
    "multiselectable", "orientation", "owns", "placeholder", "posinset", "pressed", "readonly", "relevant", "required",
    "roledescription", "rowcount", "rowindex", "rowindextext", "rowspan", "selected", "setsize", "sort", "valuemax", "valuemin",
    "valuenow", "valuetext"].map((name) => `aria-${name}`)];
const STYLE_RULE = `${[...READ_ATTRIBUTES.map((name) => `[${name}]`), ":checked", ":disabled", ":indeterminate"]
  .map((selector) => `${selector}:not(*)`).join(",")}{}`;

const UNSEEN = [
  "frames in another process",
  "a focus move inside a shadow root that appeared after the last mark before the walk",
  "the listeners of events other than key, focus, pointer, mouse, touch, wheel, scroll, click and input",
  "the listeners of an event a script made (focus(), click(), dispatchEvent): the trace names only the calls the browser made itself, "
    + "so a script that asked from inside such a listener is said as the call around it",
  "closed shadow roots",
  "what ran before the recorder started",
  "a change made before the document was first styled, which leaves no trace of itself",
  "a place inside a library such as jQuery is the library's, not that of the code that called it",
  "a change that draws nothing, of an attribute a screen reader does not read, or made before the recorder's style rule was in the document",
];

const START_TIMEOUT_MS = 10_000;
const READ_TIMEOUT_MS = 30_000;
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

/** What the browser has sent so far, at most `most` trace events of it: the first of those left out says from when. */
function collected(most: number) {
  const events: TraceEvent[] = [];
  let leftOutFrom: number | null = null;
  const keep = (event: TraceEvent) => {
    if (events.length < most) events.push(event);
    else leftOutFrom = Math.min(leftOutFrom ?? event.ts, event.ts);
  };
  const media: MediaAction[] = [];
  const frames = new Map<string, boolean>();
  let buffer: number | null = null;
  let players = false;
  let complete: (lost: boolean) => void = () => undefined;
  const completed = new Promise<boolean>((resolve) => { complete = resolve; });
  const readers: Record<string, (params: Untyped) => void> = {
    "Tracing.dataCollected": ({ value }) => { for (const event of value) if (READ_EVENTS.has(event.name)) keep(event); },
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
    leftOutFrom: () => leftOutFrom,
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

/** Our style rule in every frame's document that does not have it yet. */
async function addStyleRules(session: Devtools, frames: Map<string, boolean>) {
  for (const [frameId, styled] of frames) {
    if (styled) continue;
    frames.set(frameId, true);
    try {
      const { styleSheetId } = await session.send("CSS.createStyleSheet", { frameId, force: true });
      await session.send("CSS.setStyleSheetText", { styleSheetId, text: STYLE_RULE });
    } catch {
      frames.set(frameId, false); // no document yet: the next phase tries again
    }
  }
}

async function startSources(session: Devtools, token: string) {
  for (const domain of ["Page", "Performance", "DOM", "CSS", "Media"]) await session.send(`${domain}.enable`);
  await session.send("Page.addScriptToEvaluateOnNewDocument", { source: pageScript(token, LIMITS), worldName: WORLD, runImmediately: true });
  await session.send("Tracing.start", {
    transferMode: "ReportEvents",
    bufferUsageReportingInterval: 1000,
    traceConfig: { recordMode: "recordUntilFull", traceBufferSizeInKb: LIMITS.traceBufferKb, includedCategories: CATEGORIES, excludedCategories: ["*"] },
  });
}

type Readings = {
  startedAt: number; endedAt: number; startOffset: number | null; endOffset: number | null;
  startMs: number; listMs: number; readMs: number; lost: boolean; error: string | null;
};

/** Trace microseconds to epoch milliseconds, the drift between the two looks spread over the capture. */
function onEpochClock(entries: Entry[], { startedAt, endedAt, startOffset, endOffset }: Readings): Entry[] {
  const drift = (endOffset ?? startOffset!) - startOffset!;
  const length = Math.max(1, endedAt - startedAt);
  return entries.map((entry) => {
    const roughly = entry.atEpochMs / 1000 + startOffset!;
    const share = Math.min(1, Math.max(0, (roughly - startedAt) / length));
    return { ...entry, atEpochMs: Math.round((roughly + drift * share) * 10) / 10 };
  });
}

const round = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);

type Recorded = { seen: ReturnType<typeof collected>; listeners: Listed[]; readings: Readings; token: string };

function recordOf({ seen, listeners, readings, token }: Recorded, limits: Limits): PageTimeline {
  const { startOffset, endOffset } = readings;
  const joined = join({ trace: readTrace(seen.events, token, LIMITS.text), media: seen.media, listeners });
  const timed = startOffset === null ? [] : onEpochClock(joined.entries, readings);
  const { entries, dropped } = bounded(timed, limits);
  const lastEventUs = seen.events.reduce((latest, event) => Math.max(latest, event.ts), 0);
  const lostFromUs = seen.leftOutFrom() ?? (readings.lost ? lastEventUs : null);
  return {
    version: 1,
    measuringOnly: true,
    startedAtEpochMs: readings.startedAt,
    endedAtEpochMs: readings.endedAt,
    clock: {
      startOffsetMs: round(startOffset), endOffsetMs: round(endOffset),
      driftMs: startOffset === null || endOffset === null ? null : round(endOffset - startOffset),
    },
    cost: { startMs: readings.startMs, listMs: readings.listMs, readMs: readings.readMs, traceBufferPercent: seen.bufferPercent() },
    dropped: {
      ...dropped, elementsNotWatched: joined.notWatched,
      lostFromEpochMs: lostFromUs !== null && startOffset !== null ? Math.round(lostFromUs / 1000 + startOffset) : null,
    },
    quiet: joined.quiet,
    unseen: UNSEEN,
    error: readings.error,
    entries,
  };
}

export type PageTimelineRecorder = {
  /** Called once the page target exists and before it is navigated. */
  beforeNavigation: () => Promise<void>;
  /** A mark the capture made: at some of them no key is on its way. */
  phase: (event: string) => void;
  /** Writes the `pageTimeline` mark, once. Called before the browser closes. */
  finish: () => Promise<void>;
};

type Dependencies = { port: number; mark: Mark; open?: Open; now?: () => number; limits?: Limits; traceEvents?: number };

export function createPageTimeline({
  port, mark, open = openDevtools, now = () => Date.now(), limits = { entries: LIMITS.entries, bytes: LIMITS.bytes - HEAD_BYTES },
  traceEvents = LIMITS.traceEvents,
}: Dependencies): PageTimelineRecorder {
  const token = `a11y-page-timeline:${randomUUID()}:`;
  const seen = collected(traceEvents);
  // Listed again at each mark, so each is kept once; two that differ only in `once` are both kept.
  const listeners = new Map<string, Listed>();
  const found = (one: Listed) => {
    if (listeners.size < LIMITS.listeners) listeners.set(`${one.scriptId}:${one.lineNumber}:${one.columnNumber}:${one.type}:${one.once}`, one);
  };
  const readings: Readings = { startedAt: now(), endedAt: 0, startOffset: null, endOffset: null, startMs: 0, listMs: 0, readMs: 0, lost: false, error: null };
  let session: Devtools | null = null;
  let queue = Promise.resolve();
  let finished: Promise<void> | null = null;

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
  const read = async (live: Devtools) => {
    const from = now();
    // The browser sends a media element's events in batches, so the last of them is waited for where there is one.
    if (seen.hasMedia()) await new Promise((resolve) => setTimeout(resolve, MEDIA_BATCH_MS));
    await attempt(() => within(LAST_LOOK_TIMEOUT_MS, "the page did not answer", lastLook(live)));
    await attempt(async () => { readings.endOffset = await within(LAST_LOOK_TIMEOUT_MS, "the clock was not read", clockOffset(live, now)); });
    await attempt(() => within(READ_TIMEOUT_MS, "the trace did not end", (async () => {
      await live.send("Tracing.end");
      readings.lost = await seen.completed;
    })()));
    readings.readMs = now() - from;
  };
  const finish = async () => {
    if (session) await read(session);
    session?.close();
    readings.endedAt = now();
    try { mark(PAGE_TIMELINE_MARK, recordOf({ seen, listeners: [...listeners.values()], readings, token }, limits)); }
    catch (error) { mark(PAGE_TIMELINE_MARK, { version: 1, measuringOnly: true, error: errorText(error), entries: [] }); }
  };

  return {
    beforeNavigation: () => attempt(async () => {
      readings.startedAt = now();
      await within(START_TIMEOUT_MS, "the recorder did not start", (async () => {
        const live = await open(port, onEvent);
        session = live;
        await startSources(live, token);
        readings.startOffset = await clockOffset(live, now);
      })());
      readings.startMs = now() - readings.startedAt;
    }) as Promise<void>,
    phase: (event) => { if (PHASE_MARKS.has(event)) enqueue(atPhase); },
    finish: () => (finished ??= finish()),
  };
}

/** The recorder of a capture that asked for one, `null` otherwise: with the option off nothing here touches the browser. */
export function pageTimelineFor(request: { pageTimeline?: boolean; auth?: unknown }, dependencies: Dependencies): PageTimelineRecorder | null {
  return pageTimelineOptionFor(request).pageTimeline ? createPageTimeline(dependencies) : null;
}

/** The capture's marks, each also told to the recorder; the same diagnostics when there is no recorder. */
export function toldToTimeline<T extends { mark: Mark }>(diag: T, recorder: PageTimelineRecorder | null): T {
  if (!recorder) return diag;
  return { ...diag, mark: (event: string, info?: Record<string, unknown>) => { const made = diag.mark(event, info); recorder.phase(event); return made; } };
}

/** The one log line about timelines: numbers only, never an entry, a node or an address. `null` without one. */
export function pageTimelineLogLine(diagnostics: readonly object[] | undefined): string | null {
  const record = (diagnostics as (Partial<PageTimeline> & { event?: string })[] | undefined)?.filter((m) => m.event === PAGE_TIMELINE_MARK).pop();
  if (!record) return null;
  const { entries = {}, bytes = {} } = record.dropped ?? {};
  const dropped = [...Object.values(entries), ...Object.values(bytes)].reduce((sum, count) => sum + (count ?? 0), 0);
  const { startMs = 0, listMs = 0, readMs = 0 } = record.cost ?? {};
  return `pageTimeline: ${record.entries?.length ?? 0} entries, ${dropped} dropped, ${startMs + listMs + readMs} ms`;
}
