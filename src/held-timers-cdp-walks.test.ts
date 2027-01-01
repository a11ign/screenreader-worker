// A HELD PAGE AGAINST A REAL CHROMIUM (A11-974, A11-985): its clock moves a fixed amount before the reading and for each
// input, never with real time. These are the walks over its inputs.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as `frozen-page-cdp.test.ts` does.
import { rs, test } from "@rstest/core";
import assert from "node:assert/strict";

import { CALM_PAGE_EXPRESSION } from "./clean-capture.ts";
import { pause, pay, press, site, withHeld } from "./held-timers-harness.ts";
import { SKIP, until } from "./js-dialog-chromium-harness.ts";

// browser-session reads its port when it is first imported, so the env is set before any import runs.
rs.hoisted(() => { process.env.A11Y_CDP_PORT = String(10_000 + ((process.pid + 7_919) % 20_000)); });

const VISIBLE = "[...document.querySelectorAll('p')].slice(0, 3).map((p) => p.textContent).concat(document.activeElement.textContent.trim().slice(0, 9))";
const CLOCKS = "[Date.now(), performance.now(), getComputedStyle(document.getElementById('drift')).marginLeft]";

/** Six Tabs with a real `pauseMs` between them: the state at each key, and after each move. */
async function walk(pauseMs: number, slowMs = 0) {
  const copy = await site(slowMs);
  const states: unknown[] = [];
  const clocks: unknown[] = [];
  try {
    await withHeld(`${copy.url}walk.html`, async ({ page }) => {
      const see = async () => { states.push(await page.evaluate(VISIBLE)); clocks.push(await page.evaluate(CLOCKS)); };
      await see();
      for (let tab = 0; tab < 6; tab++) {
        await press(page, "Tab", 9);
        await see();
        await pay();
        await see();
        await pause(pauseMs);
      }
    });
  } finally { await copy.close(); }
  return { states, clocks };
}

test.skipIf(Boolean(SKIP))("a slogan, a carousel and what focus starts are the same at each input, for pauses of 0 and 500 ms and a slow load", { timeout: 120_000 }, async () => {
  const fast = await walk(0);
  const slow = await walk(500);
  const late = await walk(0, 700);
  assert.deepEqual(slow.states, fast.states);
  assert.deepEqual(late.states, fast.states);
  assert.deepEqual(slow.clocks, fast.clocks, "Date, performance.now and an endless animation too");
  assert.deepEqual(late.clocks, fast.clocks);
  assert.notDeepEqual(fast.states.at(-1), fast.states[0], "the inputs did move the page");
});

test.skipIf(Boolean(SKIP))("the five clocks agree after the opening and after each input, and stand still in between", { timeout: 90_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}clocks.html`, async ({ page, end }) => {
      for (const [inputs, tenths] of [[0, 30], [1, 40], [2, 50]]) {
        if (inputs) { await press(page, "a", 65, "a"); await pay(); }
        const at = Array(5).fill(tenths);
        assert.deepEqual(await page.evaluate("clocks()"), at, `after ${inputs} input(s)`);
        await pause(1_000);
        assert.deepEqual(await page.evaluate("clocks()"), at, "a real second moves nothing");
      }
      const mark = await end();
      const [document] = mark.documents;
      assert.deepEqual([document.wait, document.movedMs, document.inputs, document.ranAfterInput > 0], ["still", 5_000, 2, true]);
      assert.deepEqual([document.parked.intervals, document.parked.chains, document.parked.frameLoops], [1, 1, 1]);
      assert.deepEqual(mark.clock, { perInputMs: 1_000, beforeReadingMs: 3_000, movedMs: 5_000, inputs: 2 });
      assert.deepEqual([mark.void, mark.voidReasons], [false, []]);
    });
  } finally { await copy.close(); }
});

test.skipIf(Boolean(SKIP))("a one-shot of 3 s started by a key runs at the third input, and an Enter is paid at once", { timeout: 90_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}input.html`, async ({ page }) => {
      await page.evaluate("document.getElementById('b').focus()");
      await press(page, "a", 65, "a");
      await pay();
      assert.deepEqual(await page.evaluate("ran"), ["short", "menu"]);
      await page.evaluate("document.getElementById('b').blur()");
      await press(page, "a", 65, "a");
      await pay();
      assert.deepEqual(await page.evaluate("ran"), ["short", "menu"]);
      await press(page, "Enter", 13, "\r");
      await until("the Enter's move, with nobody paying", 5_000, async () => (await page.evaluate("ran.includes('long')")) === true);
    });
  } finally { await copy.close(); }
});

test.skipIf(Boolean(SKIP))("one action with no key is one input, a refocus is none, and a space typed into a field waits for the call", { timeout: 90_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}actions.html`, async ({ page, end }) => {
      const mouse = async (type: string) => page.send("Input.dispatchMouseEvent", { type, x: 15, y: 15, button: "left", clickCount: 1 });
      await mouse("mousePressed");
      await mouse("mouseReleased");
      await pause(500);
      // What a window that comes back does: a trusted focus on the element that had the focus already.
      await page.evaluate("document.getElementById('box').blur()");
      const { root } = await page.send("DOM.getDocument");
      const { nodeId } = await page.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#box" });
      await page.send("DOM.focus", { nodeId });
      await pause(300);
      await page.evaluate("document.getElementById('field').focus()");
      await press(page, " ", 32, " ");
      await pause(1_500);
      assert.equal(await page.evaluate("ticks"), 40, "the click moved 1 s; the space has not moved anything yet");
      await pay();
      assert.equal(await page.evaluate("ticks"), 50);
      const mark = await end();
      assert.deepEqual([mark.clock.inputs, mark.clock.movedMs], [2, 5_000]);
    });
  } finally { await copy.close(); }
});

test.skipIf(Boolean(SKIP))("animations and transitions with an end are at it when the reading starts, calmed or not", { timeout: 90_000 }, async () => {
  const seen: unknown[] = [];
  const widths = "['finite', 'endless', 'moved'].map((id) => getComputedStyle(document.getElementById(id)).width)";
  for (const slowMs of [0, 700]) {
    const copy = await site(slowMs);
    try {
      await withHeld(`${copy.url}css.html`, async ({ page }) => {
        const before = await page.evaluate(widths) as string[];
        assert.deepEqual([before[0], before[2]], ["200px", "300px"]);
        assert.deepEqual((await page.evaluate("ended") as string[]).sort(), ["animationend finite", "transitionend moved"]);
        await page.evaluate(CALM_PAGE_EXPRESSION);
        await pause(100);
        assert.deepEqual(await page.evaluate(widths), before);
        seen.push(before);
      });
    } finally { await copy.close(); }
  }
  assert.deepEqual(seen[1], seen[0], "the endless one stands at the page's clock, however long the load");
});
