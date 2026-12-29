/**
 * Chromium's trace events, read into what the page timeline joins (A11-1138). Pure: recorded events in, plain records out.
 * Times are the trace's own, in microseconds.
 */
import type { Place, TimelineNode } from "./record.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the browser's JSON, shaped by the other end
export type TraceEvent = { name: string; ph: string; ts: number; dur?: number; pid: number; tid: number; args?: any };

export type Span = { from: number; to: number; thread: string };
export type Dispatch = Span & { type: string; key?: string; code?: string; stack: Place | null };
export type Call = Span & { scriptId: string; place: Place; ours: boolean };
export type Task = Span & { kind: "timer" | "frame" };
export type Change = { at: number; thread: string; node: TimelineNode; nodeId: number; type: string; attribute?: string; stack: Place | null };
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- what our own script said
export type Report = { at: number; thread: string; said: any };

export type Trace = { dispatches: Dispatch[]; calls: Call[]; tasks: Task[]; changes: Change[]; reports: Report[] };

const CHANGE_EVENTS = new Set([
  "ScheduleStyleInvalidationTracking", "StyleRecalcInvalidationTracking", "LayoutInvalidationTracking",
  // A scroll a script makes, inside the call that made it: the `scroll` event comes a frame later.
  "ScrollLayer",
]);

/** The events this module reads; the recorder keeps no other, so a long capture holds less. */
export const READ_EVENTS = new Set([
  "EventDispatch", "FunctionCall", "TimerFire", "FireAnimationFrame", "TimeStamp", ...CHANGE_EVENTS,
]);

const spanOf = (event: TraceEvent): Span => ({ from: event.ts, to: event.ts + (event.dur ?? 0), thread: `${event.pid}/${event.tid}` });

type Frame = { url?: string; lineNumber?: number; columnNumber?: number; functionName?: string } | undefined;

const placeOf = (frame: Frame): Place | null => (frame
  ? { url: frame.url ?? "", line: frame.lineNumber ?? 0, column: frame.columnNumber ?? 0, function: frame.functionName ?? "" }
  : null);

