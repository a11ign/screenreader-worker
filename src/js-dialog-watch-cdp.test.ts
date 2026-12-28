// THE WATCH AGAINST A REAL CHROMIUM (A11-737): a page that calls confirm() on load fails the capture within 30 s,
// naming the dialog, and the dialog is not accepted.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as `frozen-page-cdp.test.ts` does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";

import { faultCode } from "./capture-faults.ts";
import { createJsDialogWatch } from "./js-dialog-watch.ts";
import * as standInTimers from "./stand-in-clock.ts";
import { dialogPage, launch, MESSAGE, navigate, SKIP, until } from "./js-dialog-chromium-harness.ts";

async function raceAgainstDialog(watch: ReturnType<typeof createJsDialogWatch>) {
  const startedAt = Date.now();
  const never = new Promise<never>(() => undefined); // the capture behind the race: blocked on CDP calls, never resolves
  const error = await Promise.race([never, watch.failure]).then(() => null, (e: Error) => e);
  return { error, elapsedMs: Date.now() - startedAt };
}

test("a page that confirms on load fails the capture within 30 s, naming the dialog, and is not accepted", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await dialogPage();
  const browser = await launch();
  const marks: { event: string; info?: Record<string, unknown> }[] = [];
  const watch = createJsDialogWatch({ mark: (event, info) => marks.push({ event, info }) });
  try {
    await watch.attach(browser.port);
    const socket = await navigate(browser.port, page.url);
    const { error, elapsedMs } = await raceAgainstDialog(watch);
    assert.ok(error, "the race must reject");
    assert.ok(elapsedMs < 30_000, `the capture failed in ${elapsedMs} ms`);
    assert.equal(faultCode(error), "page-js-dialog");
    assert.equal(error.message, `page opened a JavaScript confirm dialog: ${MESSAGE}`);
    const dialog = marks.find((m) => m.event === "jsDialog");
    assert.equal(dialog?.info?.type, "confirm");
    assert.equal(dialog?.info?.message, MESSAGE);
    assert.equal(dialog?.info?.url, page.url);
    assert.equal(socket.calls.includes("Page.handleJavaScriptDialog"), false, "nothing answered the dialog");
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(page.seen.includes("/ok-branch.html"), false, "the page did not navigate to the OK branch");
    socket.close();
  } finally {
    watch.end();
    await browser.stop();
    await page.close();
  }
});

// PINNED OBSERVATION (A11-737's plan, "Key decisions"): Chromium does NOT re-report a dialog that was already open when
// `Page.enable` runs. Read with a raw probe: `Target.attachToTarget` replies, `Page.enable` gets no reply while the
// dialog is open, and no `Page.javascriptDialogOpening` follows. So the watch stays quiet and leaves only its
// `jsDialogWatchFailed` mark. This is why every launch opens a blank page and navigates only after the watch
// has attached (A11-879, `openPage` and `openFrozenPage`), and no launch puts the page on the browser's command line.
// If a later Chromium starts reporting it, this test fails.
//
// The dialog is known to be open because a first DevTools client, on the page target, was sent
// `Page.javascriptDialogOpening` and has not been sent `Page.javascriptDialogClosed`. That client stays connected: a
// launch with the page on the command line cannot show this in the headless shell, which with no client that enabled
// `Page` answers `confirm()` with `false` by itself, leaving no dialog open.
test("a dialog already open when the watch attaches is NOT re-reported by Chromium", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await dialogPage();
  const browser = await launch();
  const marks: { event: string; info?: Record<string, unknown> }[] = [];
  const watch = createJsDialogWatch({ mark: (event, info) => marks.push({ event, info }) });
  try {
    const observer = await navigate(browser.port, page.url);
    await until("Chromium to report the dialog open", 20_000, async () => observer.events.includes("Page.javascriptDialogOpening"));
    // The call's 10 s bound, at its real value on the stand-in clock: from the moment the watch sends `Page.enable`.
    let enableSent!: () => void;
    const sent = new Promise<void>((resolve) => { enableSent = resolve; });
    const send = WebSocket.prototype.send;
    rs.spyOn(WebSocket.prototype, "send").mockImplementation(function (this: WebSocket, data) {
      if (String(data).includes('"Page.enable"')) enableSent();
      return send.call(this, data);
    });
    standInTimers.useStandInClock("real-pace");
    let attached = false;
    const attaching = watch.attach(browser.port).finally(() => { attached = true; });
    await sent;
    const sentAt = Date.now();
    await rs.advanceTimersByTimeAsync(9_000);
    await standInTimers.realPause(100);
    assert.equal(attached, false, "the call is still waited for at 9 s");
    await rs.advanceTimersByTimeAsync(1_500);
    await standInTimers.advanceUntil(attaching, 100);
    assert.ok(Date.now() - sentAt < 12_000, `given up at 10 s, not ${Date.now() - sentAt} ms in`);
    standInTimers.useRealClock();
    // Three real seconds, which only real time can give: nothing from Chromium may come in them.
    const quiet = await Promise.race([
      watch.failure.then(() => "rejected", () => "rejected"),
      new Promise<string>((resolve) => setTimeout(() => resolve("quiet"), 3_000)),
    ]);
    assert.equal(quiet, "quiet", "Chromium reported a dialog that was open before Page.enable: widen the watch's guarantee");
    assert.equal(observer.events.includes("Page.javascriptDialogClosed"), false, "the dialog was open throughout");
    assert.deepEqual(
      marks.map((m) => [m.event, m.info?.error]), [["jsDialogWatchFailed", "CDP: no reply to Page.enable"]],
      "the watch reached the page's Page.enable, which the open dialog leaves unanswered, and marked no dialog",
    );
    observer.close(); // only now: closing it can dismiss the dialog
  } finally {
    standInTimers.useRealClock();
    rs.restoreAllMocks();
    watch.end();
    await browser.stop();
    await page.close();
  }
});
