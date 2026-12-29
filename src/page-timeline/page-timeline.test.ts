/**
 * The page timeline without a browser (A11-1138): the request's refusals, the join and the clock on recorded events, the
 * bounds' count, a recorder that cannot start or read, and the log line.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join as join_ } from "node:path";
import { rs } from "@rstest/core";
import { bounded } from "./bounds.ts";
import type { Open } from "./devtools.ts";
import { join } from "./join.ts";
import { pageTimelineLogLine } from "./assemble.ts";
import { createPageTimeline, pageTimelineFor } from "./recorder.ts";
import type { Entry, PageTimeline } from "./record.ts";
import { pageTimelineOptionFor } from "./request.ts";
import { finder, nodeFromName, readTrace, type TraceEvent } from "./trace.ts";

const TOKEN = "token:";
const at = (name: string, ts: number, dur: number, data: object): TraceEvent => ({ name, ph: "X", ts, dur, pid: 1, tid: 1, args: { data } });
const report = (ts: number, said: object) => at("TimeStamp", ts, 0, { message: TOKEN + JSON.stringify(said) });
const call = (ts: number, dur: number, functionName: string, url: string) =>
  at("FunctionCall", ts, dur, { scriptId: url ? "4" : "3", url, lineNumber: 7, columnNumber: 3, functionName });

/** A Tab whose one-time listener focuses a button, with our own listener before it. */
const PRESS: TraceEvent[] = [
  at("EventDispatch", 1_000_000, 900, { type: "keydown", key: "Tab", code: "Tab" }),
  call(1_000_010, 100, "a11yTimelineRecord", ""),
  report(1_000_020, { report: "event", id: "a:1", type: "keydown", trusted: true, node: { tag: "body" } }),
  call(1_000_200, 600, "onTab", "http://page/x.js"),
  at("EventDispatch", 1_000_300, 100, { type: "focusin", stackTrace: [{ url: "http://page/x.js", lineNumber: 9, columnNumber: 2, functionName: "onTab" }] }),
  report(1_000_320, { report: "event", id: "a:2", type: "focusin", trusted: true, node: { tag: "button" } }),
  report(1_000_950, { report: "prevented", id: "a:1", prevented: true }),
];

test("pageTimeline is off unless true, and refused when not a boolean or beside auth", () => {
  assert.deepEqual(pageTimelineOptionFor({}), {});
  assert.deepEqual(pageTimelineOptionFor({ pageTimeline: false, auth: {} }), {});
  assert.deepEqual(pageTimelineOptionFor({ pageTimeline: true }), { pageTimeline: true });
  assert.throws(() => pageTimelineOptionFor({ pageTimeline: "yes" }), /true or false/);
  assert.throws(() => pageTimelineOptionFor({ pageTimeline: null }), /true or false/);
  assert.throws(() => pageTimelineOptionFor({ pageTimeline: true, auth: {} }), /cannot be combined with auth/);
});

test("with the option off there is no recorder, so nothing can call the browser", () => {
  let opened = 0;
  const open: Open = async () => { opened += 1; throw new Error("opened"); };
  const dependencies = { port: 1, mark: () => undefined, open };
  assert.equal(pageTimelineFor({}, dependencies), null);
  assert.equal(pageTimelineFor({ pageTimeline: false }, dependencies), null);
  assert.equal(opened, 0);
  assert.ok(pageTimelineFor({ pageTimeline: true }, dependencies));
});

test("the join: the report inside an event names its node, and each entry's cause is what it happened inside", () => {
  const { entries } = join({
    trace: readTrace(PRESS, TOKEN, 80), media: [],
    listeners: [{ scriptId: "4", lineNumber: 6, columnNumber: 2, type: "keydown", once: true }],
  });
  assert.deepEqual(entries.map((e) => [e.kind, e.type, e.node?.tag, e.cause, e.by]), [
    ["key", "keydown", "body", null, "browser"],
    ["listener", "keydown", "body", 0, "page"],
    ["focus", "focusin", "button", 1, "page"],
  ]);
  assert.equal(entries[0]!.defaultPrevented, true);
  assert.equal(entries[1]!.once, true);
  assert.equal(entries[2]!.place?.line, 9);
});

