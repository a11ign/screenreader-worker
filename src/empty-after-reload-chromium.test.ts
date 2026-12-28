/**
 * A RELOAD THAT LEAVES THE PAGE EMPTY, against a real Chromium (A11-943): the worker's own navigation, calming, listeners and
 * `tabbableCount` over a page that empties itself on every load after the first. SKIPS, WITH ITS REASON, where no Chromium can start.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { rs } from "@rstest/core";

// Read by `browser-session.ts` as it is imported, so it is set before any import of it. Below Linux's ephemeral range.
rs.hoisted(() => { process.env.A11Y_CDP_PORT = String(20_000 + (process.pid % 10_000)); });

import {
  calmPage, CDP_PORT, currentPageUrl, endCaptureUrls, installDialogWatch, installFocusEventLog, installPageStateWatch, navigateExisting, setExpectedPageUrl, tabbableCount,
} from "./browser-session.ts";
import { launch, SKIP } from "./js-dialog-chromium-harness.ts";
import { reloadBeforeWalk, type WalkStartReloadSeams } from "./walk-start-reload.ts";

const PAGE = readFileSync(join(import.meta.dirname, "fixtures", "empty-after-reload", "index.html"));

const REAL_SEAMS: WalkStartReloadSeams = {
  tabbableCount, currentPageUrl, navigate: navigateExisting, calm: calmPage,
  settle: async () => undefined, prepare: async () => undefined, refreshBuffer: async () => undefined,
  installFocusListener: installFocusEventLog, installDialogWatch, installPageWatch: installPageStateWatch, sleep, now: Date.now,
};

/**
 * A11-1086: for a page that stays empty, the reload's 10 s poll runs on a clock that stands in, through the seams it already has: a poll moves it by
 * the time asked for and waits 1 ms. The browser and its reads stay real.
 */
function standInSeams(): WalkStartReloadSeams {
  let clockMs = 0;
  return { ...REAL_SEAMS, sleep: async (ms) => { clockMs += ms; await sleep(1); }, now: () => clockMs };
}

async function reloadOnce(path: string, seams = REAL_SEAMS) {
  const server: Server = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(PAGE); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${path}`;
  const browser = await launch(url, CDP_PORT);
  try {
    setExpectedPageUrl(url);
    const deadline = Date.now() + 20_000;
    while (await tabbableCount() !== 3 && Date.now() < deadline) await sleep(100);
    const atLoad = await tabbableCount();
    const record = await reloadBeforeWalk({ count: atLoad, url }, seams, { force: true });
    return { atLoad, record };
  } finally {
    endCaptureUrls();
    await browser.stop();
    await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
  }
}

test("a page that empties and refills after a reload is read full", { skip: SKIP, timeout: 90_000 }, async () => {
  const { atLoad, record } = await reloadOnce("");
  assert.equal(atLoad, 3, "positive control: the first load holds three tab stops");
  assert.deepEqual({ afterReload: record.afterReload, error: record.error }, { afterReload: 3, error: null });
});

test("a page that stays empty after a reload is reported as such", { skip: SKIP, timeout: 90_000 }, async () => {
  const seams = standInSeams();
  const { record } = await reloadOnce("?stays", seams);
  assert.equal(record.afterReload, 0);
  assert.equal(record.error, "the reloaded page held 0 tab stops after 10 s, where the load held 3");
  assert.equal(record.stayedEmpty, true);
  assert.equal(seams.now(), 10_000, "given up at 10 s of polls, not before and not after");
});
