import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { type Context,createContext, runInContext } from "node:vm";

import { test } from "@rstest/core";

import { faked, gateOver } from "./held-loads-harness.ts";
import type { End, Question, Spent, Waiting } from "./held-loads-harness.types.ts";
import { createHeldRecord, createPageClock, HELD_BINDING, OPENING_CEILING_MS, OPENING_MS, REPEATS_HELD } from "./held-timers.ts";
import { PAGE_KEY, pageClockSource } from "./page-clock.ts";

const documentOpened = () => ({ method: "Runtime.bindingCalled", params: { name: HELD_BINDING, executionContextId: 7, payload: JSON.stringify({ kind: "document" }) } });

test("with nothing open the clock goes; a load holds it, and its end says to look again, once", faked(async () => {
  const held = gateOver();
  assert.equal(held.ask(), "go");
  held.sent({ requestId: "a" });
  assert.equal(held.ask(), undefined);
  await held.pass(100);
  held.finished("a");
  assert.deepEqual(held.answers.slice(1), ["1.2 again"]);
  assert.equal(held.ask(), "go");
  assert.equal(held.gate.waitedMs(), 100);
}));

test("a load that ended since the last question is looked at again, by each document for itself", faked(async () => {
  const held = gateOver();
  held.sent({ requestId: "a" });
  held.finished("a");
  assert.equal(held.ask({ contextId: 1 }), "again");
  assert.equal(held.ask({ contextId: 2 }), "again");
  assert.equal(held.ask({ contextId: 1 }), "go");
}));

/** A load of `type` alone holds the question a fresh gate is asked. */
function assertHolds(type: string) {
  const held = gateOver();
  held.sent({ requestId: "a", type });
  assert.equal(held.ask(), undefined, type);
  held.gate.closingReport();
}

test("each kind of load holds the clock; one with no end or one the page is not told of does not", faked(async () => {
  for (const type of ["Document", "Script", "Stylesheet", "Image", "Font", "TextTrack", "XHR", "Fetch", "Other"]) assertHolds(type);
  const held = gateOver();
  for (const type of ["EventSource", "WebSocket", "Media", "Ping", "Prefetch", "Preflight", "CSPViolationReport", "Manifest"]) held.sent({ requestId: type, type });
  held.event("Network.webSocketCreated", { requestId: "w" });
  assert.equal(held.ask(), "go");
  assert.deepEqual(held.gate.closingReport().endless, { EventSource: 1, WebSocket: 2 });
}));

const navigatedTo = (frame: object): End["end"] => (event) => event("Page.frameNavigated", { frame });

const ENDS: End[] = [
  { name: "failed", end: (event) => event("Network.loadingFailed", { requestId: "a" }) },
  { name: "removed frame", frameId: "child", end: (event) => event("Page.frameDetached", { frameId: "child", reason: "remove" }) },
  { name: "204", type: "Document", end: (event) => event("Page.frameStoppedLoading", { frameId: "top" }) },
  { name: "target gone", sessionId: "s", end: (event) => event("Target.detachedFromTarget", { sessionId: "s" }) },
  { name: "top replaced", frameId: "child", end: navigatedTo({ id: "top", loaderId: "L2" }) },
  { name: "frame replaced", frameId: "child", end: navigatedTo({ id: "child", parentId: "top", loaderId: "L2" }) },
  { name: "worker script finished on another session", end: (event) => event("Network.loadingFinished", { requestId: "a" }, "worker") },
];

function assertEnds({ name, end, type, frameId, sessionId }: End) {
  const held = gateOver();
  held.sent({ requestId: "a", type, frameId, sessionId });
  assert.equal(held.ask(), undefined, name);
  end(held.event);
  assert.deepEqual(held.answers, ["1.1 again"], name);
}

test("a failed load, a removed frame, a 204 navigation, a target that went and a replaced document each end their loads", faked(async () => {
  for (const ending of ENDS) assertEnds(ending);
}));

