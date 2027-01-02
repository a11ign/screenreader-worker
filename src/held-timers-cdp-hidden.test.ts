// A HELD PAGE AGAINST A REAL CHROMIUM (A11-974, A11-985): a page that is hidden while its clock is moved (A11-988).
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as `frozen-page-cdp.test.ts` does.
import { rs, test } from "@rstest/core";
import assert from "node:assert/strict";

import * as hold from "./held-timers.ts";
import { pause, pay, press, site, withHeld, type Held, type Mark } from "./held-timers-harness.ts";
import { fullChromiumPath, SKIP, until, type Cdp } from "./js-dialog-chromium-harness.ts";
import { withPageClock } from "./page-clock-session.ts";
import type { ScreenReaderSession } from "./screen-reader-session.ts";

// browser-session reads its port when it is first imported, so the env is set before any import runs.
rs.hoisted(() => { process.env.A11Y_CDP_PORT = String(10_000 + ((process.pid + 7_919) % 20_000)); });

// ---- a hidden page (A11-988) ------------------------------------------------------------------------------------
// Full Chromium only: in the headless shell a new tab leaves its opener visible, and these would prove nothing.

const FULL = await fullChromiumPath();
const SKIP_FULL = SKIP ?? (FULL ? undefined : "no full Chromium is installed here (run `npx playwright install chromium`); the hidden-page tests were NOT exercised");
/** A real reader's route probe waits this long for its key call. */
const ROUTE_PROBE_MS = 5_000;

/** The fixture held, its window focused: full Chromium gives focus late, and a late focus would count as an input. */
async function withNewTab(body: (held: Held) => Promise<void>) {
  const copy = await site();
  try {
    await withHeld(`${copy.url}new-tab.html`, async (held) => {
      await held.page.send("Page.bringToFront");
      await until("the window's focus", 5_000, async () => (await held.page.evaluate("document.hasFocus()")) === true);
      await body(held);
    }, FULL!);
  } finally { await copy.close(); }
}

const openTab = (page: Cdp) => page.send("Target.createTarget", { url: "about:blank" });

test.skipIf(Boolean(SKIP_FULL))("a link that opens a new tab: the hidden page's move is paid within its ceiling, and the key call returns", { timeout: 60_000 }, async () => {
  await withNewTab(async ({ page, end }) => {
    await page.evaluate("document.getElementById('away').focus()");
    const session = withPageClock({ act: () => press(page, "Enter", 13, "\r") } as unknown as ScreenReaderSession, hold.heldMoves);
    const start = Date.now();
    await (session as unknown as { act: () => Promise<void> }).act();
    const tookMs = Date.now() - start;
    assert.equal(await page.evaluate("document.hidden"), true, "the new tab hid the page");
    assert.ok(tookMs < ROUTE_PROBE_MS, `the key call took ${tookMs} ms`);
    const counts = await page.evaluate("counts") as { interval: number; clicked: number };
    const mark = await end();
    assert.deepEqual([mark.void, mark.voidReasons, mark.ceilings], [false, [], undefined]);
    assert.ok(mark.clock.inputs >= 1);
    assert.equal(mark.clock.movedMs, 3_000 + 1_000 * mark.clock.inputs);
    assert.equal(counts.interval, mark.clock.movedMs / 100);
    assert.equal(counts.clicked, 1);
    assert.equal(mark.documents[0].hidden, true);
  });
});

test.skipIf(Boolean(SKIP_FULL))("a page hidden in the middle of a move ends it in time, whatever the page says of document.hidden", { timeout: 60_000 }, async () => {
  await withNewTab(async ({ page, end }) => {
    await page.evaluate("Object.defineProperty(Document.prototype, 'hidden', { get: () => false }); 0");
    await page.evaluate("addEventListener('visibilitychange', () => { window.hiddenAt = performance.now(); })");
    await press(page, "a", 65, "a");
    assert.deepEqual(await page.evaluate("[document.visibilityState, performance.now()]"), ["visible", 3_000]);
    const start = Date.now();
    const paid = pay();
    await pause(40);
    await openTab(page);
    await paid;
    const tookMs = Date.now() - start;
    assert.equal(await page.evaluate("document.visibilityState"), "hidden");
    const hiddenAt = await page.evaluate("window.hiddenAt") as number;
    assert.ok(hiddenAt > 3_000 && hiddenAt < 4_000, `hidden during the move, at ${hiddenAt}`);
assert.ok(tookMs < hold.INPUT_CEILING_MS, `the move took ${tookMs} ms`);
    const mark = await end();
    assert.deepEqual([mark.void, mark.ceilings, mark.clock.movedMs], [false, undefined, 4_000]);
  });
});

/** An input owed on a page that is then hidden, with `script` waiting on its clock. */
async function hiddenMoveOver(script: string) {
  let mark: NonNullable<Mark["detail"]> | undefined;
  await withNewTab(async ({ page, end }) => {
    await page.evaluate(script);
    await press(page, "a", 65, "a");
    await openTab(page);
    await until("the page hidden", 5_000, async () => (await page.evaluate("document.hidden")) === true);
    await pay();
    mark = await end();
  });
  return mark!;
}

const BUSY = "const busy = (ms) => { const from = __a11yHeld.real.performance.now(); while (__a11yHeld.real.performance.now() - from < ms); };";

for (const [why, script] of [
  ["silent", `{ ${BUSY} setTimeout(() => busy(7000), 50); }`],
  ["slow", `{ ${BUSY} (function chain() { setTimeout(() => { busy(20); chain(); }, 1); })(); }`],
]) {
  test.skipIf(Boolean(SKIP_FULL))(`a hidden page that is ${why} past the ceiling is still void, and the mark says why`, { timeout: 60_000 }, async () => {
    const mark = await hiddenMoveOver(script);
    assert.deepEqual([mark.void, mark.voidReasons], [true, ["ceiling"]]);
    const [{ realMs, ...ceiling }] = mark.ceilings;
    assert.equal(mark.ceilings.length, 1);
    assert.deepEqual(ceiling, { path: "/new-tab.html", input: 1, why, hidden: true });
    assert.ok(realMs >= hold.INPUT_CEILING_MS, `${realMs}`);
  });
}
