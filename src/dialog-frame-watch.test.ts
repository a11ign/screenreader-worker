// A11-867: which of the dialogs the frames report count as open, and what a watch that cannot be had says. No browser.
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { DIALOG_EVENT_LIMIT, dialogEventsFromWatch, PAGE_CLOCK_EXPRESSION, type DialogWatchEntry } from "./dialog-watch.ts";
import { withRealTimers } from "./held-timers.ts";
import { createFrameDialogs, joinFrameReports, startDialogFrameWatch } from "./dialog-frame-watch.ts";

const dialog = (atEpochMs: number) => ({ role: "dialog", name: "Offer", modal: true, atEpochMs, trigger: "key", entered: false }) as const;
const read = (dialogs: ReturnType<typeof createFrameDialogs>) => dialogs.entries().map((e) => [e.kind, e.atEpochMs, e.trigger, e.focusMovedIn]);

test("a dialog in a frame is open only while its frame and every frame above it is shown", () => {
  const dialogs = createFrameDialogs();
  dialogs.attach("outer", "top");
  dialogs.attach("inner", "outer");
  dialogs.shown("outer", false, 5);
  dialogs.shown("inner", true, 6);
  dialogs.opened("inner", 0, dialog(10));
  assert.deepEqual(read(dialogs), []);
  dialogs.shown("outer", true, 20);
  dialogs.shown("inner", false, 30);
  assert.deepEqual(read(dialogs), [["opened", 20, "unknown", false], ["closed", 30, "unknown", false]]);
});

test("a dialog seen before its frame is known to be shown keeps its own time and trigger", () => {
  const dialogs = createFrameDialogs();
  dialogs.attach("frame", "top");
  dialogs.opened("frame", 0, dialog(10));
  assert.deepEqual(read(dialogs), []);
  dialogs.shown("frame", true, 90);
  dialogs.entered("frame", 0);
  dialogs.closed("frame", 0, { atEpochMs: 100, trigger: "scroll" });
  assert.deepEqual(read(dialogs), [["opened", 10, "key", true], ["closed", 100, "scroll", true]]);
});

test("a frame that navigates or is removed closes its dialogs and those of the frames in it", () => {
  const dialogs = createFrameDialogs();
  for (const [id, parent] of [["a", "top"], ["b", "a"], ["c", "top"]]) {
    dialogs.attach(id, parent);
    dialogs.shown(id, true, 1);
  }
  dialogs.opened("b", 0, dialog(10));
  dialogs.opened("c", 0, dialog(11));
  dialogs.documentGone("a", 20);
  dialogs.remove("c", 30);
  assert.deepEqual(read(dialogs).map(([kind, at]) => [kind, at]), [["opened", 10], ["opened", 11], ["closed", 20], ["closed", 30]]);
});

test("the log of all frames together stops at 500 entries", () => {
  const dialogs = createFrameDialogs();
  dialogs.attach("frame", "top");
  dialogs.shown("frame", true, 1);
  for (let id = 0; id < 600; id += 1) dialogs.opened("frame", id, dialog(id));
  assert.equal(dialogs.entries().length, 500);
});

test("frame entries past the event limit never push out one of the top document's", () => {
  const entry = (atEpochMs: number, name: string, inFrame?: true): DialogWatchEntry =>
    ({ kind: "opened", id: atEpochMs, role: "dialog", name, modal: true, atEpochMs, trigger: "unknown", focusMovedIn: false, ...(inFrame ? { inFrame } : {}) });
  const inFrames = Array.from({ length: 60 }, (_, at) => entry(at, "Ad", true));
  const { events, dropped } = dialogEventsFromWatch([...inFrames, entry(100, "Top")], null, 0);
  assert.equal(events!.length, DIALOG_EVENT_LIMIT);
  assert.equal(events!.at(-1)!.name, "Top");
  assert.equal(dropped, 11);
});

test("a session that cannot be opened is a watch with no entries that says why", async () => {
  const watch = await startDialogFrameWatch(() => { throw new Error("no browser"); });
  assert.deepEqual(await watch.stop(), { entries: [], report: { watched: 0, failed: 0, error: "no browser" } });
});

test("no frame watch at all is null, not zero frames", () => {
  assert.equal(joinFrameReports([undefined, null]), null);
});

