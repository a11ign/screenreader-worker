// A HELD PAGE AGAINST A REAL CHROMIUM (A11-974, A11-985): its clock moves a fixed amount before the reading and for each
// input, never with real time, the worker's own page scripts keep the real timers, and off is off.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start, as `frozen-page-cdp.test.ts` does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { rs } from "@rstest/core";

import { FOCUS_RESET_EXPRESSION, collectDialogWatch, formInputCensus, installDialogWatch, msSinceScroll, waitForScrollToSettle } from "./browser-session.ts";
import { CALM_PAGE_EXPRESSION } from "./clean-capture.ts";
import { DEFAULT_FROZEN_CLOCK, openFrozenGuard } from "./frozen-page.ts";
import * as hold from "./held-timers.ts";
import { connect, fullChromiumPath, launch, SKIP, until, type Cdp } from "./js-dialog-chromium-harness.ts";
import { withPageClock } from "./page-clock-session.ts";
import type { ScreenReaderSession } from "./screen-reader-session.ts";
import { settledFocusExpression } from "./settled-focus.ts";

const world = rs.hoisted(() => {
  // browser-session reads its port when it is first imported, so the env is set before any import runs.
  const port = 10_000 + ((process.pid + 7_919) % 20_000);
  process.env.A11Y_CDP_PORT = String(port);
  return { port };
});

const FIXTURES = join(import.meta.dirname, "fixtures", "held-timers");

/** The fixtures, with `slow.js` held back so two loads' preparations can take different times. */
async function site(slowMs = 0) {
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? "/").slice(1);
    if (path === "slow.js") { setTimeout(() => { res.writeHead(200, { "content-type": "text/javascript" }); res.end(""); }, slowMs); return; }
    try {
      const body = readFileSync(join(FIXTURES, path));
      res.writeHead(200, { "content-type": "text/html" }); res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}

type Mark = { event: string; detail?: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any -- marks are JSON
type Held = {
  page: Cdp;
  prepare: () => Promise<void>;
  go: (url: string, navigation?: () => Promise<unknown>) => Promise<void>;
  /** Closes the guard and answers its `timersHeld` mark. */
  end: () => Promise<NonNullable<Mark["detail"]>>;
};

/** A guard on a fresh browser with timers held, the page loaded and prepared. */
async function withHeld(url: string, body: (held: Held) => Promise<void>, executable?: string) {
  const browser = await launch("about:blank", world.port, [], executable);
  const marks: Mark[] = [];
  try {
    const guard = await openFrozenGuard({ port: browser.port, host: "127.0.0.1", clock: DEFAULT_FROZEN_CLOCK, holdTimers: true, diag: { mark: (event, detail) => marks.push({ event, detail }) } });
    const page = await connect(browser.port);
    const go = async (to: string, navigation = () => page.send("Page.navigate", { url: to })) => {
      await page.evaluate("window.before = true");
      await navigation();
      await until("the new document", 10_000, async () => (await page.evaluate("!window.before && document.readyState === 'complete'").catch(() => false)));
    };
    await go(url);
    await guard.prepare();
    await body({
      page, go, prepare: guard.prepare,
      end: async () => { await guard.close(); return marks.find((m) => m.event === "timersHeld")!.detail!; },
    });
    page.close();
    await guard.close();
  } finally {
    await browser.stop();
  }
}

const countsOf = (page: Cdp) => page.evaluate("window.counts");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** What the session wrapper does once a key call has returned. Absent before A11-985, so the walk below can run there. */
const pay = async () => { await hold.heldMoves?.()?.pay(); };
const press = async (page: Cdp, key: string, code: number, text?: string) => {
  await page.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, code: key, windowsVirtualKeyCode: code, text });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code });
};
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

test("a slogan, a carousel and what focus starts are the same at each input, for pauses of 0 and 500 ms and a slow load", { skip: SKIP, timeout: 120_000 }, async () => {
  const fast = await walk(0);
  const slow = await walk(500);
  const late = await walk(0, 700);
  assert.deepEqual(slow.states, fast.states);
  assert.deepEqual(late.states, fast.states);
  assert.deepEqual(slow.clocks, fast.clocks, "Date, performance.now and an endless animation too");
  assert.deepEqual(late.clocks, fast.clocks);
  assert.notDeepEqual(fast.states.at(-1), fast.states[0], "the inputs did move the page");
});

