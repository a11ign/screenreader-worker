/**
 * A11-1243: the settle rule on real pages: the census is Chromium's accessibility tree, the clock is real. No speech claim.
 * Skips, with its reason, where no Chromium can start.
 */
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

import { rs, test } from "@rstest/core";

import { structuralCensus, tabbableCount } from "./browser-session.ts";
import { connect, fixturePage, launch, SKIP, until } from "./js-dialog-chromium-harness.ts";
import { waitForStillPage } from "./page-settle.ts";
import type { PageSettled } from "./page-settle.types.ts";

/** browser-session reads its port when it is first imported, so the env is set before any import runs. */
const world = rs.hoisted(() => {
  const port = 10_000 + ((process.pid + 7919) % 20_000);
  process.env.A11Y_CDP_PORT = String(port);
  return { port };
});

async function settled(file: string): Promise<PageSettled> {
  const page = await fixturePage("page-settle", file);
  const browser = await launch("about:blank", world.port);
  try {
    return await settledAt(page.url, browser.port);
  } finally {
    await browser.stop();
    await page.close();
  }
}

/** Opens `url` in the browser at `port`, waits for `load` as a capture does, and settles the page. */
async function settledAt(url: string, port: number): Promise<PageSettled> {
  const cdp = await connect(port);
  await cdp.send("Page.navigate", { url });
  await until("the page to load", 10_000, async () => (await cdp.evaluate("location.href !== 'about:blank' && document.readyState === 'complete'")) === true);
  cdp.close();
  return waitForStillPage({ census: structuralCensus, tabbable: tabbableCount, now: Date.now, sleep });
}

const shapeOf = (mark: PageSettled) => ("shape" in mark ? mark.shape.split("/").slice(0, 2).join("/") : null);

test.skipIf(Boolean(SKIP))("content a timer draws 450 ms after load is waited for", { timeout: 60_000 }, async () => {
  const mark = await settled("timer-after-load.html");
  assert.deepEqual([shapeOf(mark), mark.tabbable], ["2/2", 2]);
});

test.skipIf(Boolean(SKIP))("a second burst 1,000 ms after the first is waited for", { timeout: 60_000 }, async () => {
  const mark = await settled("two-bursts.html");
  assert.deepEqual([shapeOf(mark), mark.tabbable], ["3/0", 2]);
});

test.skipIf(Boolean(SKIP))("text that changes for ever in a still structure settles, short of the ceiling", { timeout: 60_000 }, async () => {
  const mark = await settled("text-for-ever.html");
  assert.deepEqual([shapeOf(mark), "settled" in mark], ["1/1", false]);
  assert.ok(mark.waitedMs < 6000, `waited ${mark.waitedMs} ms`);
});

test.skipIf(Boolean(SKIP))("a page with no heading at all settles", { timeout: 60_000 }, async () => {
  const mark = await settled("no-heading.html");
  assert.deepEqual([shapeOf(mark), "settled" in mark], ["0/0", false]);
});
