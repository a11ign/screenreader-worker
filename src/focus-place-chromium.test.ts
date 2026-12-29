// The wait before NVDA+Tab against a real Chromium, with our session and the real page watch (A11-1124). NVDA is made up:
// after a Tab its focus answer is, for a set number of questions, where the focused element stood before it, as a tree
// that lags the page would say it.
// What the page "had" is Chromium's IntersectionObserver, not the rule's own reckoning. No speech claim.
//
// SKIPS, WITH ITS REASON, where no Chromium is installed or it cannot start.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";

import { waitForScrollToSettle } from "./browser-session.ts";
import { SCROLL_SETTLE_EXPRESSION } from "./clean-capture.ts";
import { FOCUS_PLACE_EXPRESSION, type FocusPlaceMode, type PageFocus, type PageFocusPlace } from "./focus-place.ts";
import { connect, fixturePage, launch, SKIP, until, type Cdp } from "./js-dialog-chromium-harness.ts";
import { FakeAddon, gesture, nearAnswer, nvdaEvent, scriptDone, settled, speech } from "./own-nvda/fake-addon.ts";
import { ownNvdaSession } from "./own-nvda/session.ts";
import { watchPageChanges } from "./page-changes.ts";

const world = rs.hoisted(() => {
  // browser-session reads its port when it is first imported, so the env is set before any import runs.
  const port = 10_000 + ((process.pid + 13_331) % 20_000);
  process.env.A11Y_CDP_PORT = String(port);
  return { port };
});

const PAGES = ["slider", "window-scroll", "not-comparable", "clipping"] as const;
const sites = new Map<string, Awaited<ReturnType<typeof fixturePage>>>();
let browser: Awaited<ReturnType<typeof launch>>;
let page: Cdp;

before(async () => {
  if (SKIP) return;
  for (const name of PAGES) sites.set(name, await fixturePage("focus-place", `${name}.html`));
  browser = await launch(sites.get("slider")!.url, world.port);
  page = await connect(world.port);
});
after(async () => {
  page?.close();
  await browser?.stop();
  for (const site of sites.values()) await site.close();
});

async function load(name: (typeof PAGES)[number]): Promise<void> {
  const { url } = sites.get(name)!;
  await page.send("Page.navigate", { url });
  await until("the page", 10_000, async () => (await page.evaluate(`location.href === ${JSON.stringify(url)} && document.readyState === "complete"`)) === true);
}

