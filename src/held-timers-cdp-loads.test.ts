import assert from "node:assert/strict";

import { test } from "@rstest/core";

import { loadSite, withLoadHold } from "./held-loads-harness.ts";
import type { Endless, OpenHold, Seen } from "./held-loads-harness.types.ts";
import { OPENING_MS } from "./held-timers.ts";
import { type Json,SKIP } from "./js-dialog-chromium-harness.ts";

/**
 * A held page against a real Chromium (A11-1264): the page's clock waits for what the page is loading, so the page acts
 * on a load at one page time however long the load takes, and a load with no end does not stop it. The hold is opened
 * without the guard, whose preparation waits for the network itself: here that must be the clock's own doing. Skips,
 * with its reason, where no Chromium is installed or it cannot start.
 */
const browserTest = test.skipIf(Boolean(SKIP));

const written = async ({ page }: OpenHold) => String(await page.evaluate("document.getElementById('at').textContent"));

/** `timesOn` of `fixture` with every load answered after `delayMs`. */
async function acted(fixture: string, delayMs: number) {
  const copy = await loadSite(() => delayMs);
  const seen: string[] = [];
  try {
    await withLoadHold(async (open) => { seen.push(...(await timesOn(open, `${copy.url}${fixture}.html`))); });
    return seen;
  } finally { await copy.close(); }
}

/** The page times written on a first load, on a reload, and after a key, by the page at `url` in the hold `open`. */
async function timesOn(open: OpenHold, url: string) {
  await open.load(() => open.page.send("Page.navigate", { url }));
  const first = await written(open);
  await open.load(() => open.page.send("Page.reload"));
  const reload = await written(open);
  await open.input();
  return [first, reload, await written(open)];
}

/** 400 ms is longer than any wait the preparation had without this: 300 ms between two slices. */
const SLOW_MS = 400;

for (const kind of ["script", "fetch", "xhr", "media", "slow-body", "chain"]) {
  browserTest(`${kind}: the page acts on its load at one page time, however long the load takes`, { timeout: 60_000 }, async () => {
    const [quick, slow] = await Promise.all([acted(kind, 0), acted(kind, SLOW_MS)]);
    assert.match(quick.join("|"), /^\d+ \|\d+ \|\d+ \d+ $/, "it acted on each load");
    assert.deepEqual(slow, quick);
  });
}

/**
 * What the mark says of a page whose load, of this `kind`, has no end, and how far its own interval got; one is given up
 * after `loadLimitMs`, and each is answered after `delayMs`. The preparation ends at `untilMs` of page time, or runs in full.
 */
async function endless(kind: string, loadLimitMs: number, { delayMs = 0, untilMs }: Endless = {}) {
  const copy = await loadSite(() => delayMs);
  const seen: Seen = {};
  try {
    await withLoadHold(async ({ page, load, end }) => {
      await load(() => page.send("Page.navigate", { url: `${copy.url}endless.html#${kind}` }), untilMs);
      Object.assign(seen, { turns: await page.evaluate("turns"), mark: await end() });
    }, loadLimitMs);
    return seen;
  } finally { await copy.close(); }
}

browserTest("a stream does not hold the clock, and the mark counts it", { timeout: 60_000 }, async () => {
  const { mark, turns } = await endless("stream", 5000);
  assert.deepEqual([turns, mark.loads.endless, mark.loads.givenUp.count], [30, { EventSource: 1 }, 0]);
  assert.ok(mark.loads.waitedMs < 1000, `waited ${mark.loads.waitedMs} ms`);
});

/** Chromium ends such a `fetch` only once the page has read it: held for the end of it, each would cost the limit. */
const UNREAD = "a response whose body the page does not read does not hold the clock";

browserTest(UNREAD, { timeout: 60_000 }, async () => {
  const { mark, turns } = await endless("unread", 5000);
  assert.deepEqual([turns, mark.loads.givenUp.count], [30, 0]);
  assert.ok(mark.loads.waitedMs < 1000, `waited ${mark.loads.waitedMs} ms`);
});

browserTest("a long poll is given up at the limit, the mark says so without its query, and the capture counts", { timeout: 60_000 }, async () => {
  const { mark, turns } = await endless("long-poll", 500);
  assert.deepEqual([turns, mark.void, mark.ceilings], [30, false, undefined]);
  assert.deepEqual(mark.loads.givenUp.first.map((one: Json) => [one.type, one.path]), [["Fetch", "/never"]]);
  assert.ok(mark.loads.waitedMs >= 400 && mark.loads.waitedMs < 2000, `waited ${mark.loads.waitedMs} ms`);
});

/**
 * The poll's first ten answers at each page time are waited for, which adds up: no host spends this, so the test is about
 * the repeats. It is also why the poll gets the opening move alone: with the move after the scroll too it took 5.1 s on a
 * hosted runner, over the limit of a test, and two thirds of the page time show the same.
 */
const NO_LIMIT_MS = 50_000;

browserTest("a poll that asks again as soon as it is answered does not hold the page still", { timeout: 60_000 }, async () => {
  const { mark, turns } = await endless("poll", NO_LIMIT_MS, { untilMs: OPENING_MS });
  assert.deepEqual([turns, mark.void, mark.loads.givenUp.count], [20, false, 0]);
});

browserTest("scripts that each bring the next do not stall the clock past the limit", { timeout: 60_000 }, async () => {
  const { mark, turns } = await endless("scripts", 500, { delayMs: 20 });
  assert.deepEqual([turns, mark.void, mark.ceilings], [30, false, undefined]);
});
