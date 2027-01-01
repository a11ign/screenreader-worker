// A11-743: THE REAL CAPTURE PATH OVER A REAL CHROMIUM. `captureWithNvda` runs for real, with the real browser-session (CDP) reading a real
// Chromium that holds the fixture page, which opens an aria-modal dialog 2 s after load. Only what needs Windows is stubbed: the screen
// reader and the probes. The stand-in probe walks Tab through CDP with the real `runTabWalk` and marks `walkPresses` as the live walk does,
// so what is asserted is what the capture itself installed, collected and returned. Remove the install or the collect in `capture-core.ts` and it goes red.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as the A11-737 tests do.
import { rs, test } from "@rstest/core";
import assert from "node:assert/strict";

import { collectDialogWatch, installDialogWatch, keepDialogWatchLog, openPageSession } from "./browser-session.ts";
import { captureWithNvda } from "./capture-core.ts";
import { setHoldingTimers } from "./held-timers.ts";
import { PAGE_KEY, TIMER_NAMES } from "./page-clock.ts";
import { isDialogEvent, type DialogEvent } from "./capture-events.ts";
import { cdpSeams, connect, fixturePage, launch, SKIP, until, type Cdp } from "./js-dialog-chromium-harness.ts";
import { runTabWalk } from "./tab-walk.ts";

const world = rs.hoisted(() => {
  // browser-session reads its port when it is first imported, so the env is set before any import runs.
  const port = 30_000 + (process.pid % 20_000);
  process.env.A11Y_CDP_PORT = String(port);
  return { port, url: "", stops: [] as string[], pressTimes: [] as number[], walkClosed: false };
});

rs.mock("./capture-setup.ts", () => ({
  finishLater: () => undefined,
  startTaken: () => ({ notPreparedBecause: null, preparedAgeMs: 0, waitedMs: 0, partsMs: {} }),
  openPage: async () => {
    const cdp = await connect(world.port);
    await cdp.send("Page.enable");
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await cdp.send("Page.navigate", { url: world.url });
    await until("the page to load", 10_000, async () => (await cdp.evaluate("document.readyState")) === "complete");
    cdp.close();
    return {};
  },
  openFrozenPage: async () => ({ browser: {}, guard: null }),
  assertLandedOnRequestedPage: async () => undefined,
  assertPageWasServed: async () => undefined,
  waitForPageToSettle: async () => undefined,
  focusBrowserWindow: async () => undefined,
  startScreenReader: async () => false,
  ensureSpeechChannel: async () => undefined,
  resetSpeechLogs: async () => undefined,
  waitForDocument: async (diag: { mark: (event: string, info?: object) => void }) => { diag.mark("documentReady", { ok: true }); return "Title"; },
  requestedPageTitle: async () => null,
  refreshBrowseBuffer: async () => undefined,
  anchorToTop: async () => undefined,
  markBufferQuiet: async () => undefined,
  markDocumentFocus: async () => undefined,
  recordStartupHealth: async () => undefined,
  readWithRetry: async () => ["Title", "heading, Shop"],
  failIfBrowserLost: async () => undefined,
  stopAndCleanup: async () => undefined,
  errMsg: (error: Error) => error.message,
}));
rs.mock("./pointer.ts", () => ({ parkPointer: async () => undefined }));
rs.mock("./structure-self-check.ts", () => ({ failIfStructureSweepsSkipped: () => undefined }));
rs.mock("./read-through-uia.ts", () => ({ failIfReadThroughUia: () => undefined }));
rs.mock("./capture-probes.ts", () => ({
  enterAndMarkSealedModal: async () => ({}),
  navigateByStructureThenAudit: async ({ diag }: { diag: { mark: (event: string, info?: object) => void } }) => {
    const cdp = await connect(world.port);
    try {
      const hold = () => until("the page's dialog", 5_000, async () => (await cdp.evaluate("!!document.querySelector('[role=dialog]')")) === true);
      const walk = await runTabWalk(cdpSeams(cdp, hold), Date.now() + 60_000, 8);
      world.stops = walk.stops;
      world.pressTimes = walk.pressTimes;
      diag.mark("walkPresses", { pressTimes: walk.pressTimes, walkEndedAtMs: walk.walkEndedAtMs });
      await cdp.evaluate("document.getElementById('close').click()");
      await until("the dialog to go", 5_000, async () => (await cdp.evaluate("!document.querySelector('[role=dialog]')")) === true);
    } finally { cdp.close(); }
    return { structure: {}, interaction: {}, media: null, formInputs: null, observed: {} };
  },
}));