// A11-1016: the DevTools events of a page, sent in the order a test chooses. "top" is the page; a frame's other process is "child".
/* eslint-disable @typescript-eslint/no-explicit-any -- CDP messages are untyped JSON */
type Tree = { frame: { id: string }; childFrames?: Tree[] };
type FakeOptions = {
  childTree?: Tree; refuse?: (method: string, params: any) => string | undefined; dropped?: () => boolean;
  /** What a document's clock reads when asked; with none, or `undefined`, the page gives no time. */
  clock?: (contextId: number) => number | undefined | Promise<number | undefined>;
};
async function fakePage({ childTree, refuse, dropped = () => false, clock }: FakeOptions = {}) {
  let handler: (method: string, params: any, sessionId?: string) => void = () => {};
  const sent: { method: string; params: any }[] = [];
  const watch = await startDialogFrameWatch(() => ({
    async send(method, params, sessionId) {
      sent.push({ method, params });
      const refused = refuse?.(method, params);
      if (refused) throw new Error(refused);
      if (method === "Page.getFrameTree") return { frameTree: (sessionId && childTree) || { frame: { id: sessionId ? "frame" : "top" } } };
      if (method === "DOM.resolveNode") return { object: { objectId: "element" } };
      if (clock && params.expression === withRealTimers(PAGE_CLOCK_EXPRESSION)) return { result: { value: await clock(params.contextId as number) } };
      return {};
    },
    onEvent: (on) => { handler = on; },
    dropped,
    close: () => {},
  }));
  const emit = (method: string, params: object, sessionId?: string) => handler(method, params, sessionId);
  const report = (contextId: number, message: object, sessionId?: string) =>
    emit("Runtime.bindingCalled", { name: "__a11yFrameDialog", payload: JSON.stringify(message), executionContextId: contextId }, sessionId);
  const page = {
    emit, report, sent, watch,
    /** How often each document's clock was asked, by its context. */
    asked: () => sent.filter((call) => call.params.expression === withRealTimers(PAGE_CLOCK_EXPRESSION)).map((call) => call.params.contextId as number),
    attached: (frameId: string, parentFrameId = "top") => emit("Page.frameAttached", { frameId, parentFrameId }),
    document: (frameId: string, contextId: number, sessionId?: string) =>
      emit("Runtime.executionContextCreated", { context: { id: contextId, auxData: { isDefault: true, frameId } } }, sessionId),
    shown: (frameId: string, contextId: number, shown = true, sessionId?: string) => report(contextId, { kind: "shown", frameId, shown }, sessionId),
    dialog: (contextId: number, sessionId?: string, kind = "opened") =>
      report(contextId, { kind, id: 0, role: "dialog", name: "Offer", modal: true, atEpochMs: 10, sentAtMs: 10, trigger: "key" }, sessionId),
    async stop() {
      const { entries, report: frames } = await watch.stop();
      return { opened: entries.filter((e) => e.kind === "opened").length, failed: frames.failed, error: frames.error };
    },
  };
  page.document("top", 1);
  return page;
}
/** A frame in the page's own process, its document announced. */
async function fakeFrame(options?: Parameters<typeof fakePage>[0]) {
  const page = await fakePage(options);
  page.attached("frame");
  page.document("frame", 2);
  return page;
}

const attachedToNewProcess = { sessionId: "child", targetInfo: { type: "iframe", targetId: "frame", parentFrameId: "top" } };
const swap = { frameId: "frame", reason: "swap" };

for (const order of ["before", "after"]) {
  test(`a swap ${order} the new process's document leaves that document watched`, async () => {
    const page = await fakeFrame();
    if (order === "before") page.emit("Page.frameDetached", swap);
    page.emit("Target.attachedToTarget", attachedToNewProcess);
    page.document("frame", 3, "child");
    if (order === "after") page.emit("Page.frameDetached", swap);
    page.shown("frame", 1);
    page.dialog(3, "child");
    assert.deepEqual(await page.stop(), { opened: 1, failed: 0, error: null });
  });
}

test("a swap closes the old process's document when the new one has not announced itself", async () => {
  const page = await fakeFrame();
  page.shown("frame", 1);
  page.dialog(2);
  page.emit("Page.frameDetached", swap);
  page.dialog(2);
  const { opened, failed } = await page.stop();
  assert.deepEqual([opened, failed], [1, 2], "the old document is forgotten: its report is unknown, and no document is watched");
});