test("a listener the lists disagree about, or did not name, has once: null", () => {
  const listed = { scriptId: "4", lineNumber: 6, columnNumber: 2, type: "keydown" };
  const onceOf = (listeners: Parameters<typeof join>[0]["listeners"]) =>
    join({ trace: readTrace(PRESS, TOKEN, 80), media: [], listeners }).entries[1]!.once;
  assert.equal(onceOf([]), null);
  assert.equal(onceOf([{ ...listed, once: true }, { ...listed, once: false }]), null);
  assert.equal(onceOf([{ ...listed, once: false }]), false);
});

test("a report without the capture's token is not ours: a page's own console.timeStamp is not read", () => {
  assert.deepEqual(readTrace([at("TimeStamp", 1, 0, { message: "other:{}" })], TOKEN, 80).reports, []);
});

test("a pointer event where the mouse already was is the browser's after a scroll, sent before the scroll event", () => {
  const pointer = (ts: number, type: string, x: number) => report(ts, { report: "event", id: `p:${ts}`, type, trusted: true, node: { tag: "div" }, x, y: 1 });
  const { entries } = join({
    trace: readTrace([
      pointer(10, "pointermove", 5), pointer(20, "pointerout", 5), pointer(30, "pointerover", 5),
      report(40, { report: "event", id: "s", type: "scroll", trusted: true, node: { tag: "#document" }, x: 0, y: 9 }),
      pointer(50, "pointerover", 8), pointer(60, "pointermove", 8), pointer(70, "pointerover", 8),
    ], TOKEN, 80), media: [], listeners: [],
  });
  assert.deepEqual(entries.filter((e) => e.kind === "pointer").map((e) => e.afterScroll ?? false), [false, true, true, false, false, false]);
});

test("a node is named from the trace with its id and classes, each cut", () => {
  assert.deepEqual(nodeFromName("BUTTON id='b' class='x y'", 80), { tag: "button", id: "b", classes: "x y", role: null });
  assert.deepEqual(nodeFromName("#text", 80), { tag: "#text", id: null, classes: null, role: null });
  assert.equal(nodeFromName(`DIV class='${"c".repeat(200)}'`, 80).classes?.length, 80);
});

test("the innermost span around a moment, across nesting and siblings", () => {
  const span = (from: number, to: number, thread = "a") => ({ from, to, thread });
  const outer = span(0, 100);
  const first = span(10, 20);
  const second = span(30, 40);
  const find = finder([second, outer, first]);
  assert.equal(find(15, "a"), first);
  assert.equal(find(25, "a"), outer);
  assert.equal(find(35, "a", second), outer);
  assert.equal(find(101, "a"), null);
  assert.equal(find(15, "b"), null);
  assert.equal(find(15, null), first);
});

test("the bounds keep keys, focus, media and listeners first and count the rest by kind", () => {
  const entry = (kind: Entry["kind"], atEpochMs: number, cause: number | null = null): Entry => ({ kind, atEpochMs, node: null, cause });
  const { entries, dropped } = bounded(
    [entry("change", 1), entry("key", 2), entry("change", 3, 1), entry("listener", 4, 0)],
    { entries: 3, bytes: 10_000 },
  );
  assert.deepEqual(entries.map((e) => [e.kind, e.cause]), [["change", null], ["key", null], ["listener", 0]]);
  assert.deepEqual(dropped, { entries: { change: 1 }, bytes: {} });
});