test.skipIf(Boolean(SKIP))("the real capture returns dialogOpened at step 3 for a dialog the page opens 2 s after load, and dialogClosed when it goes", { timeout: 90_000 }, async () => {
  const page = await fixturePage("dialog-mid-walk", "opens-after-2s.html");
  world.url = page.url;
  const browser = await launch("about:blank", world.port);
  try {
    const result = await captureWithNvda(page.url, {}) as { dialogEvents: DialogEvent[] | null; diagnostics: { event: string; opened?: { atEpochMs: number }[] }[] };
    const events = result.dialogEvents!;
    assert.ok(events, "the capture returned dialogEvents");
    const opened = events.filter((e) => e.event === "dialogOpened");
    assert.equal(opened.length, 1);
    assert.deepEqual({ ...opened[0], atMs: undefined }, {
      event: "dialogOpened", step: 3, atMs: undefined, role: "dialog", name: "Join our list", modal: true, focusMovedIn: true, trigger: "timer",
    });
    assert.deepEqual(world.stops.slice(0, 3), ["Link one", "Link two", "Link three"]);
    assert.ok(world.stops.slice(3).every((stop) => ["Email address", "Sign up", "Close"].includes(stop)), `the walk is held in the dialog: ${world.stops.join(" | ")}`);
    const closed = events.filter((e) => e.event === "dialogClosed");
    assert.equal(closed.length, 1);
    assert.equal(closed[0].name, "Join our list");
    assert.ok(closed[0].atMs > opened[0].atMs);
    assert.ok(events.every(isDialogEvent));
    const mark = result.diagnostics.find((entry) => entry.event === "dialogWatch");
    assert.ok(mark, "the capture marked dialogWatch");
    const gapMs = world.pressTimes[3] - mark.opened![0].atEpochMs;
    assert.ok(gapMs >= 200, `the fourth press is clearly after the dialog: ${gapMs} ms`);
  } finally {
    await browser.stop();
    await page.close();
  }
});

/** How late `delayReply` makes the page's answer, after the page has read its clock. */
const REPLY_DELAY_MS = 300;

/** DevTools runs an enumerable getter while it serialises the reply, so this holds the reply back and not the clock read. */
const delayReply = (method: "collect" | "peek") => `(() => {
  const watch = window.__a11yDialogWatch;
  const read = watch.${method};
  watch.${method} = () => {
    const log = read();
    const spin = () => { const until = performance.now() + ${REPLY_DELAY_MS}; while (performance.now() < until); return 0; };
    Object.defineProperty(log[0], "slow", { enumerable: true, get: spin });
    return log;
  };
})()`;

/** The fixture with its dialog open and watched; `openedAtMs` is the page's own time of the opening. */
async function withOpenedDialog(run: (cdp: Cdp, openedAtMs: number) => Promise<void>) {
  const page = await fixturePage("dialog-mid-walk", "opens-after-2s.html");
  const browser = await launch("about:blank", world.port);
  try {
    const cdp = await connect(world.port);
    await cdp.send("Page.enable");
    await cdp.send("Page.navigate", { url: page.url });
    await until("the page to load", 10_000, async () => (await cdp.evaluate("document.readyState")) === "complete");
    assert.equal((await installDialogWatch()).installed, true);
    await until("the page's dialog", 10_000, async () => (await cdp.evaluate("window.__a11yDialogWatch.peek().length")) === 1);
    const openedAtMs: number = await cdp.evaluate("window.__a11yDialogWatch.peek()[0].atEpochMs");
    await run(cdp, openedAtMs);
    cdp.close();
  } finally {
    await browser.stop();
    await page.close();
  }
}

/** The page's clock and the worker's are one machine's here, so an entry placed well is at the page's own time. */
const assertPlacedAt = (atEpochMs: number, openedAtMs: number) =>
  assert.ok(Math.abs(atEpochMs - openedAtMs) <= 100, `placed ${atEpochMs - openedAtMs} ms from the opening`);

test.skipIf(Boolean(SKIP))("a slow reply does not move a dialog's time", { timeout: 90_000 }, async () => {
  await withOpenedDialog(async (cdp, openedAtMs) => {
    await cdp.evaluate(delayReply("collect"));
    const { entries } = await collectDialogWatch();
    assertPlacedAt(entries![0].atEpochMs, openedAtMs);
  });
});

