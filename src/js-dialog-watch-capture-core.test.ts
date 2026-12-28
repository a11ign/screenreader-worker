// A11-737: `captureWithNvda` hands the watch it was given to whichever opener it uses. Its own file: module mocks are per file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";

import { captureWithNvda } from "./capture-core.ts";
import type { JsDialogWatch } from "./js-dialog-watch.ts";

const seen = rs.hoisted(() => ({ opener: "", watch: undefined as unknown }));

rs.mock("./capture-setup.ts", () => ({
  finishLater: () => undefined,
  startTaken: () => ({ notPreparedBecause: null, preparedAgeMs: 0, waitedMs: 0, partsMs: {} }),
  openPage: async (_url: string, _diag: unknown, options: { jsDialogWatch?: unknown }) => { seen.opener = "openPage"; seen.watch = options.jsDialogWatch; return {}; },
  openFrozenPage: async (_url: string, _diag: unknown, options: { jsDialogWatch?: unknown }) => { seen.opener = "openFrozenPage"; seen.watch = options.jsDialogWatch; return { browser: {}, guard: null }; },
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
  enterSealedModal: async () => ({ sealed: false, entered: false, moved: false, name: null, focused: null, why: "no modal seals the page" }),
  readOpenDialog: async () => null,
}));

const watch = { attach: async () => undefined } as unknown as JsDialogWatch;

test("a one-shot capture hands its watch to openPage", async () => {
  seen.opener = ""; seen.watch = undefined;
  await captureWithNvda("http://127.0.0.1/", { jsDialogWatch: watch }).catch(() => undefined);
  assert.equal(seen.opener, "openPage");
  assert.equal(seen.watch, watch);
});

test("a frozen-page capture hands its watch to openFrozenPage", async () => {
  seen.opener = ""; seen.watch = undefined;
  await captureWithNvda("http://127.0.0.1/", { jsDialogWatch: watch, frozenPage: { clock: 0 } as never }).catch(() => undefined);
  assert.equal(seen.opener, "openFrozenPage");
  assert.equal(seen.watch, watch);
});