const inPromise = async (expression: string) =>
  (await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;

/** As Chromium itself sees it: does anything of the element show, after every clip and the window. */
interface Seen { left: number; top: number; width: number; height: number; offscreen: boolean }
const SEE = `(el) => new Promise((resolve) => new IntersectionObserver(([entry], observer) => {
  observer.disconnect();
  const { left, top, width, height } = entry.boundingClientRect;
  resolve({ left, top, width, height, offscreen: !entry.isIntersecting });
}).observe(el))`;
const seeAll = () => inPromise(`(async () => Object.fromEntries(await Promise.all(
  [...document.querySelectorAll("a[id]")].map(async (el) => [el.id, await (${SEE})(el)]))))()`) as Promise<Record<string, Seen>>;
const focusedId = () => page.evaluate("document.activeElement.id") as Promise<string>;

async function tab(): Promise<void> {
  for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
}

/** A tree behind the page for the first `staleAsks` questions after a Tab: it says where the new focus stood before. */
async function walk(name: "slider" | "window-scroll", mode: FocusPlaceMode, staleAsks: number) {
  await load(name);
  const addon = new FakeAddon();
  let beforeTab: Record<string, Seen> = {};
  let asks = 0;
  /** What the tree says to the question after `asks` of them. */
  const tree = async (): Promise<Seen> => {
    const id = await focusedId();
    return asks < staleAsks ? beforeTab[id]! : (await seeAll())[id]!;
  };
  addon.near = async () => {
    const { left, top, width, height, offscreen } = await tree();
    asks += 1;
    return nearAnswer(undefined, "next", { states: offscreen ? ["OFFSCREEN"] : [], rect: { left, top, width, height } });
  };
  /** What the tree and the page said as NVDA+Tab arrived. */
  const atKey: { id: string; tree: boolean; page: boolean }[] = [];
  addon.reply = (key) => {
    void (async () => {
      await new Promise((resolve) => setImmediate(resolve)); // as a socket would: never before the key's write returns
      addon.send(gesture);
      if (key === "tab") {
        beforeTab = await seeAll();
        asks = 0;
        await tab();
        addon.send(speech(["link"])); // a Tab that says nothing is waited on for longer than the tree lags
      } else {
        const id = await focusedId();
        atKey.push({ id, tree: (await tree()).offscreen, page: (await seeAll())[id]!.offscreen });
        addon.send(speech(["link"]));
      }
      for (const event of [scriptDone, nvdaEvent("gainFocus"), settled]) addon.send(event);
    })();
    return [];
  };
  const session = ownNvdaSession({ installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" },
    { start: addon.start, bounds: { gestureMs: 2_000, scriptMs: 2_000, tabMs: 2_000, pingMs: 2_000 }, focusPlaceBounds: { laterMs: [5, 10] } });
  await session.start();
  session.beginCapture({ page: watchPageChanges(), catchUp: false, focusPlace: mode });
  const stops = await page.evaluate("document.querySelectorAll('a[id]').length") as number;
  try {
    for (let stop = 0; stop < stops; stop += 1) {
      await session.press("Tab");
      await inPromise(SCROLL_SETTLE_EXPRESSION);
      await session.press("NVDA+Tab");
    }
    const steps = session.record().steps.filter((step) => step.focusPlace).map((step) => step.focusPlace!);
    return { atKey, steps, totals: session.record().focusPlace! };
  } finally {
    session.endCapture();
    await session.stop();
  }
}

const EXPECTED_SLIDER = [["before", false], ["stays", false], ["leaves", true], ["gone", true], ["back", false]] as const;

test("on a slider the key waits until the tree says off screen what the page does, both ways", { skip: SKIP, timeout: 90_000 }, async () => {
  const { atKey, steps, totals } = await walk("slider", "wait", 2);
  assert.deepEqual(atKey.map(({ id, tree }) => [id, tree]), EXPECTED_SLIDER.map((stop) => [...stop]));
  assert.ok(atKey.every((stop) => stop.tree === stop.page), JSON.stringify(atKey));
  // `leaves` and `back` are where the tree was behind.
  assert.deepEqual(steps.map((step) => step.endedBy), ["agreed", "agreed", "agreed", "agreed", "agreed"]);
  assert.deepEqual(steps.map((step) => step.waitedMs !== undefined), [false, false, true, false, true]);
  assert.equal(totals.waits, 2);
  assert.equal(totals.ceilings, 0);
});

test("recording alone presses the key while the tree is behind, and notes the tree catching up", { skip: SKIP, timeout: 90_000 }, async () => {
  const { atKey, steps, totals } = await walk("slider", "record", 2);
  assert.deepEqual(atKey.filter((stop) => stop.tree !== stop.page).map((stop) => stop.id), ["leaves", "back"]);
  assert.equal(totals.waits, 0);
  const leaves = steps[2]!;
  assert.equal(leaves.endedBy, "differs");
  assert.equal(leaves.first.page!.offscreen, true);
  assert.equal(leaves.first.nvda!.offscreen, false);
  assert.deepEqual(leaves.later!.map((sample) => sample.nvda!.offscreen), [false, true]);
});

test("a page with nothing off screen waits for nothing, and a link brought into view is waited for only while the tree is behind", { skip: SKIP, timeout: 90_000 }, async () => {
  const current = await walk("window-scroll", "wait", 0);
  assert.equal(current.totals.waits, 0);
  assert.equal(current.totals.asked, 3);
  const behind = await walk("window-scroll", "wait", 2);
  assert.equal(behind.totals.ceilings, 0);
  assert.ok(behind.totals.waits >= 1, JSON.stringify(behind.totals));
  assert.ok(behind.atKey.every((stop) => !stop.tree && !stop.page), JSON.stringify(behind.atKey));
});

test("the page's rule says off screen where Chromium does, for every way a box is or is not clipped", { skip: SKIP, timeout: 60_000 }, async () => {
  await load("clipping");
  await page.evaluate("document.getElementById('slot-scrolled').parentElement.parentElement.scrollLeft = 450");
  const ids = await page.evaluate("[...document.querySelectorAll('button[id]')].map((el) => el.id)") as string[];
  const got: Record<string, boolean> = {};
  const chromium: Record<string, boolean> = {};
  for (const id of ids) {
    await page.evaluate(`document.getElementById("${id}").focus({ preventScroll: true })`);
    got[id] = ((await page.evaluate(FOCUS_PLACE_EXPRESSION)) as PageFocusPlace).offscreen;
    chromium[id] = ((await inPromise(`(${SEE})(document.activeElement)`)) as Seen).offscreen;
  }
  assert.deepEqual(got, chromium);
  assert.deepEqual(Object.keys(got).filter((id) => got[id]).sort(),
    ["below", "clipped", "fixed-held", "painted", "slotted", "static", "window-below", "window-left"]);
});

test("a box that only touches its clip's edge is off screen, as Chromium's empty intersection is", { skip: SKIP, timeout: 60_000 }, async () => {
  await load("clipping");
  await page.evaluate(`(() => { const el = document.getElementById("clipped"); el.style.left = "200px"; el.focus({ preventScroll: true }); })()`);
  assert.equal((await page.evaluate(FOCUS_PLACE_EXPRESSION)).offscreen, true);
});

test("a body that scrolls by itself is named, and one whose overflow is the window's is not", { skip: SKIP, timeout: 60_000 }, async () => {
  await load("clipping");
  const read = async (html: string) => await page.evaluate(`(() => {
    document.documentElement.style.overflow = "${html}";
    Object.assign(document.body.style, { position: "relative", height: "100vh", overflow: "auto" });
    const el = document.getElementById("window-below");
    el.focus({ preventScroll: true });
    document.body.scrollTop = 4800;
    return ${FOCUS_PLACE_EXPRESSION};
  })()`) as PageFocusPlace;
  const own = await read("hidden");
  const top = await page.evaluate("document.body.scrollTop") as number; // the browser stops at the body's end
  assert.ok(top > 4_000, `${top}`);
  assert.deepEqual(own.scrolled, [{ depth: 1, left: 0, top: Math.round(top) }]);
  assert.equal(own.offscreen, false);
  await load("clipping");
  assert.deepEqual((await read("visible")).scrolled, []);
});

test("the focus is followed into an open root and to the active descendant, and what cannot be compared says why", { skip: SKIP, timeout: 60_000 }, async () => {
  await load("not-comparable");
  const watch = watchPageChanges();
  const at = async (focus: string) => {
    await page.evaluate(focus);
    return await watch.focused() as PageFocus;
  };
  const byId = (id: string) => at(`document.getElementById("${id}").focus()`);
  const reason = (answer: PageFocus) => ("notComparable" in answer ? answer.notComparable : answer.box.width);
  try {
    assert.equal(reason(await at("document.activeElement.blur()")), "no element");
    assert.equal(reason(await byId("frame")), "frame");
    assert.equal(reason(await byId("list")), 70);
    assert.equal(reason(await byId("empty")), "no box");
    assert.equal(reason(await at("window.closedButtons[0].focus()")), "closed shadow root");
    assert.equal(reason(await at("window.closedButtons[1].focus()")), "closed shadow root");
    const open = await at("document.getElementById('open').shadowRoot.querySelector('button').focus()") as PageFocusPlace;
    assert.equal(open.box.width, await page.evaluate("document.getElementById('open').shadowRoot.querySelector('button').getBoundingClientRect().width"));
    assert.ok("box" in await byId("scroller"), "a scroller the browser lets be focused is its own box");
    assert.ok("box" in await at("document.getElementById('dialog').showModal()"), "a dialog the browser focuses is its own box");
  } finally {
    watch.close();
  }
});

test("the scroll wait also says where the focused element stands and what is scrolled, for either reader", { skip: SKIP, timeout: 60_000 }, async () => {
  await load("slider");
  await page.evaluate("document.getElementById('leaves').focus()");
  await until("the slider", 5_000, async () => (await page.evaluate("document.getElementById('slider').scrollLeft")) === 1150);
  const { place, timedOut } = await inPromise(SCROLL_SETTLE_EXPRESSION);
  assert.equal(timedOut, false);
  assert.equal(place.offscreen, true);
  assert.ok(place.box.left < 0, JSON.stringify(place.box));
  assert.deepEqual(place.scrolled, [{ depth: 2, left: 1150, top: 0 }]);
  assert.deepEqual((await waitForScrollToSettle())?.place, place, "and the worker's own read of the wait keeps it");
});