test.skipIf(Boolean(SKIP))("a slow reply does not move the time of an entry kept before a route change", { timeout: 90_000 }, async () => {
  await withOpenedDialog(async (cdp, openedAtMs) => {
    await cdp.evaluate(delayReply("peek"));
    await keepDialogWatchLog();
    await cdp.evaluate("delete window.__a11yDialogWatch"); // as the next document: the collect answers from the kept log
    const { entries } = await collectDialogWatch();
    assertPlacedAt(entries![0].atEpochMs, openedAtMs);
  });
});

/** A session whose page cannot be asked its clock: it throws, or answers with no number, as an expression that threw does. */
const unanswering = (answer: () => Promise<unknown>, closed: { count: number }): typeof openPageSession => () => ({
  ...openPageSession(), evaluate: answer, close: () => { closed.count += 1; },
});

test.skipIf(Boolean(SKIP))("a clock that cannot be sampled places entries from the reply's arrival, and loses none", { timeout: 90_000 }, async () => {
  // Each takes as long to fail as a slow reply: the entry is placed from when the log arrived, not from when the sampling gave up.
  const slowly = () => new Promise((resolve) => setTimeout(resolve, REPLY_DELAY_MS));
  const failures = [async () => { await slowly(); throw new Error("CDP: no reply"); }, async () => { await slowly(); return undefined; }];
  for (const answer of failures) {
    await withOpenedDialog(async (_cdp, openedAtMs) => {
      const closed = { count: 0 };
      const { entries, error } = await collectDialogWatch(unanswering(answer, closed));
      assert.equal(error, undefined);
      assert.deepEqual(entries?.map((entry) => [entry.kind, entry.name]), [["opened", "Join our list"]]);
      assertPlacedAt(entries![0].atEpochMs, openedAtMs);
      assert.equal(closed.count, 1, "the sampling socket is closed");
    });
  }
});

/** A real session that counts how often the page's clock was asked through it. */
const counting = (asked: { count: number }): typeof openPageSession => () => {
  const session = openPageSession();
  return { ...session, evaluate: (expression) => { asked.count += 1; return session.evaluate(expression); } };
};

/** A real session whose page stops answering after its first two clock samples. */
const failingOnTheThird: typeof openPageSession = () => {
  const session = openPageSession();
  let asked = 0;
  return { ...session, evaluate: async (expression) => { asked += 1; if (asked > 2) throw new Error("CDP: no reply"); return session.evaluate(expression); } };
};

test.skipIf(Boolean(SKIP))("a sample that fails does not discard the ones taken before it", { timeout: 90_000 }, async () => {
  await withOpenedDialog(async (cdp, openedAtMs) => {
    await cdp.evaluate(delayReply("collect"));
    const { entries } = await collectDialogWatch(failingOnTheThird);
    assertPlacedAt(entries![0].atEpochMs, openedAtMs);
  });
});

test.skipIf(Boolean(SKIP))("the page's clock is asked five times for a log with entries, and not at all for an empty one", { timeout: 90_000 }, async () => {
  await withOpenedDialog(async () => {
    const asked = { count: 0 };
    await collectDialogWatch(counting(asked));
    assert.equal(asked.count, 5);
  });
  const browser = await launch("about:blank", world.port);
  try {
    assert.equal((await installDialogWatch()).installed, true);
    const asked = { count: 0 };
    const { entries } = await collectDialogWatch(counting(asked));
    assert.deepEqual(entries, []);
    assert.equal(asked.count, 0);
  } finally {
    await browser.stop();
  }
});

/** As a held page (A11-985): its own `performance` stands still, and the real one is kept where `withRealTimers` looks. */
const HOLD_PAGE_CLOCK = `(() => {
  const names = ${JSON.stringify([...TIMER_NAMES, "performance"])};
  window.${PAGE_KEY} = { real: Object.fromEntries(names.map((name) => [name, window[name]])) };
  Object.defineProperty(window, "performance", { configurable: true, value: { timeOrigin: 0, now: () => 0 } });
})()`;

test.skipIf(Boolean(SKIP))("a held page's clock is sampled by its real performance", { timeout: 90_000 }, async () => {
  setHoldingTimers(true);
  try {
    await withOpenedDialog(async (cdp, openedAtMs) => {
      await cdp.evaluate(HOLD_PAGE_CLOCK);
      const { entries } = await collectDialogWatch();
      assertPlacedAt(entries![0].atEpochMs, openedAtMs);
    });
  } finally {
    setHoldingTimers(false);
  }
});
