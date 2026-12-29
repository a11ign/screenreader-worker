/**
 * The three sources made one list (A11-1138): the trace, the `Media` domain and the listener lists. Pure.
 *
 * An event's report sits inside the trace event it is about, so the join is containment, not a guess from order. Each
 * entry's `cause` is the entry whose span it happened inside.
 */
import type { By, Entry, Place, TimelineNode } from "./record.ts";
import { finder, type Call, type Change, type Dispatch, type Finder, type Report, type Span, type Task, type Trace } from "./trace.ts";

/** A `play`, `pause` or `seek` of the `Media` domain, on the trace's clock, in microseconds. */
export type MediaAction = { at: number; action: "play" | "pause" | "seek" };
/** One listener as `DOMDebugger.getEventListeners` lists it, lines and columns counted from 0. */
export type Listed = { scriptId: string; lineNumber: number; columnNumber: number; type: string; once: boolean };

export type Sources = { trace: Trace; media: MediaAction[]; listeners: Listed[] };

type Draft = { at: number; span: Span | null; thread: string | null; entry: Omit<Entry, "atEpochMs" | "cause"> };

export type Joined = {
  /** In order of time, `atEpochMs` still the trace's microseconds. */
  entries: Entry[];
  quiet: { timers: number; frames: number };
  notWatched: number;
};

const LISTENED = /^(key|focus|blur|pointer|mouse|touch|scroll|wheel|click$|dblclick$|contextmenu$|input$|beforeinput$)/;
const KEY_EVENTS = new Set(["keydown", "keyup"]);
const FOCUS_EVENTS = new Set(["focusin", "focusout"]);
const PRESSES = new Set(["pointerdown", "pointerup", "click"]);
const BOUNDARIES = new Set(["pointerover", "pointerout"]);
const MEDIA_REPORT = { play: "play", pause: "pause", seek: "seeking" } as const;
/** How far a media element's own event may be from the `Media` domain's action, in microseconds. */
const MEDIA_EARLY_US = 2_000;
const MEDIA_LATE_US = 1_000_000;
/** Two elements' events this near each other could both be one action's. */
const MEDIA_SAME_US = 50_000;
/** How near a scroll a pointer event the browser made for it is, in microseconds. */
const SCROLL_NEAR_US = 200_000;

const byScript = (place: Place | null): By => (!place ? "browser" : place.url ? "page" : "worker");

function eventEntry(report: Report, dispatch: Dispatch | null): Draft {
  const { type, node, trusted, x, y, leftForNothing } = report.said;
  const base = { node: node as TimelineNode, type: type as string, isTrusted: trusted as boolean };
  const at = dispatch?.from ?? report.at;
  const draft = (entry: Draft["entry"]): Draft => ({ at, span: dispatch, thread: report.thread, entry });
  if (KEY_EVENTS.has(type)) {
    return draft({ kind: "key", ...base, key: dispatch?.key, code: dispatch?.code, defaultPrevented: null, by: trusted ? "browser" : "page" });
  }
  if (FOCUS_EVENTS.has(type)) {
    const place = dispatch?.stack ?? null;
    return draft({ kind: "focus", ...base, ...(leftForNothing ? { node: null } : {}), by: byScript(place), place });
  }
  if (type === "scroll") return draft({ kind: "scroll", ...base, x, y });
  // A script's `click()` runs listeners the trace does not name, so the click itself says where it was made.
  if (type === "click") {
    const place = dispatch?.stack ?? null;
    return draft({ kind: "pointer", ...base, by: byScript(place), place });
  }
  return draft({ kind: "pointer", ...base, x, y });
}

/** The dispatches of each type, to find the one a report was made inside. */
function dispatchesByType(dispatches: readonly Dispatch[]) {
  const byType = new Map<string, Finder<Dispatch>>();
  for (const type of new Set(dispatches.map((dispatch) => dispatch.type))) {
    byType.set(type, finder(dispatches.filter((dispatch) => dispatch.type === type)));
  }
  return (report: Report) => byType.get(report.said.type)?.(report.at, report.thread) ?? null;
}

/** The entry of each event the isolated world reported, and the dispatch each belongs to. */
function eventDrafts(trace: Trace) {
  const around = dispatchesByType(trace.dispatches);
  const drafts: Draft[] = [];
  const ofDispatch = new Map<Dispatch, Draft>();
  const keys = new Map<string, Draft>();
  const mediaReports: Report[] = [];
  const notWatched = new Map<string, number>();
  const event = (report: Report) => {
    const dispatch = around(report);
    const draft = eventEntry(report, dispatch);
    drafts.push(draft);
    if (dispatch) ofDispatch.set(dispatch, draft);
    keys.set(report.said.id, draft);
  };
  const readers: Record<string, (report: Report) => void> = {
    prevented: ({ said }) => {
      const key = keys.get(said.id);
      if (key) key.entry.defaultPrevented = said.prevented;
    },
    notWatched: ({ said }) => notWatched.set(said.scope, Math.max(said.count, notWatched.get(said.scope) ?? 0)),
    inView: ({ at, thread, said }) => drafts.push({ at, span: null, thread, entry: { kind: "inView", node: said.node } }),
    event: (report) => (["play", "pause", "seeking"].includes(report.said.type) ? mediaReports.push(report) : event(report)),
  };
  for (const report of trace.reports) readers[report.said.report]?.(report);
  return { drafts, ofDispatch, mediaReports, notWatched: [...notWatched.values()].reduce((sum, count) => sum + count, 0) };
}