/** A DevTools session that answers as a browser would, and ends the trace with `events`. */
function fakeBrowser({ events = [] as TraceEvent[], lost = false, fails = "", silent = "" } = {}) {
  let looks = 0;
  let token = "";
  // The recorder's own token starts every report, so the recorded ones are given it.
  const stamped = () => events.map((event) => (event.name === "TimeStamp"
    ? { ...event, args: { data: { message: token + event.args.data.message.slice(TOKEN.length) } } } : event));
  const open: Open = async (_port, onEvent) => ({
    close: () => undefined,
    send: async (method, params) => {
      if (method === "Page.addScriptToEvaluateOnNewDocument") token = /a11y-page-timeline:[^"]*:/.exec((params as { source: string }).source)![0];
      if (method === fails) throw new Error(`no ${method}`);
      if (method === silent) return new Promise(() => undefined);
      // The trace's clock reads 2 s and then 3 s while the worker's reads 10 002 000 and 10 003 004: 4 ms of drift.
      if (method === "Performance.getMetrics") return { metrics: [{ name: "Timestamp", value: [2, 3][looks++] }] };
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "f" } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
      if (method === "Runtime.evaluate") return { result: { objectId: "o" } };
      if (method === "DOM.getDocument") return { root: { nodeType: 9, nodeName: "#document", backendNodeId: 1 } };
      if (method === "DOMDebugger.getEventListeners") return { listeners: [] };
      if (method === "Tracing.end") {
        onEvent("Tracing.dataCollected", { value: stamped() });
        onEvent("Tracing.tracingComplete", { dataLossOccurred: lost });
      }
      return {};
    },
  });
  return open;
}

async function recorded(open: Open) {
  const marks: (PageTimeline & { event: string })[] = [];
  const clock = [10_000_000, 10_001_000];
  let time = 0;
  const now = () => { time = clock.shift() ?? time; return time; };
  const recorder = createPageTimeline({ port: 1, open, now, mark: (event, info) => marks.push({ event, ...info } as never) });
  await recorder.beforeNavigation();
  await recorder.finish();
  await recorder.finish();
  assert.equal(marks.length, 1, "the mark is written once");
  return marks[0]!;
}

test("trace time becomes epoch time by the offset the browser's clock gave, and the record says it is for measuring", async () => {
  const marks: (PageTimeline & { event: string })[] = [];
  let worker = 10_002_000;
  const open = fakeBrowser({ events: [report(2_500_000, { report: "inView", node: { tag: "p" } })] });
  const recorder = createPageTimeline({ port: 1, open, now: () => worker, mark: (event, info) => marks.push({ event, ...info } as never) });
  await recorder.beforeNavigation();
  worker = 10_003_004;
  await recorder.finish();
  const found = marks[0]!;
  assert.equal(found.event, "pageTimeline");
  assert.equal(found.measuringOnly, true);
  assert.deepEqual(found.clock, { startOffsetMs: 10_000_000, endOffsetMs: 10_000_004, driftMs: 4 });
  assert.equal(found.entries[0]!.atEpochMs, 10_002_502, "2 500 ms of trace time, and the share of the 4 ms drift by then: half");
  assert.equal(found.dropped.lostFromEpochMs, null);
  assert.ok(found.unseen.length > 0);
});

test("a full trace buffer is said as the time from which events are missing", async () => {
  const found = await recorded(fakeBrowser({ events: [report(2_500_000, { report: "inView", node: null })], lost: true }));
  assert.equal(found.dropped.lostFromEpochMs, Math.round(2_500 + found.clock.startOffsetMs!));
});

test("a recorder that cannot start or read throws nothing: the mark says why and keeps what it has", async () => {
  const unopened = await recorded(async () => { throw new Error("no page target"); });
  assert.equal(unopened.error, "no page target");
  assert.deepEqual(unopened.entries, []);
  assert.equal((await recorded(fakeBrowser({ fails: "Tracing.start" }))).error, "no Tracing.start");
  const half = await recorded(fakeBrowser({ fails: "CSS.createStyleSheet" }));
  assert.equal(half.error, null, "a frame with no document yet is not a failure");
  const unread = await recorded(fakeBrowser({ fails: "Tracing.end" }));
  assert.equal(unread.error, "no Tracing.end");
});

