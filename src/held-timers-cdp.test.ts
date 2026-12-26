// HELD TIMERS AGAINST A REAL CHROMIUM (A11-974): every repeating shape stops after the same page time in two loads,
// a timer that answers a key still runs, the worker's own page scripts keep the real timers, and off is off.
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
import { DEFAULT_FROZEN_CLOCK, openFrozenGuard } from "./frozen-page.ts";
import { withRealTimers } from "./held-timers.ts";
import { connect, launch, SKIP, until, type Cdp } from "./js-dialog-chromium-harness.ts";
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
async function withHeld(url: string, body: (held: Held) => Promise<void>) {
  const browser = await launch("about:blank", world.port);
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

const COUNTS = { interval: 20, chain: 20, frames: 125, promise: 20, async: 10 };
const countsOf = (page: Cdp) => page.evaluate("window.counts");
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const key = async (page: Cdp) => {
  await page.evaluate("document.getElementById('b').focus()");
  for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "a", code: "KeyA", windowsVirtualKeyCode: 65 });
};

test("an interval, a chain, a frame loop and a chain through a promise stop after 2 s of page time, the same in two loads", { skip: SKIP, timeout: 90_000 }, async () => {
  for (const slowMs of [0, 1_500]) {
    const copy = await site(slowMs);
    try {
      await withHeld(`${copy.url}loops.html`, async ({ page, end }) => {
        assert.deepEqual(await countsOf(page), COUNTS, `slow.js after ${slowMs} ms`);
        await pause(1_000);
        assert.deepEqual(await countsOf(page), COUNTS, "nothing moves once held");
        assert.equal(await page.evaluate("document.getElementById('out').textContent"), "none");
        assert.equal(await page.evaluate("document.getElementById('word').textContent"), "second", "a wait and then a fade end the same way");
        const [document] = (await end()).documents;
        assert.equal(document.path, "/loops.html");
        assert.equal(document.wait, "still");
        assert.deepEqual({ ...document.parked, delays: undefined }, { intervals: 1, chains: 3, frameLoops: 1, timeouts: 1, delays: undefined });
        assert.ok(document.parked.delays.includes(5_000));
      });
    } finally { await copy.close(); }
  }
});

test("a one-shot started by a key runs whatever its delay, with what it starts, and a menu slides open", { skip: SKIP, timeout: 90_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}input.html`, async ({ page, end }) => {
      await key(page);
      await until("the 3 s timer", 8_000, async () => (await page.evaluate("ran.includes('long')")) === true);
      assert.deepEqual(await page.evaluate("ran"), ["short", "menu", "long"]);
      await pause(2_500);
      assert.equal(await page.evaluate("counts.started"), 4, "what the one-shot started has its own 2 s");
      await page.evaluate("document.body.append(document.createElement('hr'))");
      await pause(200);
      const [document] = (await end()).documents;
      assert.equal(document.ranAfterInput, 2, "the key's two one-shots, not what they started");
      assert.equal(document.changes.unprompted.first.at(-1).element, "body");
      assert.equal(document.changes.unprompted.first.at(-1).text, false);
      assert.ok(document.changes.unprompted.count >= 1);
    });
  } finally { await copy.close(); }
});

test("a change within 1 s of a key is not unprompted; one without is", { skip: SKIP, timeout: 60_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}input.html`, async ({ page, end }) => {
      await page.evaluate("document.body.append('later')");
      await pause(100);
      await key(page);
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

test("a same-process frame, a reload and a document opened by a link are held too", { skip: SKIP, timeout: 90_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}outer.html`, async ({ page, go, prepare, end }) => {
      const framed = "document.querySelector('iframe').contentWindow.counts";
      assert.deepEqual(await page.evaluate(framed), COUNTS);
      await go(`${copy.url}loops.html`, () => page.evaluate("document.getElementById('go').click()"));
      await prepare();
      assert.deepEqual(await countsOf(page), COUNTS, "the document a link opened");
      await go(`${copy.url}loops.html`, () => page.send("Page.reload"));
      await prepare();
      assert.deepEqual(await countsOf(page), COUNTS, "the reloaded document");
      await go(`${copy.url}input.html`);
      const mark = await end();
      assert.deepEqual(mark.documents.map((d: { path: string; wait: string }) => [d.path, d.wait]),
        [["/outer.html", "still"], ["/loops.html", "still"], ["/loops.html", "still"], ["/loops.html", "still"], ["/input.html", "notWaited"]]);
      assert.equal(mark.workers, 0);
      assert.equal(mark.outOfProcessFrames, 0);
    });
  } finally { await copy.close(); }
});

test("the worker's own page scripts keep the real timers: the scroll wait, the settled focus, the dialog watch, the form census", { skip: SKIP, timeout: 90_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}input.html`, async ({ page }) => {
      const past = "new Promise((resolve) => setTimeout(() => resolve('ran'), 2500))";
      const ran = await page.send("Runtime.evaluate", { expression: withRealTimers(past), awaitPromise: true, returnByValue: true, timeout: 6_000 });
      assert.equal(ran.result.value, "ran", "a wait longer than the page time there is");
      assert.equal((await waitForScrollToSettle())?.timedOut, false);
      const settled = await page.send("Runtime.evaluate", { expression: settledFocusExpression(null, true), awaitPromise: true, returnByValue: true });
      assert.ok(settled.result.value.waitedMs < 1_000, "frames ran, so the wait did not reach its ceiling");
      assert.equal((await installDialogWatch()).installed, true);
      assert.equal(await msSinceScroll(), null);
      assert.equal((await formInputCensus())?.total, 0);
    });
    assert.equal(withRealTimers("1"), "1", "the guard closed: nothing is wrapped");
  } finally { await copy.close(); }
});

test("a page's own focus is not an input, and a delay the browser reads as none still fires", { skip: SKIP, timeout: 60_000 }, async () => {
  const copy = await site();
  try {
    await withHeld(`${copy.url}own-focus.html`, async ({ page, end }) => {
      assert.deepEqual(await page.evaluate("ran"), ["infinity", "huge"]);
      await page.evaluate("document.getElementById('scripted').focus(); setTimeout(() => ran.push('later'), 5000)");
      const [document] = (await end()).documents;
      assert.equal(document.parked.timeouts, 3);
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