type Page = Awaited<ReturnType<typeof fakeFrame>>;
const tree = (...childFrames: Tree[]) => ({ frame: { id: "frame" }, childFrames });
/** The ways the new process lists a frame inside the moved one: how, its tree, what lists it, and the inner frame's session. */
const LISTINGS: [string, Tree | undefined, (page: Page) => void, string][] = [
  ["in its frame tree", tree({ frame: { id: "inner" } }), () => {}, "child"],
  ["deep in its frame tree", tree({ frame: { id: "mid" }, childFrames: [{ frame: { id: "inner" } }] }), (page) => page.document("mid", 5, "child"), "child"],
  ["as attached", undefined, (page) => page.emit("Page.frameAttached", { frameId: "inner", parentFrameId: "frame" }, "child"), "child"],
  ["as a target of its own", undefined,
    (page) => page.emit("Target.attachedToTarget", { sessionId: "grand", targetInfo: { type: "iframe", targetId: "inner", parentFrameId: "frame" } }, "child"), "grand"],
  ["after the page had listed it", tree({ frame: { id: "inner" } }), () => {}, "child"],
];
for (const [how, childTree, list, innerSession] of LISTINGS) {
  test(`a late swap keeps a frame the new process listed ${how}`, async () => {
    const page = await fakeFrame({ childTree });
    if (how === "after the page had listed it") page.attached("inner", "frame");
    page.emit("Target.attachedToTarget", attachedToNewProcess);
    await new Promise((resolve) => setImmediate(resolve)); // the child's frame tree is read before its documents are announced
    list(page);
    page.document("frame", 3, "child");
    page.document("inner", 4, innerSession);
    page.emit("Page.frameDetached", swap);
    page.shown("frame", 1);
    if (how === "deep in its frame tree") page.shown("mid", 3, true, "child");
    page.shown("inner", how === "deep in its frame tree" ? 5 : 3, true, "child");
    page.dialog(4, innerSession);
    assert.deepEqual(await page.stop(), { opened: 1, failed: 0, error: null });
  });
}

test("a new document in the same process takes the frames of the old one with it", async () => {
  const page = await fakeFrame();
  page.attached("old", "frame");
  page.document("old", 5);
  page.shown("frame", 1);
  page.document("frame", 3);
  assert.equal((await page.stop()).failed, 0);
});

test("a move to another process takes the frames of the old process's document with it", async () => {
  const page = await fakeFrame();
  page.attached("old", "frame");
  page.document("old", 5);
  page.shown("frame", 1);
  page.shown("old", 2);
  page.dialog(5);
  page.emit("Target.attachedToTarget", attachedToNewProcess);
  page.document("frame", 3, "child");
  const { opened, failed } = await page.stop();
  assert.deepEqual([opened, failed], [1, 0], "the old inner frame is closed, not left unwatched");
});

const NOT_WATCHED = "a frame's document was not watched to the end";
const NEVER_SHOWN = "a frame was never known to be shown";
const UNKNOWN = "a dialog was reported by a document that was not watched";

test("a frame with no document at the stop is a failure", async () => {
  const page = await fakePage();
  page.attached("frame");
  assert.deepEqual(await page.stop(), { opened: 0, failed: 1, error: NOT_WATCHED });
});

test("an install that was refused as gone, in a frame still there, is a failure", async () => {
  const page = await fakeFrame({ refuse: (method) => (method === "Runtime.evaluate" ? "Cannot find context with specified id" : undefined) });
  assert.deepEqual(await page.stop(), { opened: 0, failed: 1, error: NOT_WATCHED });
});

test("a frame never said to be shown or hidden is a failure", async () => {
  const page = await fakeFrame();
  page.dialog(2);
  assert.deepEqual(await page.stop(), { opened: 0, failed: 1, error: NEVER_SHOWN });
});

test("a hidden frame with a dialog is not a failure", async () => {
  const page = await fakeFrame();
  page.shown("frame", 1, false);
  page.dialog(2);
  assert.deepEqual(await page.stop(), { opened: 0, failed: 0, error: null });
});