test("the log line holds numbers only: no entry, node or address", () => {
  const diagnostics = [{
    event: "pageTimeline", entries: [{ kind: "key", node: { id: "MARKER" }, place: { url: "http://secret/" } }],
    dropped: { entries: { change: 2 }, bytes: { pointer: 1 } }, cost: { startMs: 5, listMs: 6, readMs: 7 },
  }];
  assert.equal(pageTimelineLogLine(diagnostics), "pageTimeline: 1 entries, 3 dropped, 18 ms");
  assert.equal(pageTimelineLogLine([{ event: "done" }]), null);
});

test("a pointer event far in time from any scroll is not the browser's after one", () => {
  const pointer = (ts: number, type: string) => report(ts, { report: "event", id: `p:${ts}`, type, trusted: true, node: { tag: "div" }, x: 5, y: 1 });
  const { entries } = join({
    trace: readTrace([
      pointer(10, "pointermove"), pointer(20, "pointerover"),
      report(5_000_000, { report: "event", id: "s", type: "scroll", trusted: true, node: { tag: "#document" }, x: 0, y: 9 }),
    ], TOKEN, 80), media: [], listeners: [],
  });
  assert.equal(entries.find((e) => e.type === "pointerover")!.afterScroll, undefined);
});

test("a media action that two elements' events could answer is given neither's node", () => {
  const played = (ts: number, id: string) => report(ts, { report: "event", id, type: "play", trusted: true, node: { tag: "video", id }, clock: 0 });
  const of = (events: TraceEvent[]) => join({ trace: readTrace(events, TOKEN, 80), media: [{ at: 100, action: "play" }], listeners: [] }).entries;
  assert.equal(of([played(200, "a")])[0]!.node?.id, "a");
  assert.deepEqual(of([played(200, "a"), played(300, "b")]).map((e) => e.node?.id ?? null), [null, "a", "b"]);
});

test("a browser that never answers holds the start and the end of a capture for a bounded time", async () => {
  for (const [silent, said] of [["Tracing.start", /did not start/], ["Tracing.end", /the trace did not end/]] as const) {
    const marks: (PageTimeline & { event: string })[] = [];
    const recorder = createPageTimeline({ port: 1, open: fakeBrowser({ silent }), mark: (event, info) => marks.push({ event, ...info } as never) });
    rs.useFakeTimers();
    try {
      const whole = recorder.beforeNavigation().then(() => recorder.finish());
      await rs.advanceTimersByTimeAsync(60_000);
      await whole;
    } finally {
      rs.useRealTimers();
    }
    assert.match(marks[0]!.error!, said, silent);
  }
});

test("a node's parts are cut in the record, and a lost trace with no clock reading gives no time", async () => {
  const long = "x".repeat(200);
  const change = at("LayoutInvalidationTracking", 2_400_000, 0, { nodeName: `DIV id='${long}'`, nodeId: 1, reason: "Added to layout", stackTrace: [{ url: "u", lineNumber: 1, columnNumber: 1 }] });
  const found = await recorded(fakeBrowser({ events: [change] }));
  assert.equal(found.entries[0]!.node?.id?.length, 80);
  const unread = await recorded(fakeBrowser({ events: [change], lost: true, fails: "Performance.getMetrics" }));
  assert.equal(unread.dropped.lostFromEpochMs, null);
});

test("the server reads the field with the request and logs the one line after a capture", () => {
  const server = readFileSync(join_(import.meta.dirname, "..", "server.ts"), "utf8");
  assert.match(server, /\.\.\.pageTimelineOptionFor\(parsed\)/);
  assert.match(server, /const timeline = pageTimelineLogLine\(result\.diagnostics\);\s+if \(timeline\) log\(` {2}\$\{timeline\}`\);/);
});
