/**
 * A11-913 IN A REAL CHROMIUM: a page that focuses its search field when it is scrolled to the top, read just after the
 * scroll. A read made at once says `clear` and the next trusted key lands in the field; the settled read says `types`.
 * The scroll and the read are ONE evaluation, so the page cannot get in first by luck. No NVDA and no speech claim.
 * Skips, with its reason, where no Chromium starts.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { FOCUS_DESCRIPTOR_EXPRESSION, focusTypesIntoPage, type FocusDescriptor } from "./browse-mode-guard.ts";
import { connect, fixturePage, launch, SKIP, until, type Cdp } from "./js-dialog-chromium-harness.ts";
import { SETTLE_CEILING_MS, settledFocusExpression, type SettledRead } from "./settled-focus.ts";

// As the page's own `scroll-behavior` has it: smooth, so the top is reached hundreds of ms later.
const TO_TOP = "window.scrollTo(0, 0)";

/** Scroll to the bottom, let the page see it, and take the focus the page gave its field. */
const AWAY_FROM_TOP = `new Promise((resolve) => {
  window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" });
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => { document.activeElement.blur(); resolve(window.scrollX + "," + window.scrollY); }, 20)));
})`;

const awaited = async (cdp: Cdp, expression: string) =>
  (await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;

async function onFixture(work: (cdp: Cdp) => Promise<void>): Promise<void> {
  const page = await fixturePage("focus-on-scroll", "index.html");
  const browser = await launch(page.url, undefined, ["--window-size=800,600"]);
  const cdp = await connect(browser.port);
  try {
    await until("the field to take focus on load", 10_000, () => cdp.evaluate("document.activeElement?.id === 'q'"));
    await work(cdp);
  } finally {
    cdp.close();
    await browser.stop();
    await page.close();
  }
}

const fieldValue = (cdp: Cdp) => cdp.evaluate("document.getElementById('q').value") as Promise<string>;

async function pressH(cdp: Cdp) {
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "H", text: "H" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "H" });
}

test.skipIf(Boolean(SKIP))("a read made at once after a scroll to the top says clear, and the next key is typed into the field", { timeout: 60_000 }, async () => {
  await onFixture(async (cdp) => {
    await awaited(cdp, AWAY_FROM_TOP);
    const atOnce = await cdp.evaluate(`(${TO_TOP}, ${FOCUS_DESCRIPTOR_EXPRESSION})`) as FocusDescriptor;
    assert.equal(focusTypesIntoPage(atOnce), "clear");
    await until("the page to take focus back", 10_000, () => cdp.evaluate("document.activeElement?.id === 'q'"));
    await pressH(cdp);
    await until("the key to land in the field", 10_000, async () => (await fieldValue(cdp)) === "H");
  });
});

test.skipIf(Boolean(SKIP))("the settled read after the same scroll sees the field the page focused", { timeout: 60_000 }, async () => {
  await onFixture(async (cdp) => {
    const bottom = await awaited(cdp, AWAY_FROM_TOP) as string;
    assert.notEqual(bottom, "0,0", "the fixture scrolls");
    // Read once the scroll is under way, as after a key NVDA has spoken: far from the top still.
    const read = await awaited(cdp, `(${TO_TOP}, new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(
      () => resolve(${settledFocusExpression(bottom, false)})))))`) as SettledRead;
    assert.equal(read.scroll, "0,0", "the read waited for the smooth scroll to reach the top");
    assert.equal(focusTypesIntoPage(read.focus), "types");
    // Longer than the 150 ms that read `clear` on worker 0.30.3, or the fixture no longer shows the fault.
    assert.ok(read.waitedMs > 150, `waited ${read.waitedMs} ms`);
  });
});

test.skipIf(Boolean(SKIP))("a scroll that never comes to rest ends the wait at the ceiling", { timeout: 60_000 }, async () => {
  await onFixture(async (cdp) => {
    await cdp.evaluate(`(function keepScrolling(y) { window.scrollTo({ top: y, behavior: "instant" });
      requestAnimationFrame(() => keepScrolling(y === 100 ? 101 : 100)); })(100)`);
    const read = await awaited(cdp, settledFocusExpression(null, false)) as SettledRead;
    assert.ok(read.waitedMs >= SETTLE_CEILING_MS && read.waitedMs < SETTLE_CEILING_MS + 1_000, `waited ${read.waitedMs} ms`);
  });
});
