/**
 * THE REAL `runCapture` ANSWERS A DIALOG PAGE WITH `page-js-dialog` (A11-737).
 *
 * `runCapture` is the real one. `captureWithNvda` is the only stub, and it does what the real one does with the watch it
 * is handed: attaches it to a REAL Chromium and navigates to a page that calls `confirm()` on load, then waits for ever
 * on a screen reader that cannot read the page. Nothing but the watch can end that capture, so a 500 naming the dialog
 * proves `runCapture` passed the watch to the capture and raced its failure; a closed socket afterwards proves it ended it.
 *
 * The answer is not the end of the capture: `runCapture` then ends its browser. The test waits for that too (A11-894), or a
 * fault there ends the test worker only when the host is slow enough for the file still to be running.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";
import * as captureCore from "./capture-core.ts" with { rstest: "importActual" };
import * as desktopPrepare from "./desktop-prepare.ts" with { rstest: "importActual" };
import { dialogPage, launch, MESSAGE, navigate, SKIP } from "./js-dialog-chromium-harness.ts";
import type { JsDialogWatch } from "./js-dialog-watch.ts";

const world = rs.hoisted(() => ({
  ended: 0, port: 0, url: "", watch: null as unknown, navigated: null as { calls: string[]; close: () => void } | null,
  marks: [] as { event: string; error?: string }[],
}));

rs.mock("./capture-core.ts", () => ({
  ...captureCore,
  captureWithNvda: async (_url: string, opts: { jsDialogWatch: JsDialogWatch; diagnosticsSink: typeof world.marks }) => {
    world.marks = opts.diagnosticsSink; // the live array: the clean-up's marks land in it after the answer
    world.watch = opts.jsDialogWatch;
    const end = opts.jsDialogWatch.end;
    opts.jsDialogWatch.end = () => { world.ended += 1; end(); };
    await opts.jsDialogWatch.attach(world.port);
    world.navigated = await navigate(world.port, world.url);
    return new Promise(() => {}); // waiting on NVDA, which would read the dialog and not the page
  },
}));
rs.mock("./desktop-prepare.ts", () => ({ ...desktopPrepare, prepareDesktop: async () => undefined }));

import { runCapture } from "./server.ts";

/** Off Windows there is no `cmd`: the `taskkill` spawn's `error` event is a mark, and it arrives after `browserClosed`. */
const cleanedUp = () => world.marks.some((m) => m.event === "browserClosed")
  && (process.platform === "win32" || world.marks.some((m) => m.event === "browserQuit" && m.error === "spawn cmd ENOENT"));

test("runCapture answers 500 page-js-dialog within 30 s, with the jsDialog mark, and ends the watch", { skip: SKIP, timeout: 90_000 }, async () => {
  const page = await dialogPage();
  const browser = await launch();
  world.port = browser.port;
  world.url = page.url;
  const out: { code?: number; body?: Record<string, unknown> } = {};
  const res = { writeHead: (code: number) => { out.code = code; }, end: (text: string) => { out.body = JSON.parse(text); }, once: () => undefined };
  const startedAt = Date.now();
  try {
    void runCapture(res, { url: page.url, opts: {}, captureId: undefined }).catch(() => undefined);
    while (out.code === undefined && Date.now() - startedAt < 30_000) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(out.code, 500, "the capture was answered, not left to the hard timeout");
    assert.ok(Date.now() - startedAt < 30_000);
    assert.equal(out.body?.fault, "page-js-dialog");
    assert.equal(out.body?.error, `page opened a JavaScript confirm dialog: ${MESSAGE}`);
    const mark = (out.body?.diagnostics as { event: string; type?: string; message?: string }[]).find((m) => m.event === "jsDialog");
    assert.equal(mark?.type, "confirm");
    assert.equal(mark?.message, MESSAGE);
    assert.equal(world.navigated?.calls.includes("Page.handleJavaScriptDialog"), false, "the dialog was not answered");
    for (let waited = 0; world.ended === 0 && waited < 2_000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(world.ended >= 1, "runCapture ended the watch (the race and the finally both do, and end is idempotent)");
    for (let waited = 0; !cleanedUp() && waited < 20_000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(cleanedUp(), `the capture's clean-up closed the browser: ${JSON.stringify(world.marks)}`);
  } finally {
    world.navigated?.close();
    await browser.stop();
    await page.close();
  }
});
