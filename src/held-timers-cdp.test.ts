// A HELD PAGE AGAINST A REAL CHROMIUM (A11-974, A11-985): what is watched and parked on it, the worker's own page scripts
// keep the real timers, and off is off. `-walks` and `-hidden` hold the rest.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as `frozen-page-cdp.test.ts` does.
import { rs, test } from "@rstest/core";
import assert from "node:assert/strict";

import { FOCUS_RESET_EXPRESSION, collectDialogWatch, formInputCensus, installDialogWatch, msSinceScroll, waitForScrollToSettle } from "./browser-session.ts";
import { DEFAULT_FROZEN_CLOCK, openFrozenGuard } from "./frozen-page.ts";
import * as hold from "./held-timers.ts";
import { pause, press, site, withHeld } from "./held-timers-harness.ts";
import { connect, launch, SKIP, until, type Cdp } from "./js-dialog-chromium-harness.ts";
import { settledFocusExpression } from "./settled-focus.ts";

const world = rs.hoisted(() => {
  // browser-session reads its port when it is first imported, so the env is set before any import runs.
  const port = 10_000 + ((process.pid + 7_919) % 20_000);
  process.env.A11Y_CDP_PORT = String(port);
  return { port };
});

const countsOf = (page: Cdp) => page.evaluate("window.counts");

test.skipIf(Boolean(SKIP))("a change within 1 s of a key is not unprompted; one without is", { timeout: 60_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}input.html`, async ({ page, end }) => {
      await page.evaluate("document.body.append('later')");
      await pause(100);
      await page.evaluate("document.getElementById('b').focus()");
      await press(page, "a", 65, "a");
      await page.evaluate("document.getElementById('menu').setAttribute('data-open', '')");
      await pause(100);
      const [document] = (await end()).documents;
      assert.equal(document.changes.unprompted.count, 1);
      assert.equal(document.changes.unprompted.first[0].text, true);
      assert.deepEqual([document.changes.afterInput.first[0].element, document.changes.afterInput.first[0].attribute], ["div#menu", "data-open"]);
    });
  } finally { await copy.close(); }
});

test.skipIf(Boolean(SKIP))("clearing works on running and parked ids, and the runaway-interval rule still holds", { timeout: 60_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}ids.html`, async ({ page }) => {
      assert.deepEqual(await page.evaluate("ran"), ["string"]);
      const ids = await page.evaluate("ids") as number[];
      assert.equal(new Set(ids).size, 4, "a parked timer has an id of its own");
      assert.ok(ids.every((id) => id > 0));
      assert.equal(await page.evaluate("cancelAnimationFrame(lastFrame); lastFrame > 0"), true, "a parked frame's id clears too");
      assert.deepEqual(await page.evaluate("armed.map((id) => id > 0)"), [...Array(8).fill(true), ...Array(4).fill(false)]);
    });
  } finally { await copy.close(); }
});

test.skipIf(Boolean(SKIP))("a same-process frame and a reload are opened; a document nobody prepares gets 2 s after its load", { timeout: 90_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}outer.html`, async ({ page, go, end }) => {
      const framed = "document.querySelector('iframe').contentWindow.counts";
      assert.equal((await page.evaluate(framed) as { interval: number }).interval, 30);
      const opening = async () => until("the opening of a document nobody prepares", 8_000,
        async () => (await page.evaluate("counts.interval")) === 20);
      await go(`${copy.url}loops.html`, () => page.evaluate("document.getElementById('go').click()"));
      await opening();
      await go(`${copy.url}loops.html`, () => page.send("Page.reload"));
      await opening();
      await pause(500);
      assert.equal((await countsOf(page) as { interval: number }).interval, 20);
      await page.evaluate("document.body.append('later')");
      await pause(100);
      const mark = await end();
      assert.equal(mark.documents.at(-1).changes.unprompted.count, 1, "a document nobody prepared is watched too");
      assert.deepEqual(mark.documents.map((d: { path: string; wait: string; movedMs: number }) => [d.path, d.wait, d.movedMs]),
        [["/outer.html", "still", 3_000], ["/loops.html", "still", 3_000], ["/loops.html", "notWaited", 2_000], ["/loops.html", "notWaited", 2_000]]);
      assert.equal(mark.workers, 0);
      assert.equal(mark.outOfProcessFrames, 0);
    });
  } finally { await copy.close(); }
});

test.skipIf(Boolean(SKIP))("the worker's own page scripts keep the real timers: the scroll wait, the settled focus, the dialog watch, the form census", { timeout: 90_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}input.html`, async ({ page }) => {
      const past = "new Promise((resolve) => setTimeout(() => resolve(performance.now() > 0), 2500))";
      const ran = await page.send("Runtime.evaluate", { expression: hold.withRealTimers(past), awaitPromise: true, returnByValue: true, timeout: 6_000 });
      assert.equal(ran.result.value, true, "the real timer, on a clock the page's own does not move");
      assert.equal((await waitForScrollToSettle())?.timedOut, false);
      const settled = await page.send("Runtime.evaluate", { expression: settledFocusExpression(null, true), awaitPromise: true, returnByValue: true });
      assert.ok(settled.result.value.waitedMs < 1_000, "frames ran, so the wait did not reach its ceiling");
      assert.equal((await installDialogWatch()).installed, true);
      assert.equal(await msSinceScroll(), null);
      assert.equal((await formInputCensus())?.total, 0);
    });
    assert.equal(hold.withRealTimers("1"), "1", "the guard closed: nothing is wrapped");
  } finally { await copy.close(); }
});