/** `once` of the listener a call ran, or `null` when no list named it or the lists disagree. */
function onceLookup(listeners: readonly Listed[]) {
  const seen = new Map<string, boolean | null>();
  for (const { scriptId, lineNumber, columnNumber, type, once } of listeners) {
    const id = `${scriptId}:${lineNumber + 1}:${columnNumber + 1}:${type}`;
    seen.set(id, seen.has(id) && seen.get(id) !== once ? null : once);
  }
  return ({ scriptId, place }: Call, type: string) => seen.get(`${scriptId}:${place.line}:${place.column}:${type}`) ?? null;
}

function listenerDrafts(trace: Trace, listeners: readonly Listed[], ofDispatch: Map<Dispatch, Draft>): Draft[] {
  const once = onceLookup(listeners);
  const dispatchAround = finder(trace.dispatches);
  const taskAround = finder(trace.tasks);
  return trace.calls.flatMap((call) => {
    if (call.ours) return [];
    const dispatch = dispatchAround(call.from, call.thread);
    if (!dispatch || !LISTENED.test(dispatch.type)) return [];
    // A timer or a frame inside the dispatch ran this call, not the dispatch.
    const task = taskAround(call.from, call.thread);
    if (task && task.from >= dispatch.from) return [];
    return [{
      at: call.from, span: call, thread: call.thread,
      entry: {
        kind: "listener" as const, node: ofDispatch.get(dispatch)?.entry.node ?? null, type: dispatch.type,
        place: call.place, once: once(call, dispatch.type), by: byScript(call.place),
      },
    }];
  });
}

/** Each timer and animation frame, with the place of the first of the page's calls in it. */
function taskDrafts(trace: Trace): { task: Task; draft: Draft }[] {
  const taskAround = finder(trace.tasks);
  const first = new Map<Task, Call>();
  for (const call of trace.calls) {
    const task = call.ours ? null : taskAround(call.from, call.thread);
    if (task && !first.has(task)) first.set(task, call);
  }
  return trace.tasks.map((task) => {
    const place = first.get(task)?.place ?? null;
    return { task, draft: { at: task.from, span: task, thread: task.thread, entry: { kind: task.kind, node: null, place, by: byScript(place) } } };
  });
}

/** The script running around a moment: `null` when the browser did it on its own. */
type Running = Finder<Call>;

/** `by` is absent when there is no trace to say who asked. Only the page's main thread can have asked: not a worker's. */
function mediaDraft(running: Running, mainThread: string | null, { at, action }: MediaAction, report: Report | undefined): Draft {
  const thread = report?.thread ?? mainThread;
  const call = thread === null ? null : running(at, thread);
  return {
    at, span: null, thread,
    entry: {
      kind: "media", type: action, node: report?.said.node ?? null, clock: report?.said.clock ?? null,
      place: call?.place ?? null, ...(mainThread === null ? {} : { by: byScript(call?.place ?? null) }),
    },
  };
}

/** The first of the candidates, unless another element's is about as near. */
function nearestOfOne(candidates: readonly Report[]): Report | undefined {
  const [first, ...others] = [...candidates].sort((a, b) => a.at - b.at);
  const node = JSON.stringify(first?.said.node);
  return others.some((other) => other.at - first!.at <= MEDIA_SAME_US && JSON.stringify(other.said.node) !== node) ? undefined : first;
}

/**
 * Each `Media` action with the element's own event after it; an event no action claims is an entry of its own. `Media`
 * names no element, so where events of two elements are about equally near an action, it is given neither.
 */
function mediaDrafts(running: Running, mainThread: string | null, media: readonly MediaAction[], reports: readonly Report[]): Draft[] {
  const unclaimed = new Set(reports);
  const drafts = [...media].sort((a, b) => a.at - b.at).map((action) => {
    const candidates = [...unclaimed].filter((candidate) => candidate.said.type === MEDIA_REPORT[action.action]
      && candidate.at >= action.at - MEDIA_EARLY_US && candidate.at <= action.at + MEDIA_LATE_US);
    const report = nearestOfOne(candidates);
    if (report) unclaimed.delete(report);
    return mediaDraft(running, mainThread, action, report);
  });
  const alone = [...unclaimed].map((report): Draft => ({
    at: report.at, span: null, thread: report.thread,
    entry: { kind: "media", type: report.said.type === "seeking" ? "seek" : report.said.type, node: report.said.node, clock: report.said.clock },
  }));
  return [...drafts, ...alone];
}

