// A11-743: the pure half of the dialog watch: a page entry becomes a capture-relative event placed at a step by the walk's own clock.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { clockOffset, DIALOG_EVENT_LIMIT, dialogEventsFromWatch, sampleClockOffset, stepAt, type DialogWatchEntry } from "./dialog-watch.ts";
import { isDialogEvent } from "./capture-events.ts";

const entry = (atEpochMs: number, extra: Partial<DialogWatchEntry> = {}): DialogWatchEntry => ({
  kind: "opened", id: 0, role: "dialog", name: "Join our list", modal: true, atEpochMs, trigger: "timer", focusMovedIn: true, ...extra,
});
// Four presses at 1000, 1100, 1200 and 3000; the walk ended at 4000.
const walk = { pressTimes: [1000, 1100, 1200, 3000], walkEndedAtMs: 4000 };

test("an entry before the walk's first press, after its end, or with no walk has no step", () => {
  assert.equal(stepAt(900, walk), null);
  assert.equal(stepAt(4001, walk), null);
  assert.equal(stepAt(1500, null), null);
  assert.equal(stepAt(1500, { pressTimes: [], walkEndedAtMs: null }), null);
});

test("an entry between the third and the fourth press is step 3", () => {
  assert.equal(stepAt(2500, walk), 3);
  assert.equal(stepAt(1000, walk), 1, "a press sent at the same instant has been sent");
  assert.equal(stepAt(4000, walk), 4);
});

test("atMs is relative to the capture's start, and every event passes isDialogEvent", () => {
  const { events } = dialogEventsFromWatch([entry(2500), entry(3500, { kind: "closed" })], walk, 500);
  assert.deepEqual(events?.map((e) => [e.event, e.step, e.atMs]), [["dialogOpened", 3, 2000], ["dialogClosed", 4, 3000]]);
  assert.ok(events?.every(isDialogEvent));
});

test("past DIALOG_EVENT_LIMIT entries are dropped and counted", () => {
  const entries = Array.from({ length: DIALOG_EVENT_LIMIT + 7 }, (_, i) => entry(1000 + i));
  const { events, dropped } = dialogEventsFromWatch(entries, walk, 0);
  assert.equal(events?.length, DIALOG_EVENT_LIMIT);
  assert.equal(dropped, 7);
});

test("a log that could not be read stays null, never an empty list", () => {
  assert.deepEqual(dialogEventsFromWatch(null, walk, 0), { events: null, dropped: 0 });
  assert.deepEqual(dialogEventsFromWatch([], walk, 0), { events: [], dropped: 0 });
});

test("the clock offset is the shortest round trip's, at its midpoint, wherever that sample is (A11-1021)", () => {
  // The page's clock is 1000 behind the worker's. Only the short sample read it half way through.
  const short = { sentAtMs: 5_000, repliedAtMs: 5_004, pageMs: 4_002 };
  const slow = { sentAtMs: 6_000, repliedAtMs: 6_300, pageMs: 5_000 };
  for (const samples of [[short, slow, slow], [slow, short, slow], [slow, slow, short]]) assert.equal(clockOffset(samples), 1000);
  assert.equal(clockOffset([]), null);
});

test("a sampling that fails part way keeps the samples already taken", async () => {
  let asks = 0;
  const offset = await sampleClockOffset(async () => {
    asks += 1;
    if (asks === 3) throw new Error("the page went");
    return Date.now() - 3_600_000;
  });
  assert.equal(asks, 3);
  assert.ok(Math.abs(offset! - 3_600_000) <= 5, `offset ${offset}`);
});
