// A11-698: `captureWithNvda` itself marks `dialogAtStart`. Its own file, because the module mocks below are per file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";

import { captureWithNvda } from "./capture-core.ts";

// THE CAPTURE SEAM: `captureWithNvda` itself, with the browser and the screen reader stubbed. The pre-read steps run for
// real up to the point where the capture would bring NVDA up, which the stub refuses, so the marks it had made by then
// are what a real capture's record starts with.
const world = rs.hoisted(() => ({ dialog: null as { open: boolean; name: string | null } | null }));

rs.mock("./capture-setup.ts", () => ({
  finishLater: () => undefined,
  startTaken: () => ({ notPreparedBecause: null, preparedAgeMs: 0, waitedMs: 0, partsMs: {} }),
  openPage: async () => ({}),
  assertLandedOnRequestedPage: async () => undefined,
  assertPageWasServed: async () => undefined,
  waitForPageToSettle: async () => undefined,
  focusBrowserWindow: async () => { throw new Error("stub: no screen reader in this test"); },
  stopAndCleanup: async () => undefined,
  errMsg: (error: Error) => error.message,
}));

rs.mock("./browser-session.ts", () => ({
  installPageStateWatch: async () => {}, restorePageAsLoaded: async () => ({ asLoaded: false, changed: ["unreadable"] }),
  calmPage: async () => ({ styleApplied: true, animationsPaused: 0, animationsFailed: 0 }),
  viewportMeasure: async () => ({ innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1 }),
  endCaptureUrls: () => undefined, lastResolvedPageUrl: () => null,
  installFocusEventLog: async () => undefined,
  tabbableCount: async () => 1,
  currentPageUrl: async () => "http://127.0.0.1/",
  readOpenDialog: async () => world.dialog,
}));

async function marksOfCapture(): Promise<{ event: string; open?: unknown; name?: unknown }[]> {
  const sink: { event: string }[] = [];
  await captureWithNvda("http://127.0.0.1/", { diagnosticsSink: sink }).catch(() => undefined);
  return sink as { event: string; open?: unknown; name?: unknown }[];
}

test("a capture marks the dialog open as it begins, after the viewport and before any probe", async () => {
  world.dialog = { open: true, name: "Sign up" };
  const marks = await marksOfCapture();
  const events = marks.map((m) => m.event);
  const at = events.indexOf("dialogAtStart");
  assert.ok(at >= 0, `dialogAtStart must be marked; marks were ${events.join(", ")}`);
  assert.ok(at > events.indexOf("viewport"), "after the viewport read");
  assert.equal(marks[at].open, true);
  assert.equal(marks[at].name, "Sign up");
});

test("a capture whose page cannot be read marks open: null, never no dialog", async () => {
  world.dialog = null;
  const marks = await marksOfCapture();
  const mark = marks.find((m) => m.event === "dialogAtStart");
  assert.ok(mark, "dialogAtStart must be marked");
  assert.equal(mark.open, null);
});