test("what does not end a load: a frame swapped out, another frame's navigation, a stopped frame's script, the new document's own", faked(async () => {
  const held = gateOver();
  held.sent({ requestId: "a", type: "Script", frameId: "child" });
  assert.equal(held.ask(), undefined);
  held.event("Page.frameDetached", { frameId: "child", reason: "swap" });
  held.event("Page.frameNavigated", { frame: { id: "other", parentId: "top", loaderId: "L2" } });
  held.event("Page.frameStoppedLoading", { frameId: "child" });
  held.event("Page.frameNavigated", { frame: { id: "top", loaderId: "L1" } });
  assert.deepEqual(held.answers, []);
  held.gate.closingReport();
}));

test("a fetch holds until its response, then only while the page reads; a worker's and an XHR until their end", faked(async () => {
  const held = gateOver();
  held.sent({ requestId: "a", type: "Fetch" });
  assert.equal(held.ask(), undefined);
  held.event("Network.responseReceived", { requestId: "a" });
  assert.deepEqual(held.answers, ["1.1 again"]);
  assert.equal(held.ask(), "go", "nobody reads the body");
  assert.equal(held.ask({ isReading: true }), undefined, "now it is read");
  held.finished("a");
  assert.equal(held.answers.at(-1), "1.3 again");
  assertHeldPastResponse("XHR");
  assertHeldPastResponse("Fetch", "worker");
}));

/** A response of this `type` on this `sessionId` does not end its load. */
function assertHeldPastResponse(type: string, sessionId?: string) {
  const held = gateOver();
  held.sent({ requestId: "b", type, sessionId });
  held.event("Network.responseReceived", { requestId: "b" }, sessionId);
  assert.equal(held.ask(), undefined, type);
  held.gate.closingReport();
}

test("a body read long after its response has the whole limit from the read, and a document that went reads no more", faked(async () => {
  const held = gateOver();
  held.sent({ requestId: "a", type: "Fetch" });
  held.event("Network.responseReceived", { requestId: "a" });
  await held.pass(5000);
  assert.equal(held.ask(), "again");
  assert.equal(held.ask({ isReading: true }), undefined);
  assert.equal(held.gate.closingReport().givenUp.count, 0);
  held.event("Runtime.executionContextDestroyed", { executionContextId: 1 });
  assert.equal(held.ask({ contextId: 2 }), "again", "what has ended, to a document that had not asked");
  assert.equal(held.ask({ contextId: 2 }), "go");
}));

test("media holds the clock while the document names it, and a document that goes takes its media", faked(async () => {
  const held = gateOver();
  assert.equal(held.ask({ media: [{ id: 1, url: "http://p/a.wav" }] }), undefined);
  assert.equal(held.ask(), "again", "it no longer names it");
  assert.equal(held.ask({ media: [{ id: 2, url: "http://p/b.wav" }] }), undefined);
  held.event("Runtime.executionContextsCleared", {});
  assert.equal(held.ask({ contextId: 2 }), "again");
  assert.equal(held.ask({ contextId: 2 }), "go");
}));

test("a load open for the limit is given up and named without its query; that address or element is not waited for again", faked(async () => {
  const held = gateOver();
  held.sent({ requestId: "poll", type: "Fetch", url: "http://p/poll?token=1" });
  const media = [{ id: 1, url: "data:audio/wav;base64,AAAA" }];
  await held.pass(600);
  assert.equal(held.ask({ media }), undefined);
  await held.pass(400);
  assert.deepEqual(held.answers, ["1.1 again"], "the fetch has had its limit");
  assert.equal(held.ask({ media }), undefined, "the media has 600 ms to go");
  await held.pass(600);
  assert.deepEqual(held.answers, ["1.1 again", "1.2 go"], "given up with the clock's limit used up too");
  assert.equal(held.ask({ media }), "go");
  assert.deepEqual(held.gate.closingReport(), {
    waitedMs: 1000,
    givenUp: { count: 2, first: [{ type: "Fetch", origin: "http://p", path: "/poll", openMs: 1000 }, { type: "Media", origin: "data:", path: "", openMs: 1000 }] },
    endless: {},
  });
}));

