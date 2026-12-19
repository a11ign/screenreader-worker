// THE WATCH AGAINST A REAL CHROMIUM (A11-737): a page that calls confirm() on load fails the capture within 30 s,
// naming the dialog, and the dialog is not accepted.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as `frozen-page-cdp.test.ts` does.
import { test } from "node:test";
import assert from "node:assert/strict";

import { faultCode } from "./capture-faults.ts";
import { createJsDialogWatch } from "./js-dialog-watch.ts";
import { dialogPage, launch, MESSAGE, navigate, SKIP } from "./js-dialog-chromium-harness.ts";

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
// `Page.enable` runs. Read with a raw probe: `Target.attachToTarget` and `Page.enable` both reply, and no
// `Page.javascriptDialogOpening` follows. So a cold launch with the URL on the command line, where the dialog opens
// before the watch can attach, is not caught by this watch; the frozen path (the incidents', attached before the page's
// first script runs) and a reused window (attached before it navigates) are. A follow-up ticket owns the cold-launch path.
// The follow-up was requested through the ticket writer (writer-request.json in A11-737's ticket folder), titled
// "fix(worker): a JavaScript dialog already open when the capture browser is cold-launched with the page URL on its
// command line is not caught by the js-dialog watch". Its two options: launch cold captures on about:blank and navigate
// after attaching (as the frozen path does), or detect the unresponsive page.
// If a later Chromium starts reporting it, this test fails and the guarantee can be widened.
test("a dialog already open when the watch attaches is NOT re-reported by Chromium (cold launch is a known gap)", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await dialogPage();
  const browser = await launch(page.url);
  const marks: { event: string; info?: Record<string, unknown> }[] = [];
  const watch = createJsDialogWatch({ mark: (event, info) => marks.push({ event, info }) });
  try {
    await new Promise((resolve) => setTimeout(resolve, 1_500)); // the dialog is open before anything attaches
    await watch.attach(browser.port);
    const quiet = await Promise.race([
      watch.failure.then(() => "rejected", () => "rejected"),
      new Promise<string>((resolve) => setTimeout(() => resolve("quiet"), 3_000)),
    ]);
    assert.equal(quiet, "quiet", "Chromium reported a dialog that was open before Page.enable: widen the watch's guarantee");
    assert.deepEqual(marks.filter((m) => m.event === "jsDialog"), []);
  } finally {
    watch.end();
    await browser.stop();
    await page.close();
  }
});