test("the five clocks agree after the opening and after each input, and stand still in between", { skip: SKIP, timeout: 90_000 }, async () => {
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

test("a one-shot of 3 s started by a key runs at the third input, and an Enter is paid at once", { skip: SKIP, timeout: 90_000 }, async () => {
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

test("one action with no key is one input, a refocus is none, and a space typed into a field waits for the call", { skip: SKIP, timeout: 90_000 }, async () => {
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

test("animations and transitions with an end are at it when the reading starts, calmed or not", { skip: SKIP, timeout: 90_000 }, async () => {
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

test("a change within 1 s of a key is not unprompted; one without is", { skip: SKIP, timeout: 60_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}input.html`, async ({ page, end }) => {
      await page.evaluate("document.body.append('later')");
      await pause(100);
      await page.evaluate("document.getElementById('b').focus()");
      await press(page, "a", 65, "a");
      await page.evaluate("document.getElementById('menu').setAttribute('data-open', '')");
      await pause(100);
      const [document] = (await end()).documents;
      assert.equal(document.changes.unprompted.count, 1);
      assert.equal(document.changes.unprompted.first[0].text, true);
      assert.deepEqual([document.changes.afterInput.first[0].element, document.changes.afterInput.first[0].attribute], ["div#menu", "data-open"]);
    });
  } finally { await copy.close(); }
});

test("clearing works on running and parked ids, and the runaway-interval rule still holds", { skip: SKIP, timeout: 60_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}ids.html`, async ({ page }) => {
      assert.deepEqual(await page.evaluate("ran"), ["string"]);
      const ids = await page.evaluate("ids") as number[];
      assert.equal(new Set(ids).size, 4, "a parked timer has an id of its own");
      assert.ok(ids.every((id) => id > 0));
      assert.equal(await page.evaluate("cancelAnimationFrame(lastFrame); lastFrame > 0"), true, "a parked frame's id clears too");
      assert.deepEqual(await page.evaluate("armed.map((id) => id > 0)"), [...Array(8).fill(true), ...Array(4).fill(false)]);
    });
  } finally { await copy.close(); }
});

test("a same-process frame and a reload are opened; a document nobody prepares gets 2 s after its load", { skip: SKIP, timeout: 90_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}outer.html`, async ({ page, go, end }) => {
      const framed = "document.querySelector('iframe').contentWindow.counts";
      assert.equal((await page.evaluate(framed) as { interval: number }).interval, 30);
      const opening = async () => until("the opening of a document nobody prepares", 8_000,
        async () => (await page.evaluate("counts.interval")) === 20);
      await go(`${copy.url}loops.html`, () => page.evaluate("document.getElementById('go').click()"));
      await opening();
      await go(`${copy.url}loops.html`, () => page.send("Page.reload"));
      await opening();
      await pause(500);
      assert.equal((await countsOf(page) as { interval: number }).interval, 20);
      await page.evaluate("document.body.append('later')");
      await pause(100);
      const mark = await end();
      assert.equal(mark.documents.at(-1).changes.unprompted.count, 1, "a document nobody prepared is watched too");
      assert.deepEqual(mark.documents.map((d: { path: string; wait: string; movedMs: number }) => [d.path, d.wait, d.movedMs]),
        [["/outer.html", "still", 3_000], ["/loops.html", "still", 3_000], ["/loops.html", "notWaited", 2_000], ["/loops.html", "notWaited", 2_000]]);
      assert.equal(mark.workers, 0);
      assert.equal(mark.outOfProcessFrames, 0);
    });
  } finally { await copy.close(); }
});

test("the worker's own page scripts keep the real timers: the scroll wait, the settled focus, the dialog watch, the form census", { skip: SKIP, timeout: 90_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}input.html`, async ({ page }) => {
      const past = "new Promise((resolve) => setTimeout(() => resolve(performance.now() > 0), 2500))";
      const ran = await page.send("Runtime.evaluate", { expression: hold.withRealTimers(past), awaitPromise: true, returnByValue: true, timeout: 6_000 });
      assert.equal(ran.result.value, true, "the real timer, on a clock the page's own does not move");
      assert.equal((await waitForScrollToSettle())?.timedOut, false);
      const settled = await page.send("Runtime.evaluate", { expression: settledFocusExpression(null, true), awaitPromise: true, returnByValue: true });
      assert.ok(settled.result.value.waitedMs < 1_000, "frames ran, so the wait did not reach its ceiling");
      assert.equal((await installDialogWatch()).installed, true);
      assert.equal(await msSinceScroll(), null);
      assert.equal((await formInputCensus())?.total, 0);
    });
    assert.equal(hold.withRealTimers("1"), "1", "the guard closed: nothing is wrapped");
  } finally { await copy.close(); }
});

test("a page's own focus is not an input, and a delay the browser reads as none still fires", { skip: SKIP, timeout: 60_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}own-focus.html`, async ({ page, end }) => {
      assert.deepEqual(await page.evaluate("ran"), ["infinity", "huge"]);
      await page.evaluate("document.getElementById('scripted').focus(); setTimeout(() => ran.push('later'), 5000)");
      const [document] = (await end()).documents;
      assert.equal(document.parked.timeouts, 3, "what focus() and the load started, and the later one");
      assert.equal(document.ranAfterInput, 0);
      assert.equal(document.wait, "still");
    });
  } finally { await copy.close(); }
});

test("the worker's focus anchor, gone as it came, is no change; a list the page reorders is", { skip: SKIP, timeout: 60_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}own-focus.html`, async ({ page, end }) => {
      await page.evaluate(FOCUS_RESET_EXPRESSION);
      await pause(100);
      await page.evaluate("document.getElementById('list').append(document.querySelector('li'))");
      await pause(100);
      const [document] = (await end()).documents;
      assert.deepEqual([...document.changes.unprompted.first, ...document.changes.afterInput.first].map((c) => c.element), ["ul#list", "ul#list"]);
    });
  } finally { await copy.close(); }
});