test("a whole preparation or input waits the limit at most, whatever is still open, and the next one waits anew", faked(async () => {
  const held = gateOver();
  held.sent({ requestId: "a" });
  assert.equal(held.ask(), undefined);
  await held.pass(700);
  held.finished("a");
  held.sent({ requestId: "b" });
  assert.equal(held.ask(), undefined);
  await held.pass(300);
  assert.equal(held.answers.at(-1), "1.2 go", "b, open 300 ms, is given up with the limit used up");
  assert.deepEqual(held.gate.closingReport().givenUp.first.map((one) => one.openMs), [300]);
  held.gate.begin();
  held.sent({ requestId: "c" });
  assert.equal(held.ask(), undefined);
  await held.pass(999);
  assert.equal(held.answers.length, 2);
  held.gate.closingReport();
}));

test("the limit is for all the time the clock stands: loads that keep ending spend it too, and then nothing more is waited for", faked(async () => {
  const held = gateOver();
  held.sent({ requestId: "a" });
  assert.equal(held.ask(), undefined);
  await held.pass(600);
  held.finished("a");
  assert.equal(held.answers.at(-1), "1.1 again");
  await held.pass(500);
  held.sent({ requestId: "b" });
  assert.equal(held.ask(), "go", "1100 ms at one page time, most of it between loads");
  held.sent({ requestId: "c" });
  assert.equal(held.ask(), "go");
  held.gate.begin();
  held.sent({ requestId: "d" });
  assert.equal(held.ask(), undefined, "the next input has the whole limit");
  held.gate.closingReport();
}));

test("a report the page makes up under the binding's name is ignored, not thrown", () => {
  const asked: unknown[] = [];
  const record = createHeldRecord({ ask: (_contextId, question) => { asked.push(question); }, input: () => {}, activated: () => {}, loaded: () => {} });
  record.handle(documentOpened());
  for (const payload of ['{"kind":"ask"', '{"kind":"ask"}', '{"kind":"ask","media":7}']) {
    record.handle({ method: "Runtime.bindingCalled", params: { name: HELD_BINDING, executionContextId: 7, payload } });
  }
  record.handle({ method: "Runtime.bindingCalled", params: { name: HELD_BINDING, executionContextId: 7, payload: '{"kind":"ask","seq":1,"media":[null]}' } });
  assert.equal(asked.length, 1);
});

/** One load of one address, `id`, asked about of the gate `held`, ended, and the clock let go on. */
function oneTurn(held: ReturnType<typeof gateOver>, id: string) {
  held.sent({ requestId: id, type: "Fetch", url: `http://p/poll?n=${id}` });
  assert.equal(held.ask(), undefined, id);
  held.finished(id);
  assert.equal(held.ask(), "go");
}

const idsUpTo = (count: number) => Array.from({ length: count }, (_, index) => String(index + 1));

test("an address asked for over and over while the clock moves holds it every time", faked(async () => {
  const held = gateOver();
  const ids = idsUpTo(REPEATS_HELD + 2);
  for (const id of ids) oneTurn(held, id);
}));

test("asked for over the limit at one page time it stops holding the clock, and holds again once it has moved", faked(async () => {
  const held = gateOver();
  const poll = (id: string) => held.sent({ requestId: id, type: "XHR", url: `http://p/poll?n=${id}` });
  for (const id of idsUpTo(REPEATS_HELD)) poll(id);
  for (const id of idsUpTo(REPEATS_HELD)) held.finished(id);
  poll("over");
  assert.equal(held.ask(), "again");
  assert.equal(held.ask(), "go", "the eleventh is open, and holds nothing");
  poll("after");
  assert.equal(held.ask(), undefined, "counted from the last move");
  held.gate.closingReport();
}));

test("a redirected request stays the one load, open since its first address", faked(async () => {
  const held = gateOver();
  held.sent({ requestId: "a", type: "Script" });
  await held.pass(400);
  held.sent({ requestId: "a", type: "Script", url: "http://p/moved" });
  assert.equal(held.ask(), undefined);
  await held.pass(600);
  assert.deepEqual(held.gate.closingReport().givenUp.first, [{ type: "Script", origin: "http://p", path: "/moved", openMs: 1000 }]);
}));

const AT_REST = { ceiling: false, movedMs: 100, spunMs: 0, waiting: { intervals: 0, chains: 0, frameLoops: 0, timeouts: 0, delays: [] } };

