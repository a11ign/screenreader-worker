// A HELD PAGE AGAINST A REAL CHROMIUM (A11-1104): documents whose move cannot wait for a frame or for a callback, and
// the changes the preparation itself causes.
//
// The hold is opened alone, without the guard: the guard's preparation waits for the network between every slice and
// takes over 4 s of real time, and nothing here is about the network. `-cdp` and `-walks` run the whole guard.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as `frozen-page-cdp.test.ts` does.
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { DEFAULT_FROZEN_CLOCK } from "./frozen-page.ts";
import { AFTER_SCROLL_MS, createTimerHold, OPENING_MS } from "./held-timers.ts";
import { pause, press, site } from "./held-timers-harness.ts";
import { connect, launch, SKIP, until, type Cdp, type Json } from "./js-dialog-chromium-harness.ts";
import { pageClockSource } from "./page-clock.ts";

type Open = {
  page: Cdp;
  prepare: (between?: () => Promise<unknown>) => Promise<void>;
  reload: () => Promise<void>;
  input: () => Promise<void>;
  /** Writes the `timersHeld` mark and answers it. */
  end: () => Promise<Json>;
};

/** `fixture` held, loaded and prepared. */
async function held(fixture: string, body: (open: Open) => Promise<void>) {
  const copy = await site();
  const browser = await launch();
  try {
    let onEvent: (message: Json) => void = () => {};
    const page = await connect(browser.port, undefined, (message) => onEvent(message));
    const hold = createTimerHold({ send: page.send, now: Date.now, sleep: async (ms) => { await pause(ms); } });
    onEvent = hold.handle;
    await page.send("Page.enable");
    await hold.install();
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: pageClockSource(DEFAULT_FROZEN_CLOCK) });
    const loaded = () => until("the document", 10_000, async () =>
      (await page.evaluate("!window.before && location.protocol === 'http:' && document.readyState === 'complete'").catch(() => false)) === true);
    /** The two moves of the guard's preparation, with what its scroll pass would do between them. */
    const prepare = async (between: () => Promise<unknown> = async () => {}) => {
      await hold.clock.openingMove(OPENING_MS, async () => {});
      await between();
      await hold.clock.openingMove(OPENING_MS + AFTER_SCROLL_MS, async () => {});
      await hold.clock.startWatching();
    };
    await page.send("Page.navigate", { url: `${copy.url}${fixture}` });
    await loaded();
    await prepare();
    await body({
      page, prepare,
      reload: async () => {
        await page.evaluate("window.before = true");
        await page.send("Page.reload");
        await loaded();
      },
      input: async () => { await press(page, "a", 65, "a"); await hold.clock.pay(); },
      end: async () => {
        let mark: Json;
        await hold.writeMark({ targetsByType: () => ({}), mark: (_event, detail) => { mark = detail; } });
        return mark;
      },
    });
    page.close();
  } finally {
    await browser.stop();
    await copy.close();
  }
}

const verdictOf = (mark: Json) => [mark.void, mark.voidReasons, mark.ceilings];
const COUNTS = [false, [], undefined];

// A 0x0 frame of this kind is still given frames by Chromium, so it is not one of these.
for (const kind of ["none", "below"]) {
  test.skipIf(Boolean(SKIP))(`a frame that is not rendered (${kind}) does not hold up the opening or an input`, { timeout: 60_000 }, async () => {
    await held(`unrendered.html#${kind}`, async ({ input, end }) => {
      await input();
      const mark = await end();
      assert.deepEqual(verdictOf(mark), COUNTS);
      assert.deepEqual(mark.documents.filter((d: Json) => d.path.startsWith("text/html")).map((d: Json) => d.movedMs), [4_000], "the frame stays in the record");
    });
  });
}

test.skipIf(Boolean(SKIP))("a frame that is rendered after all gets frames again, and what is told with a frame is told", { timeout: 60_000 }, async () => {
  await held("unrendered.html#below", async ({ page, input, end }) => {
    const seen = async () => (await page.evaluate("seen")) as number;
    await input();
    const unrendered = await seen();
    assert.ok(unrendered <= 2, `not rendered, told ${unrendered} times`);
    await page.evaluate("document.querySelector('iframe').scrollIntoView()");
    await pause(500); // real time, for the frame that was asked for to arrive
    const shown = await seen();
    await input();
    await until("a frame for each slice of the move", 5_000, async () => (await seen()) >= shown + 8);
    assert.equal((await end()).ceilings, undefined);
  });
});