test.skipIf(Boolean(SKIP))("a page's own focus is not an input, and a delay the browser reads as none still fires", { timeout: 60_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}own-focus.html`, async ({ page, end }) => {
      assert.deepEqual(await page.evaluate("ran"), ["infinity", "huge"]);
      await page.evaluate("document.getElementById('scripted').focus(); setTimeout(() => ran.push('later'), 5000)");
      const [document] = (await end()).documents;
      assert.equal(document.parked.timeouts, 3, "what focus() and the load started, and the later one");
      assert.equal(document.ranAfterInput, 0);
      assert.equal(document.wait, "still");
    });
  } finally { await copy.close(); }
});

test.skipIf(Boolean(SKIP))("the worker's focus anchor, gone as it came, is no change; a list the page reorders is", { timeout: 60_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}own-focus.html`, async ({ page, end }) => {
      await page.evaluate(FOCUS_RESET_EXPRESSION);
      await pause(100);
      await page.evaluate("document.getElementById('list').append(document.querySelector('li'))");
      await pause(100);
      const [document] = (await end()).documents;
      assert.deepEqual([...document.changes.unprompted.first, ...document.changes.afterInput.first].map((c) => c.element), ["ul#list", "ul#list"]);
    });
  } finally { await copy.close(); }
});

test.skipIf(Boolean(SKIP))("the watch on a frame element outlives the page time: a frame shown and hidden after 3 s is still seen", { timeout: 60_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}hidden-dialog.html`, async ({ page }) => {
      assert.equal((await installDialogWatch()).installed, true);
      await pause(3_000);
      await page.evaluate("document.getElementById('offer').style.display = 'block'");
      await pause(500);
      // Hidden again before the collect, which takes one last look of its own: only the running watch can have seen it.
      await page.evaluate("document.getElementById('offer').style.display = 'none'");
      await pause(500);
      const collected = await collectDialogWatch();
      assert.deepEqual(collected.entries?.map((entry) => [entry.kind, entry.name]), [["opened", "Join our list"], ["closed", "Join our list"]]);
    });
  } finally { await copy.close(); }
});

/** Every call the guard makes on its socket, in order. */
async function guardCalls(url: string, holdTimers: boolean | undefined) {
  const Real = globalThis.WebSocket;
  const calls: string[] = [];
  const marks: string[] = [];
  const browser = await launch("about:blank", world.port);
  try {
    globalThis.WebSocket = class extends Real {
      override send(data: string) { calls.push(JSON.parse(data).method); super.send(data); }
    } as typeof WebSocket;
    const guard = await openFrozenGuard({ port: browser.port, host: "127.0.0.1", clock: DEFAULT_FROZEN_CLOCK, holdTimers, diag: { mark: (event) => marks.push(event) } });
    globalThis.WebSocket = Real;
    const page = await connect(browser.port);
    await page.send("Page.navigate", { url });
    await until("the page", 10_000, async () => (await page.evaluate("document.readyState === 'complete' && location.pathname === '/input.html'")) === true);
    await guard.prepare();
    await guard.close();
    page.close();
  } finally {
    globalThis.WebSocket = Real;
    await browser.stop();
  }
  return { calls, marks };
}

test.skipIf(Boolean(SKIP))("off changes nothing on the wire: the guard's calls in their order, and no timersHeld mark", { timeout: 90_000 }, async () => {
  const copy = await site();
  try {
    const off = await guardCalls(`${copy.url}input.html`, undefined);
    // The calls of the guard without the option, as they were before it existed. Fetch.continueRequest follows the page.
    const opening = ["Page.enable", "Page.addScriptToEvaluateOnNewDocument", "Page.getFrameTree", "Target.setAutoAttach", "Network.enable", "Fetch.enable"];
    assert.deepEqual(off.calls.slice(0, opening.length), opening);
    assert.deepEqual(off.calls.slice(opening.length).filter((m) => m !== "Runtime.evaluate" && m !== "Fetch.continueRequest"), []);
    assert.deepEqual(off.marks, ["frozenPageGuard", "frozenPage", "frozenPageBlocked"]);
    const on = await guardCalls(`${copy.url}input.html`, true);
    assert.deepEqual(on.marks, ["frozenPageGuard", "frozenPage", "timersHeld", "frozenPageBlocked"]);
    assert.ok(on.calls.includes("Runtime.addBinding"));
  } finally { await copy.close(); }
});
