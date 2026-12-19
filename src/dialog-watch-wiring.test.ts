// A11-743: the capture result carries `dialogEvents` and a `dialogWatch` mark; a watch that cannot be read never fails the capture.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { finishDialogWatch } from "./capture-core.ts";
import { isDialogEvent } from "./capture-events.ts";
import { CAPTURE_PROTOCOL_VERSION } from "./protocol-version.ts";
import { WORKER_FILES } from "./worker-files.ts";

function diagnostics(entries: object[] = []) {
  const marks: { event: string; [key: string]: unknown }[] = [];
  return { marks, diag: { entries, mark: (event: string, info: object = {}) => { marks.push({ event, ...info }); } } as never };
}
const entry = { kind: "opened", id: 0, role: "dialog", name: "Join our list", modal: true, atEpochMs: 12_500, trigger: "timer", focusMovedIn: true } as const;

test("finishDialogWatch turns the page log into events placed by the walk's last walkPresses mark, and marks the read", async () => {
  const { marks, diag } = diagnostics([
    { event: "walkPresses", pressTimes: [99_999], walkEndedAtMs: 99_999 }, // an earlier, empty walk
    { event: "walkPresses", pressTimes: [10_100, 10_200, 10_300, 13_000], walkEndedAtMs: 20_000 },
  ]);
  const events = await finishDialogWatch(diag, 10_000, async () => ({ entries: [entry], targetMatch: "matched" }));
  assert.equal(events?.length, 1);
  assert.deepEqual({ ...events![0] }, { event: "dialogOpened", step: 3, atMs: 2500, role: "dialog", name: "Join our list", modal: true, focusMovedIn: true, trigger: "timer" });
  assert.ok(isDialogEvent(events![0]));
  assert.deepEqual(marks, [{ event: "dialogWatch", entryCount: 1, dropped: 0, targetMatch: "matched", error: null }]);
});

test("a page with no dialog is [] and a collect that throws is null with the error marked: never a failed capture", async () => {
  const none = diagnostics();
  assert.deepEqual(await finishDialogWatch(none.diag, 0, async () => ({ entries: [], targetMatch: "matched" })), []);
  const broken = diagnostics();
  const events = await finishDialogWatch(broken.diag, 0, async () => { throw new Error("socket closed"); });
  assert.equal(events, null);
  assert.deepEqual(broken.marks, [{ event: "dialogWatch", entryCount: null, dropped: 0, targetMatch: null, error: "socket closed" }]);
});

test("the capture installs the watch on every capture and reads it into the result; protocol 34; the guest gets both files", () => {
  const source = readFileSync(resolve(import.meta.dirname, "./capture-core.ts"), "utf8");
  assert.match(source, /await installDialogWatch\(\)/);
  assert.match(source, /return \{ \.\.\.result, dialogEvents \}/);
  assert.equal(CAPTURE_PROTOCOL_VERSION, 34);
  assert.ok(WORKER_FILES.includes("capture-events.ts") && WORKER_FILES.includes("dialog-watch.ts"));
});

test("a walk from an earlier attempt (before this attempt's install mark) is not this capture's clock: step is null, not a wrong step", async () => {
  const { diag } = diagnostics([
    { event: "walkPresses", pressTimes: [10_100, 10_200, 10_300], walkEndedAtMs: 20_000 }, // attempt 1
    { event: "dialogWatchInstall", installed: true },                                      // attempt 2 starts
  ]);
  const events = await finishDialogWatch(diag, 10_000, async () => ({ entries: [entry], targetMatch: "matched" }));
  assert.equal(events![0].step, null);
});
