// A11-1126: a paced capture of a page that changes its words with time, in a real Chromium, with our session and the fake
// add-on, whose speech is the page's own text at the key. No speech claim.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start.
import { afterAll, beforeAll, test } from "@rstest/core";
import assert from "node:assert/strict";

import { createDiagnostics } from "../capture-pure.ts";
import { connect, fixturePage, launch, SKIP, until, type Cdp } from "../js-dialog-chromium-harness.ts";
import { withPageClock } from "../page-clock-session.ts";
import { FakeAddon, gesture, scriptDone, settled, speech } from "./fake-addon.ts";
import { atOwnPace, type OwnPace } from "./pace.ts";
import { ownNvdaSession } from "./session.ts";

let site: Awaited<ReturnType<typeof fixturePage>>;
let browser: Awaited<ReturnType<typeof launch>>;
let page: Cdp;

beforeAll(async () => {
  if (SKIP) return;
  site = await fixturePage("own-pace", "changing-words.html");
  browser = await launch();
  page = await connect(browser.port);
});
afterAll(async () => {
  page?.close();
  await browser?.stop();
  await site?.close();
});

/** Loads the page, waits for it, and says so. The age counts from here, so a slow load takes nothing from a hold. */
async function load(mark: (event: string, info: Record<string, unknown>) => void): Promise<void> {
  await page.send("Page.navigate", { url: site.url });
  await until("the page", 10_000, async () => (await page.evaluate(`location.href === ${JSON.stringify(site.url)} && document.readyState === "complete"`)) === true);
  mark("pageSettled", { waitedMs: 0 });
}

/** What one arrow says after each of two loads. */
async function read(pace: OwnPace | undefined): Promise<string[]> {
  const addon = new FakeAddon();
  addon.reply = () => {
    void page.evaluate("document.getElementById('words').textContent").then((words: string) => {
      for (const event of [gesture, speech([words]), scriptDone, settled]) addon.send(event);
    });
    return [];
  };
  const session = ownNvdaSession({ installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" },
    { start: addon.start, bounds: { gestureMs: 5_000, scriptMs: 5_000, pingMs: 5_000 } });
  await session.start();
  // As the real add-on does: a key held for seconds is not the add-on going silent.
  const heartbeat = setInterval(() => addon.send({ type: "heartbeat" }), 500);
  try {
    await atOwnPace(pace, createDiagnostics(), async (diag) => {
      const paced = withPageClock(session, () => null);
      for (let loaded = 0; loaded < 2; loaded += 1) {
        await load(diag.mark);
        await paced.next();
      }
    });
    return await session.spokenPhraseLog();
  } finally {
    clearInterval(heartbeat);
    await session.stop();
  }
}

// Each load's key is held until the page is 1.6 s old, past the 1.2 s at which it changes its words.
const HELD_MS = 1_600;
const PACE: OwnPace = { checkpoints: [
  { event: "pageSettled", nth: 1, ageMs: HELD_MS, spanMs: 0, keys: 1 },
  { event: "pageSettled", nth: 2, ageMs: HELD_MS, spanMs: 0, keys: 1 },
  { event: "done", nth: 1, ageMs: 0, spanMs: 0, keys: 0 },
] };
const OPTIONS = { timeout: 30_000 };
const browserTest = test.skipIf(Boolean(SKIP));

browserTest("unpaced reads the early words, after both loads", OPTIONS, async () => {
  assert.deepEqual(await read(undefined), ["early words", "early words"]);
});

browserTest("paced reads the later ones, after the second load as after the first", OPTIONS, async () => {
  const from = Date.now();
  assert.deepEqual(await read(PACE), ["later words", "later words"]);
  // The age started again at the second load: counted from the first, the second key would have gone at once.
  assert.ok(Date.now() - from >= 2 * HELD_MS, `${Date.now() - from} ms`);
});