/** A change a script made, or one made while a script ran; the parser's and the browser's own are left out. */
function changeDrafts(trace: Trace, running: Running): { change: Change; draft: Draft }[] {
  return trace.changes.flatMap((change) => {
    const call = running(change.at, change.thread);
    const place = change.stack ?? call?.place ?? null;
    if (!place) return [];
    const entry = { kind: "change" as const, node: change.node, type: change.type, attribute: change.attribute, place, by: byScript(place) };
    return [{ change, draft: { at: change.at, span: null, thread: change.thread, entry } }];
  });
}

/**
 * The pointer events the browser made after a scroll: an `over` or `out` where the mouse already was, with no move and no
 * press between it and a scroll near in time. Chromium sends them BEFORE the `scroll` event, so both sides are looked at.
 */
function markAfterScroll(entries: Entry[]) {
  let mouse: string | null = null;
  let stayed: Entry[] = [];
  let scrolls: number[] = [];
  const inputCame = () => {
    for (const entry of stayed) if (scrolls.some((at) => Math.abs(at - entry.atEpochMs) <= SCROLL_NEAR_US)) entry.afterScroll = true;
    stayed = [];
    scrolls = [];
  };
  for (const entry of entries) {
    if (entry.kind === "scroll") scrolls.push(entry.atEpochMs);
    if (entry.kind !== "pointer" || entry.x === undefined) continue;
    const here = `${entry.x},${entry.y}`;
    if (PRESSES.has(entry.type!) || (entry.type === "pointermove" && here !== mouse)) {
      inputCame();
      mouse = here;
    } else if (BOUNDARIES.has(entry.type!) && (mouse === null || here === mouse)) {
      stayed.push(entry);
    }
  }
  inputCame();
}

/** Drafts in order of time, each with the index of the entry around it. */
function inOrder(drafts: Draft[]): { entries: Entry[]; indexOf: Map<Draft, number> } {
  const sorted = [...drafts].sort((a, b) => a.at - b.at);
  const containers = sorted.flatMap((draft) => (draft.span ? [{ from: draft.span.from, to: draft.span.to, thread: draft.span.thread, draft }] : []));
  const indexOf = new Map(sorted.map((draft, index) => [draft, index]));
  const containerOf = new Map(containers.map((container) => [container.draft, container]));
  const aroundAt = finder(containers);
  const entries = sorted.map((draft): Entry => {
    const around = aroundAt(draft.at, draft.thread, containerOf.get(draft));
    return { ...draft.entry, atEpochMs: draft.at, cause: around ? indexOf.get(around.draft)! : null };
  });
  return { entries, indexOf };
}

/** The same node changed the same way inside one cause is said once. */
function withoutRepeats(entries: Entry[], nodeIdOf: Map<number, number>, keep: (entry: Entry, index: number) => boolean): Entry[] {
  const seen = new Set<string>();
  const newIndex = new Map<number, number>();
  const kept: Entry[] = [];
  entries.forEach((entry, index) => {
    const nodeId = nodeIdOf.get(index);
    const id = nodeId === undefined ? null : `${entry.cause}|${nodeId}|${entry.type}|${entry.attribute ?? ""}`;
    if (!keep(entry, index) || (id !== null && seen.has(id))) return;
    if (id !== null) seen.add(id);
    newIndex.set(index, kept.length);
    kept.push(entry);
  });
  return kept.map((entry) => ({ ...entry, cause: entry.cause === null ? null : newIndex.get(entry.cause) ?? null }));
}

export function join({ trace, media, listeners }: Sources): Joined {
  const events = eventDrafts(trace);
  const tasks = taskDrafts(trace);
  const running = finder(trace.calls.filter((call) => !call.ours));
  const changes = changeDrafts(trace, running);
  const mainThread = trace.reports[0]?.thread ?? trace.dispatches[0]?.thread ?? trace.calls[0]?.thread ?? null;
  const drafts = [
    ...events.drafts, ...listenerDrafts(trace, listeners, events.ofDispatch), ...tasks.map(({ draft }) => draft),
    ...mediaDrafts(running, mainThread, media, events.mediaReports), ...changes.map(({ draft }) => draft),
  ];
  const { entries, indexOf } = inOrder(drafts);
  const nodeIdOf = new Map(changes.map(({ change, draft }) => [indexOf.get(draft)!, change.nodeId]));
  // A timer or frame that is no entry's cause changed nothing: it is counted, not listed.
  const causes = new Set(entries.map((entry) => entry.cause));
  const quiet = { timers: 0, frames: 0 };
  const kept = withoutRepeats(entries, nodeIdOf, (entry, index) => {
    if ((entry.kind !== "timer" && entry.kind !== "frame") || causes.has(index)) return true;
    quiet[entry.kind === "timer" ? "timers" : "frames"] += 1;
    return false;
  });
  markAfterScroll(kept);
  return { entries: kept, quiet, notWatched: events.notWatched };
}