test("an outer and an inner frame that are both unwatched count as two", async () => {
  const page = await fakePage();
  page.attached("frame");
  page.attached("inner", "frame");
  assert.equal((await page.stop()).failed, 2);
});

for (const [method, what] of [["Runtime.evaluate", "install"], ["DOM.getFrameOwner", "visibility watch"]]) {
  test(`a frame whose ${what} failed counts once`, async () => {
    const page = await fakeFrame({ refuse: (sent, params) => (sent === method && (params.contextId ?? 2) === 2 ? "boom" : undefined) });
    const { failed, error } = await page.stop();
    assert.deepEqual([failed, error], [1, "boom"]);
  });
}

// Each of these frames is healthy again, or gone, by the stop: only the moment the dialog went can report the loss.
const GOES: [string, (page: Awaited<ReturnType<typeof fakeFrame>>) => void][] = [
  ["its document navigates", (page) => { page.emit("Runtime.executionContextDestroyed", { executionContextId: 2 }); page.document("frame", 3); page.shown("frame", 1); }],
  ["its frame is removed", (page) => page.emit("Page.frameDetached", { frameId: "frame", reason: "remove" })],
  ["the page closes it", (page) => { page.dialog(2, undefined, "closed"); page.shown("frame", 1); }],
];
for (const [how, goes] of GOES) {
  test(`a dialog never counted as open, because its frame was never known to be shown, is a failure when ${how}`, async () => {
    const page = await fakeFrame();
    page.dialog(2);
    goes(page);
    assert.deepEqual(await page.stop(), { opened: 0, failed: 1, error: NEVER_SHOWN });
  });

  test(`a dialog seen hidden is not a failure when ${how}`, async () => {
    const page = await fakeFrame();
    page.shown("frame", 1, false);
    page.dialog(2);
    goes(page);
    assert.equal((await page.stop()).failed, 0);
  });
}

test("a dialog reported by a document the watch does not know is a failure, once for each document", async () => {
  const page = await fakePage();
  page.dialog(9, "child");
  page.dialog(9, "child");
  assert.deepEqual(await page.stop(), { opened: 0, failed: 1, error: UNKNOWN });
});

test("a dialog reported for a frame that is no longer listed is a failure", async () => {
  const page = await fakeFrame();
  page.emit("Page.frameDetached", { frameId: "frame", reason: "remove" });
  page.document("frame", 2);
  page.dialog(2);
  assert.deepEqual(await page.stop(), { opened: 0, failed: 1, error: UNKNOWN });
});

test("a report that is no dialog, or that names the top document, is not a failure", async () => {
  const page = await fakePage();
  page.dialog(1);
  page.report(9, { kind: "opened" });
  page.report(9, { kind: "shown", frameId: "frame", shown: true });
  page.dialog(9, undefined, "closed");
  assert.equal((await page.stop()).failed, 0);
});

test("a dropped session says only that it dropped", async () => {
  const page = await fakePage({ dropped: () => true });
  page.attached("frame");
  assert.deepEqual(await page.stop(), { opened: 0, failed: 0, error: "the DevTools session dropped, so frames were not watched throughout" });
});

test("a refused visibility watch of a frame that has gone is not a failure", async () => {
  const page = await fakeFrame({ refuse: (method) => (method === "DOM.getFrameOwner" ? "boom" : undefined) });
  page.emit("Page.frameDetached", { frameId: "frame", reason: "remove" });
  assert.equal((await page.stop()).failed, 0);
});

test("a refused install in a document that has been replaced is not a failure", async () => {
  const page = await fakeFrame({ refuse: (method, params) => (method === "Runtime.evaluate" && params.contextId === 2 ? "boom" : undefined) });
  page.document("frame", 3);
  page.shown("frame", 1);
  assert.equal((await page.stop()).failed, 0);
});

test("a dialog in an inner frame not known to be shown is a failure once the hidden outer frame is shown", async () => {
  const page = await fakeFrame();
  page.attached("inner", "frame");
  page.document("inner", 3);
  page.shown("frame", 1, false);
  page.dialog(3);
  page.shown("frame", 1);
  page.dialog(3, undefined, "closed");
  page.shown("inner", 2);
  assert.deepEqual(await page.stop(), { opened: 0, failed: 1, error: NEVER_SHOWN });
});

