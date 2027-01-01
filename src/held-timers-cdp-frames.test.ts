// A HELD PAGE AGAINST A REAL CHROMIUM (A11-1104): documents whose move cannot wait for a frame or for a callback, and
// the changes the preparation itself causes.
//
// The hold is opened alone, without the guard: the guard's preparation waits for the network between every slice and
// takes over 4 s of real time, and nothing here is about the network. `-cdp` and `-walks` run the whole guard.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as `frozen-page-cdp.test.ts` does.
import { test } from "node:test";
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
  test(`a frame that is not rendered (${kind}) does not hold up the opening or an input`, { skip: SKIP, timeout: 60_000 }, async () => {
    await held(`unrendered.html#${kind}`, async ({ input, end }) => {
      await input();
      const mark = await end();
      assert.deepEqual(verdictOf(mark), COUNTS);
      assert.deepEqual(mark.documents.filter((d: Json) => d.path.startsWith("text/html")).map((d: Json) => d.movedMs), [4_000], "the frame stays in the record");
    });
  });
}

test("a frame that is rendered after all gets frames again, and what is told with a frame is told", { skip: SKIP, timeout: 60_000 }, async () => {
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

test("a frame whose scripts cannot run does not hold up the opening or an input", { skip: SKIP, timeout: 60_000 }, async () => {
  await held("no-scripts.html", async ({ input, end }) => {
    await input();
    const mark = await end();
    assert.deepEqual(verdictOf(mark), COUNTS);
    assert.deepEqual(mark.documents.map((d: Json) => d.movedMs), [4_000, 4_000]);
  });
});

test("what the preparation of a reloaded document causes is not unprompted", { skip: SKIP, timeout: 60_000 }, async () => {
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

test("the same changes after the preparation are a page that kept changing", { skip: SKIP, timeout: 60_000 }, async () => {
  await held("on-scroll.html", async ({ page, end }) => {
    await page.evaluate("fill()");
    assert.deepEqual((await end()).voidReasons, ["keptChanging"]);
  });
});

test("one long task of the page's own, 3 s of it, is paid without a ceiling", { skip: SKIP, timeout: 60_000 }, async () => {
  await held("input.html", async ({ page, input, end }) => {
    await page.evaluate("setTimeout(() => { const at = __a11yHeld.real.performance.now(); while (__a11yHeld.real.performance.now() - at < 3000); }, 50)");
    await input();
    const mark = await end();
    assert.deepEqual([...verdictOf(mark), mark.clock.movedMs], [...COUNTS, 4_000]);
  });
});

test("a timer that is due again each time the clock creeps does not keep an input's move from starting", { skip: SKIP, timeout: 60_000 }, async () => {
  await held("spinning-timer.html", async ({ page, input, end }) => {
    await page.evaluate("void setTimeout(turn, 0)");
    await input();
    assert.deepEqual(verdictOf(await end()), COUNTS);
  });
});

test("what the clock crept past runs before a zero delay asked for after it, in the order it fell due, and no more", { skip: SKIP, timeout: 60_000 }, async () => {
  await held("spinning-timer.html", async ({ page }) => {
    await page.evaluate("window.order = []; const after = (name, ms) => setTimeout(() => order.push(name), ms); after('second', 20); after('first', 10); after('not due', 10000); for (let i = 0; i < 50000; i++) performance.now(); void after('zero', 0)");
    await until("the zero delay", 5_000, async () => (await page.evaluate("order.includes('zero')")) === true);
    await pause(200); // real time, for a timer that runs after it
    assert.equal(await page.evaluate("order.join()"), "first,second,zero");
  });
});

// What the page reports, not the verdict: a move that reaches its ceiling takes 5 s, and held-timers.test.ts has which reason it gets.
test("a page reports its frame callbacks piled up over the limit, and no longer once they are cancelled or run", { skip: SKIP, timeout: 60_000 }, async () => {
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

// ONE FRAME IS ONE PASS (A11-1251): from every side of the rule.

test("frames asked by real tasks wait while the clock stands, and the next move runs the pile in one pass", { skip: SKIP, timeout: 60_000 }, async () => {
  await held("asks-for-frames.html", async ({ page, input, end }) => {
    await page.evaluate("askFromTasks(true)");
    await until("a pile far over the limit", 10_000, async () => ((await page.evaluate("asked")) as number) > 20_000);
    assert.equal(await page.evaluate("ran"), 0, "none runs while the clock stands");
    const before = await page.evaluate("asked") as number;
    await input();
    await page.evaluate("askFromTasks(false)");
    assert.ok(await page.evaluate(`stamps.filter((at) => at === stamps[0]).length >= ${before}`), "one timestamp for all that waited");
    const mark = await end();
    assert.deepEqual(verdictOf(mark), COUNTS);
    assert.equal(mark.documents[0].movedMs, 4_000);
  });
});

test("a frame that is not rendered runs its pile by the same rule", { skip: SKIP, timeout: 60_000 }, async () => {
  await held("asks-for-frames.html", async ({ page, input, end }) => {
    const child = "document.querySelector('iframe').contentWindow";
    await page.evaluate("const other = document.createElement('iframe'); other.style.display = 'none'; other.src = 'asks-for-frames.html'; document.body.append(other)");
    await until("the frame", 10_000, async () => (await page.evaluate(`Boolean(${child}.askFromTasks)`)) === true);
    await input(); // its opening is over once an input's move has run in it
    await page.evaluate(`${child}.askFromTasks(true)`);
    await until("a pile far over the limit", 10_000, async () => ((await page.evaluate(`${child}.asked`)) as number) > 5_000);
    assert.equal(await page.evaluate(`${child}.ran`), 0);
    await input();
    await page.evaluate(`${child}.askFromTasks(false)`);
    assert.ok(((await page.evaluate(`${child}.ran`)) as number) > 5_000);
    assert.deepEqual(verdictOf(await end()), COUNTS);
  });
});

test("inside one frame: the order asked, promises between callbacks, a cancel, a throw, and the next frame", { skip: SKIP, timeout: 60_000 }, async () => {
  await held("input.html", async ({ page, input }) => {
    await page.evaluate(`window.seen = []; window.at = {};
      let cancelled;
      requestAnimationFrame((now) => {
        at.first = now;
        seen.push("first");
        Promise.resolve().then(() => seen.push("promise"));
        cancelAnimationFrame(cancelled);
        requestAnimationFrame((later) => { at.next = later; seen.push("next frame"); });
      });
      cancelled = requestAnimationFrame(() => seen.push("cancelled"));
      requestAnimationFrame(() => { throw new Error("one callback's own"); });
      requestAnimationFrame((now) => { at.last = now; seen.push("last"); });`);
    await input();
    assert.deepEqual(await page.evaluate("seen"), ["first", "promise", "last", "next frame"]);
    const { first, last, next } = await page.evaluate("at") as Record<string, number>;
    assert.deepEqual([last - first, next - first], [0, 16]);
  });
});

test("timers and frames due at different times keep their order", { skip: SKIP, timeout: 60_000 }, async () => {
  await held("input.html", async ({ page, input }) => {
    await page.evaluate("window.seen = []; setTimeout(() => seen.push('12 ms'), 12); requestAnimationFrame(() => seen.push('frame at 8 ms')); setTimeout(() => seen.push('4 ms'), 4)");
    await input();
    assert.deepEqual(await page.evaluate("seen"), ["4 ms", "frame at 8 ms", "12 ms"]);
  });
});

test("a frame the clock crept past runs at a zero delay, with its timestamp", { skip: SKIP, timeout: 60_000 }, async () => {
  await held("input.html", async ({ page }) => {
    await page.evaluate("window.seen = []; requestAnimationFrame((at) => seen.push(typeof at)); for (let i = 0; i < 50000; i++) performance.now(); setTimeout(() => seen.push('zero'), 0)");
    await until("the zero delay", 5_000, async () => ((await page.evaluate("seen.length")) as number) === 2);
    assert.deepEqual(await page.evaluate("seen"), ["number", "zero"]);
  });
});

test("a pile too slow for the move's ceiling ends it as slow, and what has not run goes on waiting", { skip: SKIP, timeout: 60_000 }, async () => {
  await held("input.html", async ({ page, input, end }) => {
    await page.evaluate("window.ran = 0; for (let i = 0; i < 4000; i++) requestAnimationFrame(() => { const at = __a11yHeld.real.performance.now(); while (__a11yHeld.real.performance.now() - at < 3); ran++; })");
    await input();
    const ran = await page.evaluate("ran") as number;
    const mark = await end();
    assert.deepEqual([mark.voidReasons, mark.ceilings[0].why], [["framesPiledUp"], "slow"]);
    assert.equal(mark.documents[0].parked.frameLoops, 4_000 - ran);
  });
});

// THE CLOCK DOES NOT PASS A MEDIA LOAD THAT IS UNDER WAY (A11-1251).

const orderOf = async (page: Cdp) => await page.evaluate("order") as string[];
const givenUpOf = (mark: Json) => mark.documents.map((d: Json) => d.mediaGivenUp);

for (const [how, url, options, ended] of [
  ["a load that fails late", "late.mp4", "{}", "error"],
  ["a load that fails late on its source child", "late.mp4", "{ asSource: true }", "error"],
  ["a load that succeeds late", "late.wav", "{}", "loaded"],
] as const) {
  test(`${how} ends before a timer that is due after it started`, { skip: SKIP, timeout: 60_000 }, async () => {
    await held("media-load.html", async ({ page, input, end }) => {
      await page.evaluate(`void load("${url}", ${options})`);
      await input();
      assert.deepEqual(await orderOf(page), [ended, "timer"]);
      const mark = await end();
      assert.deepEqual([...verdictOf(mark), givenUpOf(mark)], [...COUNTS, [0]]);
    });
  });
}

test("a load that never ends is given up on once, and counted", { skip: SKIP, timeout: 60_000 }, async () => {
  await held("media-load.html", async ({ page, input, end }) => {
    await page.evaluate("void load('never.mp4')");
    const started = Date.now();
    await input();
    const first = Date.now() - started;
    assert.ok(first >= 1_000 && first < 4_000, `waited ${first} ms`);
    assert.deepEqual(await orderOf(page), ["timer"]);
    await input();
    assert.ok(Date.now() - started - first < 900, "not waited for again");
    const mark = await end();
    assert.deepEqual([...verdictOf(mark), givenUpOf(mark)], [...COUNTS, [1]]);
  });
});

test("a failing load the page starts again at once has one limit, not one for each try", { skip: SKIP, timeout: 60_000 }, async () => {
  await held("media-load.html", async ({ page, input, end }) => {
    await page.evaluate("void load('late.mp4', { retry: true })");
    await input();
    assert.equal((await orderOf(page)).at(-1), "error", "the page still tries");
    assert.ok((await orderOf(page)).includes("timer"), "and the clock went on");
    const mark = await end();
    assert.deepEqual([...verdictOf(mark), givenUpOf(mark)], [...COUNTS, [1]]);
  });
});

test("an element that loaded has a new limit for its next load", { skip: SKIP, timeout: 60_000 }, async () => {
  await held("media-load.html", async ({ page, input, end }) => {
    await page.evaluate("window.video = load('late.wav')");
    await input();
    for (const next of [2, 3, 4, 5]) {
      await page.evaluate(`video.src = "late.wav?${next}"; video.load()`);
      await input();
    }
    assert.equal((await orderOf(page)).filter((what) => what === "loaded").length, 5);
    assert.deepEqual(givenUpOf(await end()), [0], "five loads of 300 ms each are over one limit in sum");
  });
});
