// A11-867: which of the dialogs the frames report count as open, and what a watch that cannot be had says. No browser.
import { test } from "node:test";
import assert from "node:assert/strict";

import { DIALOG_EVENT_LIMIT, dialogEventsFromWatch, type DialogWatchEntry } from "./dialog-watch.ts";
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
async function fakePage({ childTree, refuse, dropped = () => false }: { childTree?: Tree; refuse?: (method: string, params: any) => string | undefined; dropped?: () => boolean } = {}) {
  let handler: (method: string, params: any, sessionId?: string) => void = () => {};
  const watch = await startDialogFrameWatch(() => ({
    async send(method, params, sessionId) {
      const refused = refuse?.(method, params);
      if (refused) throw new Error(refused);
      if (method === "Page.getFrameTree") return { frameTree: (sessionId && childTree) || { frame: { id: sessionId ? "frame" : "top" } } };
      if (method === "DOM.resolveNode") return { object: { objectId: "element" } };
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
    emit, report,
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