test("a deep frame listed by another process goes when the frame holding it moves to the page's process", async () => {
  const page = await fakeFrame({ childTree: { frame: { id: "frame" }, childFrames: [{ frame: { id: "mid" }, childFrames: [{ frame: { id: "inner" } }] }] } });
  page.emit("Target.attachedToTarget", attachedToNewProcess);
  await new Promise((resolve) => setImmediate(resolve));
  page.document("frame", 3, "child");
  page.document("mid", 5, "child");
  page.shown("frame", 1);
  page.shown("mid", 3, true, "child");
  page.document("mid", 7);
  assert.equal((await page.stop()).failed, 0);
});

// A11-1140: a change is placed by the page's own time of it, not by when its report arrived.
const LATE_MS = 300;
const HOUR_MS = 3_600_000;
/** A page's clock that runs `behindMs` behind the worker's, and the page's time of something that happened `agoMs` ago. */
const clockBehind = (behindMs: number) => () => Date.now() - behindMs;
const pageTime = (behindMs: number, agoMs: number) => Date.now() - behindMs - agoMs;
const dialogSent = (page: Page, contextId: number, atPageMs: number, { kind = "opened", id = 0 } = {}) =>
  page.report(contextId, { kind, id, role: "dialog", name: "Offer", modal: true, atEpochMs: atPageMs, sentAtMs: atPageMs, trigger: "key" });
/** The top document's word on the frame "frame". */
const shownSent = (page: Page, shown: boolean, atPageMs: number | undefined) =>
  page.report(1, { kind: "shown", frameId: "frame", shown, atEpochMs: atPageMs });
/** Each entry's kind and how long before the report it is dated, to the nearest 100 ms. */
async function datedAgo(page: Page, sinceMs: number) {
  const { entries } = await page.watch.stop();
  return entries.map((entry) => [entry.kind, Math.round((sinceMs - entry.atEpochMs) / 100) * 100 + 0]);
}
/** A frame whose `shown` report, undated, has been sent: what follows is about the dialog's own report. */
async function shownFrame(options: FakeOptions) {
  const page = await fakeFrame(options);
  page.shown("frame", 1);
  return page;
}

for (const kind of ["opened", "closed"]) {
  test(`a dialog's "${kind}" report that arrives late is dated by the page's time`, async () => {
    const page = await shownFrame({ clock: clockBehind(HOUR_MS) });
    if (kind === "closed") dialogSent(page, 2, pageTime(HOUR_MS, 2 * LATE_MS));
    const sinceMs = Date.now();
    dialogSent(page, 2, pageTime(HOUR_MS, LATE_MS), { kind });
    assert.deepEqual((await datedAgo(page, sinceMs)).at(-1), [kind, LATE_MS]);
  });
}

test("a late report that a frame was shown, or hidden, is dated by the parent's clock", async () => {
  // The parent is the top document, context 1. The frame's own clock is another one and gives the wrong time here.
  const page = await fakeFrame({ clock: (contextId) => Date.now() - (contextId === 1 ? HOUR_MS : 0) });
  shownSent(page, false, undefined);
  dialogSent(page, 2, Date.now());
  const sinceMs = Date.now();
  shownSent(page, true, pageTime(HOUR_MS, 2 * LATE_MS));
  shownSent(page, false, pageTime(HOUR_MS, LATE_MS));
  assert.deepEqual(await datedAgo(page, sinceMs), [["opened", 2 * LATE_MS], ["closed", LATE_MS]]);
});

test("two documents whose clocks are an hour apart are each placed by their own offset", async () => {
  const page = await fakeFrame({ clock: (contextId) => Date.now() - contextId * HOUR_MS });
  page.attached("other");
  page.document("other", 3);
  page.shown("frame", 1);
  page.shown("other", 1);
  const sinceMs = Date.now();
  dialogSent(page, 2, pageTime(2 * HOUR_MS, 2 * LATE_MS));
  dialogSent(page, 3, pageTime(3 * HOUR_MS, LATE_MS));
  assert.deepEqual(await datedAgo(page, sinceMs), [["opened", 2 * LATE_MS], ["opened", LATE_MS]]);
});