test.skipIf(Boolean(SKIP))("a frame whose scripts cannot run does not hold up the opening or an input", { timeout: 60_000 }, async () => {
  await held("no-scripts.html", async ({ input, end }) => {
    await input();
    const mark = await end();
    assert.deepEqual(verdictOf(mark), COUNTS);
    assert.deepEqual(mark.documents.map((d: Json) => d.movedMs), [4_000, 4_000]);
  });
});

test.skipIf(Boolean(SKIP))("what the preparation of a reloaded document causes is not unprompted", { timeout: 60_000 }, async () => {
  await held("on-scroll.html", async ({ page, reload, prepare, end }) => {
    await reload();
    await prepare(async () => {
      await page.evaluate("scrollTo(0, 3000)");
      await until("the list the scroll fills", 5_000, async () => (await page.evaluate("document.querySelectorAll('i').length")) === 1_100);
    });
    await page.evaluate("document.body.append('later')");
    const mark = await end();
    const { count, first } = mark.documents.at(-1).changes.unprompted;
    assert.deepEqual([...verdictOf(mark), count, first.length], [...COUNTS, 1, 1], "what comes after is counted, and listed");
  });
});

test.skipIf(Boolean(SKIP))("the same changes after the preparation are a page that kept changing", { timeout: 60_000 }, async () => {
  await held("on-scroll.html", async ({ page, end }) => {
    await page.evaluate("fill()");
    assert.deepEqual((await end()).voidReasons, ["keptChanging"]);
  });
});

test.skipIf(Boolean(SKIP))("one long task of the page's own, 3 s of it, is paid without a ceiling", { timeout: 60_000 }, async () => {
  await held("input.html", async ({ page, input, end }) => {
    await page.evaluate("setTimeout(() => { const at = __a11yHeld.real.performance.now(); while (__a11yHeld.real.performance.now() - at < 3000); }, 50)");
    await input();
    const mark = await end();
    assert.deepEqual([...verdictOf(mark), mark.clock.movedMs], [...COUNTS, 4_000]);
  });
});

test.skipIf(Boolean(SKIP))("a timer that is due again each time the clock creeps does not keep an input's move from starting", { timeout: 60_000 }, async () => {
  await held("spinning-timer.html", async ({ page, input, end }) => {
    await page.evaluate("void setTimeout(turn, 0)");
    await input();
    assert.deepEqual(verdictOf(await end()), COUNTS);
  });
});

test.skipIf(Boolean(SKIP))("what the clock crept past runs before a zero delay asked for after it, in the order it fell due, and no more", { timeout: 60_000 }, async () => {
  await held("spinning-timer.html", async ({ page }) => {
    await page.evaluate("window.order = []; const after = (name, ms) => setTimeout(() => order.push(name), ms); after('second', 20); after('first', 10); after('not due', 10000); for (let i = 0; i < 50000; i++) performance.now(); void after('zero', 0)");
    await until("the zero delay", 5_000, async () => (await page.evaluate("order.includes('zero')")) === true);
    await pause(200); // real time, for a timer that runs after it
    assert.equal(await page.evaluate("order.join()"), "first,second,zero");
  });
});

// What the page reports, not the verdict: a move that reaches its ceiling takes 5 s, and held-timers.test.ts has which reason it gets.
test.skipIf(Boolean(SKIP))("a page reports its frame callbacks piled up over the limit, and no longer once they are cancelled or run", { timeout: 60_000 }, async () => {
  const ask = (count: number, then = "") => `window.ids = Array.from({ length: ${count} }, () => requestAnimationFrame(() => {})); ${then}`;
  const cases = [
    { script: ask(1_000), piled: false, piles: 0 },
    { script: ask(1_001), piled: true, piles: 1 },
    { script: ask(1_001, "cancelAnimationFrame(ids.pop()); clearTimeout(ids.pop());"), piled: false, piles: 1 },
    { script: ask(1_001), move: true, piled: false, piles: 1 },
  ];
  for (const { script, move, piled, piles } of cases) {
    await held("input.html", async ({ page, input, end }) => {
      await page.evaluate(script);
      if (move) await input();
      const [document] = (await end()).documents;
      assert.deepEqual([document.framesPiled, document.framePiles], [piled, piles]);
    });
  }
});