/** `BUTTON id='b' class='x y'`, as the trace names a node. */
export function nodeFromName(name: string, limit: number): TimelineNode {
  const cut = (value: string | undefined) => (value ? value.slice(0, limit) : null);
  const tag = name.split(" ", 1)[0]!;
  return {
    tag: cut(tag.startsWith("#") ? tag : tag.toLowerCase())!,
    id: cut(/ id='(.*?)'(?= class='|$)/.exec(name)?.[1]),
    classes: cut(/ class='(.*)'$/.exec(name)?.[1]),
    role: null,
  };
}

const REASONS: [RegExp, string][] = [
  [/inserted into tree|^Added to layout/i, "inserted"],
  [/^Removed from layout/i, "removed"],
  [/text/i, "text"],
  [/style (declaration|attribute)|inline css/i, "style"],
];

/** What one invalidation event says changed, or `null` for a consequence (a `:focus` style, a rule's match). */
function changeType(data: { changedAttribute?: string; changedClass?: string; changedId?: string; changedPseudo?: string; reason?: string }) {
  if (data.changedAttribute) return { type: "attribute", attribute: data.changedAttribute };
  if (data.changedClass) return { type: "attribute", attribute: "class" };
  if (data.changedId) return { type: "attribute", attribute: "id" };
  if (data.changedPseudo) return { type: "state", attribute: data.changedPseudo };
  const found = REASONS.find(([pattern]) => pattern.test(data.reason ?? ""));
  return found ? { type: found[1] } : null;
}

function readDispatch(event: TraceEvent, trace: Trace) {
  const data = event.args?.data ?? {};
  trace.dispatches.push({ ...spanOf(event), type: data.type, key: data.key, code: data.code, stack: placeOf(data.stackTrace?.[0]) });
}

function readCall(event: TraceEvent, trace: Trace) {
  const data = event.args?.data ?? {};
  const place = placeOf(data)!;
  // Our own script has no URL and names its functions for this (`page-script.ts`).
  const ours = !place.url && place.function.startsWith("a11yTimeline");
  trace.calls.push({ ...spanOf(event), scriptId: String(data.scriptId), place, ours });
}

function readTask(event: TraceEvent, trace: Trace) {
  trace.tasks.push({ ...spanOf(event), kind: event.name === "TimerFire" ? "timer" : "frame" });
}

function readReport(event: TraceEvent, trace: Trace, token: string) {
  const message = String(event.args?.data?.message ?? "");
  if (!message.startsWith(token)) return;
  try {
    trace.reports.push({ at: event.ts, thread: `${event.pid}/${event.tid}`, said: JSON.parse(message.slice(token.length)) });
  } catch { /* cut short by the trace: no report */ }
}

function readChange(event: TraceEvent, trace: Trace, limit: number) {
  const data = event.args?.data ?? {};
  const change = event.name === "ScrollLayer" ? { type: "scrolled" } : changeType(data);
  if (!change || typeof data.nodeName !== "string") return;
  trace.changes.push({
    at: event.ts, thread: `${event.pid}/${event.tid}`, nodeId: data.nodeId, node: nodeFromName(data.nodeName, limit),
    stack: placeOf(data.stackTrace?.[0]), ...change,
  });
}

export type Finder<T> = (at: number, thread: string | null, skip?: T) => T | null;

/** One thread's spans, sorted, each with the span around it: the spans of a thread nest, as its stack did. */
function nested<T extends Span>(spans: T[]) {
  const sorted = spans.sort((a, b) => a.from - b.from || b.to - a.to);
  const parents: number[] = [];
  const open: number[] = [];
  sorted.forEach((span, index) => {
    while (open.length && sorted[open[open.length - 1]!]!.to < span.from) open.pop();
    parents.push(open[open.length - 1] ?? -1);
    open.push(index);
  });
  return (at: number, skip?: T): T | null => {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sorted[middle]!.from <= at) low = middle + 1; else high = middle;
    }
    let index = low - 1;
    while (index >= 0 && (sorted[index]!.to < at || sorted[index] === skip)) index = parents[index]!;
    return index >= 0 ? sorted[index]! : null;
  };
}

/** Finds the innermost of `spans` around a moment, on one thread or (`null`) on any: the one that began last. */
export function finder<T extends Span>(spans: readonly T[]): Finder<T> {
  const byThread = new Map<string, T[]>();
  for (const span of spans) {
    const own = byThread.get(span.thread);
    if (own) own.push(span); else byThread.set(span.thread, [span]);
  }
  const threads = new Map([...byThread].map(([thread, own]) => [thread, nested(own)]));
  return (at, thread, skip) => {
    if (thread !== null) return threads.get(thread)?.(at, skip) ?? null;
    let best: T | null = null;
    for (const find of threads.values()) {
      const found = find(at, skip);
      if (found && (!best || found.from > best.from)) best = found;
    }
    return best;
  };
}

export function readTrace(events: readonly TraceEvent[], token: string, limit: number): Trace {
  const trace: Trace = { dispatches: [], calls: [], tasks: [], changes: [], reports: [] };
  const readers: Record<string, (event: TraceEvent) => void> = {
    EventDispatch: (event) => readDispatch(event, trace),
    FunctionCall: (event) => readCall(event, trace),
    TimerFire: (event) => readTask(event, trace),
    FireAnimationFrame: (event) => readTask(event, trace),
    TimeStamp: (event) => readReport(event, trace, token),
  };
  for (const event of [...events].sort((a, b) => a.ts - b.ts)) {
    if (CHANGE_EVENTS.has(event.name)) readChange(event, trace, limit);
    else readers[event.name]?.(event);
  }
  return trace;
}