const NO_ANSWER: [string, FakeOptions["clock"]][] = [
  ["gives no time", () => undefined],
  ["refuses", () => Promise.reject(new Error("boom"))],
];
for (const [how, clock] of NO_ANSWER) {
  test(`a clock that ${how} leaves the reports at their arrival, and is not a failure`, async () => {
    const page = await fakeFrame({ clock });
    dialogSent(page, 2, 10);
    const sinceMs = Date.now();
    shownSent(page, true, 10);
    dialogSent(page, 2, 10, { id: 1 });
    const { entries, report } = await page.watch.stop();
    assert.deepEqual([report.failed, report.error], [0, null]);
    assert.equal(entries.length, 2);
    for (const entry of entries) assert.ok(entry.atEpochMs >= sinceMs - 50, `dated ${sinceMs - entry.atEpochMs} ms before its arrival`);
  });
}

test("a `shown` report with no time of its own is dated by its arrival, and asks no clock", async () => {
  const page = await fakeFrame({ clock: clockBehind(HOUR_MS) });
  const sinceMs = Date.now();
  shownSent(page, true, undefined);
  assert.deepEqual(page.asked(), []);
  dialogSent(page, 2, pageTime(HOUR_MS, 0));
  assert.deepEqual(await datedAgo(page, sinceMs), [["opened", 0]]);
});

test("a clock that would date a report after its arrival does not: the arrival wins", async () => {
  const page = await shownFrame({ clock: clockBehind(HOUR_MS) });
  const sinceMs = Date.now();
  dialogSent(page, 2, pageTime(HOUR_MS, -10 * LATE_MS));
  assert.deepEqual(await datedAgo(page, sinceMs), [["opened", 0]]);
});

test("a dialog is never dated closed before it opened, though two documents' offsets differ", async () => {
  const page = await fakeFrame({ clock: (contextId) => (contextId === 2 ? clockBehind(HOUR_MS)() : undefined) });
  dialogSent(page, 2, pageTime(HOUR_MS, 0));
  shownSent(page, true, 10); // the parent gives no offset, so the opening keeps its arrival's time
  dialogSent(page, 2, pageTime(HOUR_MS, LATE_MS), { kind: "closed" });
  const { entries } = await page.watch.stop();
  assert.deepEqual(entries.map((e) => e.kind), ["opened", "closed"]);
  assert.equal(entries[1].atEpochMs, entries[0].atEpochMs);
});

test("a document's clock is asked five times at its first report and not again, and a silent document's not at all", async () => {
  const page = await shownFrame({ clock: clockBehind(HOUR_MS) });
  page.attached("silent");
  page.document("silent", 3);
  for (let id = 0; id < 3; id += 1) dialogSent(page, 2, pageTime(HOUR_MS, 0), { id });
  await page.watch.stop();
  assert.deepEqual(page.asked(), [2, 2, 2, 2, 2]);
});

test("the collect waits for a clock that is still being asked", async () => {
  const slowly = () => new Promise<number>((resolve) => setTimeout(() => resolve(Date.now() - HOUR_MS), 20));
  const page = await shownFrame({ clock: slowly });
  const sinceMs = Date.now();
  dialogSent(page, 2, pageTime(HOUR_MS, LATE_MS));
  assert.deepEqual(await datedAgo(page, sinceMs), [["opened", LATE_MS]]);
});

test("a clock that never answers holds the collect to its limit and no longer, and is not an error", { timeout: 10_000 }, async () => {
  const page = await shownFrame({ clock: () => new Promise<number>(() => {}) });
  dialogSent(page, 2, 10);
  const { entries, report } = await page.watch.stop();
  assert.deepEqual([entries.length, report.failed, report.error], [1, 0, null]);
});

/** A clock that answers once the test lets it. */
function heldClock() {
  let answer: (ms: number) => void = () => {};
  return { clock: () => new Promise<number>((resolve) => { answer = resolve; }), answer: () => answer(1) };
}
const turn = () => new Promise((resolve) => setImmediate(resolve));

test("no clock is asked once the watch has stopped", { timeout: 10_000 }, async () => {
  const held = heldClock();
  const page = await shownFrame({ clock: held.clock });
  dialogSent(page, 2, 10);
  await page.watch.stop(); // gives up on the first answer at its limit
  held.answer();
  await turn();
  assert.deepEqual(page.asked(), [2]);
});

