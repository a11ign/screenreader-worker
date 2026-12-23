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