test("the watch on a frame element outlives the page time: a frame shown and hidden after 3 s is still seen", { skip: SKIP, timeout: 60_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}hidden-dialog.html`, async ({ page }) => {
      assert.equal((await installDialogWatch()).installed, true);
      await pause(3_000);
      await page.evaluate("document.getElementById('offer').style.display = 'block'");
      await pause(500);
      // Hidden again before the collect, which takes one last look of its own: only the running watch can have seen it.
      await page.evaluate("document.getElementById('offer').style.display = 'none'");
      await pause(500);
      const collected = await collectDialogWatch();
      assert.deepEqual(collected.entries?.map((entry) => [entry.kind, entry.name]), [["opened", "Join our list"], ["closed", "Join our list"]]);
    });
  } finally { await copy.close(); }
});

/** Every call the guard makes on its socket, in order. */
async function guardCalls(url: string, holdTimers: boolean | undefined) {
  const Real = globalThis.WebSocket;
  const calls: string[] = [];
  const marks: string[] = [];
  const browser = await launch("about:blank", world.port);
  try {
    globalThis.WebSocket = class extends Real {
      override send(data: string) { calls.push(JSON.parse(data).method); super.send(data); }
    } as typeof WebSocket;
    const guard = await openFrozenGuard({ port: browser.port, host: "127.0.0.1", clock: DEFAULT_FROZEN_CLOCK, holdTimers, diag: { mark: (event) => marks.push(event) } });
    globalThis.WebSocket = Real;
    const page = await connect(browser.port);
    await page.send("Page.navigate", { url });
    await until("the page", 10_000, async () => (await page.evaluate("document.readyState === 'complete' && location.pathname === '/input.html'")) === true);
    await guard.prepare();
    await guard.close();
    page.close();
  } finally {
    globalThis.WebSocket = Real;
    await browser.stop();
  }
  return { calls, marks };
}

test("off changes nothing on the wire: the guard's calls in their order, and no timersHeld mark", { skip: SKIP, timeout: 90_000 }, async () => {
  const copy = await site();
  try {
    const off = await guardCalls(`${copy.url}input.html`, undefined);
    // The calls of the guard without the option, as they were before it existed. Fetch.continueRequest follows the page.
    const opening = ["Page.enable", "Page.addScriptToEvaluateOnNewDocument", "Page.getFrameTree", "Target.setAutoAttach", "Network.enable", "Fetch.enable"];
    assert.deepEqual(off.calls.slice(0, opening.length), opening);
    assert.deepEqual(off.calls.slice(opening.length).filter((m) => m !== "Runtime.evaluate" && m !== "Fetch.continueRequest"), []);
    assert.deepEqual(off.marks, ["frozenPageGuard", "frozenPage", "frozenPageBlocked"]);
    const on = await guardCalls(`${copy.url}input.html`, true);
    assert.deepEqual(on.marks, ["frozenPageGuard", "frozenPage", "timersHeld", "frozenPageBlocked"]);
    assert.ok(on.calls.includes("Runtime.addBinding"));
  } finally { await copy.close(); }
});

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

test("a link that opens a new tab: the hidden page's move is paid within its ceiling, and the key call returns", { skip: SKIP_FULL, timeout: 60_000 }, async () => {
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

test("a page hidden in the middle of a move ends it in time, whatever the page says of document.hidden", { skip: SKIP_FULL, timeout: 60_000 }, async () => {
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
  ["silent", `{ ${BUSY} setTimeout(() => busy(4000), 50); }`],
  ["slow", `{ ${BUSY} (function chain() { setTimeout(() => { busy(20); chain(); }, 1); })(); }`],
]) {
  test(`a hidden page that is ${why} past the ceiling is still void, and the mark says why`, { skip: SKIP_FULL, timeout: 60_000 }, async () => {
    const mark = await hiddenMoveOver(script);
    assert.deepEqual([mark.void, mark.voidReasons], [true, ["ceiling"]]);
    const [{ realMs, ...ceiling }] = mark.ceilings;
    assert.equal(mark.ceilings.length, 1);
    assert.deepEqual(ceiling, { path: "/new-tab.html", input: 1, why, hidden: true });
    assert.ok(realMs >= hold.INPUT_CEILING_MS, `${realMs}`);
  });
}