test("no clock is asked once the session has dropped", async () => {
  const held = heldClock();
  let dropped = false;
  const page = await shownFrame({ clock: held.clock, dropped: () => dropped });
  dialogSent(page, 2, 10);
  dropped = true;
  held.answer();
  await turn();
  assert.deepEqual(page.asked(), [2]);
});

test("a watch that could not be started asks no further clock", async () => {
  let asks = 0;
  let handler: (method: string, params: any) => void = () => {};
  let release: (ms: number) => void = () => {};
  const emit = (method: string, params: object) => handler(method, params);
  const watch = await startDialogFrameWatch(() => ({
    async send(method, params) {
      if (params.expression === withRealTimers(PAGE_CLOCK_EXPRESSION)) {
        asks += 1;
        return new Promise((resolve) => { release = (ms) => resolve({ result: { value: ms } }); });
      }
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "top" } } };
      if (method !== "Page.enable") return {};
      emit("Runtime.executionContextCreated", { context: { id: 1, auxData: { isDefault: true, frameId: "top" } } });
      emit("Runtime.bindingCalled", { name: "__a11yFrameDialog", executionContextId: 1,
        payload: JSON.stringify({ kind: "opened", id: 0, role: "dialog", name: "Offer", modal: true, atEpochMs: 1, sentAtMs: 1, trigger: "key" }) });
      throw new Error("no page");
    },
    onEvent: (on) => { handler = on; },
    dropped: () => false,
    close: () => {},
  }));
  release(1);
  await turn();
  assert.equal((await watch.stop()).report.error, "no page");
  assert.equal(asks, 1);
});

test("what the page does while the collect waits for a clock is not logged or counted", async () => {
  let answer: () => void = () => {};
  const page = await shownFrame({ clock: () => new Promise<number>((resolve) => { answer = () => resolve(Date.now()); }) });
  dialogSent(page, 2, Date.now());
  const stopping = page.watch.stop();
  await new Promise((resolve) => setTimeout(resolve, 20)); // the frames have answered: only the clock is waited for
  page.emit("Page.frameDetached", { frameId: "frame", reason: "remove" });
  page.attached("late");
  dialogSent(page, 2, Date.now(), { id: 1 });
  answer();
  const { entries, report } = await stopping;
  assert.deepEqual([entries.map((e) => e.kind), report.failed, report.error], [["opened"], 0, null]);
});

for (const [where, holder] of [["its frame", "frame"], ["a frame above its own", "outer"]]) {
  test(`a late report does not date a dialog before ${where} was revealed`, async () => {
    const page = await fakePage({ clock: clockBehind(HOUR_MS) });
    const frames = holder === "outer" ? ["outer", "frame"] : ["frame"];
    frames.forEach((frameId, index) => {
      page.attached(frameId, index === 0 ? "top" : frames[index - 1]);
      page.document(frameId, frameId === "frame" ? 2 : 3);
    });
    const parentOfHolder = 1;
    if (holder === "outer") page.report(3, { kind: "shown", frameId: "frame", shown: true });
    page.report(parentOfHolder, { kind: "shown", frameId: holder, shown: false });
    const sinceMs = Date.now();
    page.report(parentOfHolder, { kind: "shown", frameId: holder, shown: true, atEpochMs: pageTime(HOUR_MS, LATE_MS) });
    dialogSent(page, 2, pageTime(HOUR_MS, 2 * LATE_MS)); // there before the reveal, and reported after it
    assert.deepEqual(await datedAgo(page, sinceMs), [["opened", LATE_MS]]);
  });
}

test("the first word that a frame is shown does not move a dialog that was there before it", async () => {
  const page = await fakeFrame({ clock: clockBehind(HOUR_MS) });
  const sinceMs = Date.now();
  dialogSent(page, 2, pageTime(HOUR_MS, 2 * LATE_MS));
  shownSent(page, true, pageTime(HOUR_MS, LATE_MS));
  assert.deepEqual(await datedAgo(page, sinceMs), [["opened", 2 * LATE_MS]]);
});

test("only a frame's parent says whether it is shown", async () => {
  const page = await fakeFrame();
  page.report(2, { kind: "shown", frameId: "frame", shown: true }); // the frame's own document
  page.dialog(2);
  assert.equal((await page.stop()).opened, 0);
});