/** A clock over one document whose every move takes 1000 ms, all but 10 ms of it waiting for a load. */
function clockThatWaits() {
  const spent: Spent = { now: 0, waited: 0, ceilings: [] };
  const record = createHeldRecord();
  record.handle(documentOpened());
  const clock = createPageClock({
    record, now: () => spent.now, sleep: async () => {}, flush: async () => {},
    gate: { begin: () => {}, waitedMs: () => spent.waited },
    evaluate: async (expression) => waitingMove(spent, expression),
  });
  return { clock, record, spent };
}

function waitingMove(spent: Spent, expression: string) {
  const asked = /advance\(\d+, (\d+)/.exec(expression);
  if (!asked) return undefined;
  spent.ceilings.push(Number(asked[1]));
  Object.assign(spent, { now: spent.now + 1000, waited: spent.waited + 990 });
  return AT_REST;
}

test("real time spent waiting for loads is not the opening being slow", async () => {
  const { clock, record, spent } = clockThatWaits();
  await clock.openingMove(OPENING_MS, async () => {});
  assert.deepEqual([spent.ceilings.length, spent.ceilings.at(-1)], [OPENING_MS / 100, OPENING_CEILING_MS - 190]);
  await clock.startWatching();
  const verdict = await clock.finish(record.documents());
  assert.equal(verdict.void, false);
});

/** What `pageClockSource` needs of a hidden window: no frames, and tasks of a channel. */
const HIDDEN_WINDOW = `
  globalThis.Document = class { get hidden() { return true; } };
  globalThis.Event = class { get timeStamp() { return 0; } };
  globalThis.document = Object.assign(new Document(), { getAnimations: () => [] });
  globalThis.EventTarget = class { addEventListener(type, listener) { this.listener = listener; } dispatchEvent() { this.listener(); } };
  globalThis.MessageChannel = class {
    constructor() { this.port1 = { addEventListener() {}, start() {} }; this.port2 = { postMessage: () => later(() => this.port1.onmessage?.()) }; }
  };
`;

/** A page whose first question waits 10 s of real time, and meanwhile asks for a zero delay. */
function pageThatWaits() {
  const seen: Waiting = { real: 0, asks: 0, ran: [] };
  const page = createContext({ hidden: true, later: setImmediate, seen: seen.ran, setTimeout: () => 0, addEventListener: () => {} });
  Object.assign(page, {
    [HELD_BINDING]: (payload: string) => answerFirstLate(page, seen, JSON.parse(payload)),
    location: { origin: "http://p", pathname: "/" },
    performance: { now: () => seen.real, timeOrigin: 0, getEntriesByType: () => [], getEntriesByName: () => [] },
  });
  runInContext(HIDDEN_WINDOW, page);
  runInContext(pageClockSource("2026-01-01T00:00:00Z"), page);
  return { page, ran: seen.ran };
}

function answerFirstLate(page: Context, seen: Waiting, { kind, seq }: Question) {
  if (kind !== "ask") return;
  Object.assign(seen, { asks: seen.asks + 1 });
  if (seen.asks > 1) return void page[PAGE_KEY].word(seq, "go");
  Object.assign(seen, { real: seen.real + 10_000 });
  runInContext("setTimeout(() => seen.push('zero'), 0)", page);
}

test("in the page, time at the gate does not count towards the move's ceiling, and a zero delay asked then runs", async () => {
  const { page, ran } = pageThatWaits();
  runInContext("setTimeout(() => seen.push('later'), 50)", page);
  const result = await page[PAGE_KEY].advance(100, 2000, false);
  assert.deepEqual([result.ceiling, ran], [false, ["zero", "later"]]);
});

/** Imports `module` as the guest does: it runs `src` with Node's own type stripping, which refuses syntax the test runner compiles. */
const importInPlainNode = (module: string) =>
  execFileSync(process.execPath, ["--input-type=module", "-e", `await import("./src/${module}")`], { stdio: "pipe" });

test("the worker's own Node can load the hold and the page's clock", () => {
  assert.doesNotThrow(() => importInPlainNode("held-timers.ts"));
  assert.doesNotThrow(() => importInPlainNode("page-clock-session.ts"));
});
