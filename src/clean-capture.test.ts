// A11-667: each capture starts clean and reads a calmed page. Every test runs the code or the very string the
// page receives; none needs the fleet.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import {
  CALM_PAGE_EXPRESSION, CALM_STYLE_ID, calmingIncomplete, SCROLL_SETTLE_EXPRESSION,
  newScrollSettleTally, recordScrollSettle,
} from "./clean-capture.ts";
import { authOptionsFor } from "./auth-flow.ts";

const here = import.meta.dirname;
const source = (file: string) => readFileSync(join(here, file), "utf8");

test("an authenticated capture still never reuses the browser", () => {
  const auth = { login: [{ goto: "http://pages/login" }] };
  assert.throws(() => authOptionsFor({ parsed: { url: "http://pages/case/good", auth }, env: {} }), () => true,
    "no credentials in env: the plan is refused before it can reuse anything");
  assert.match(source("auth-flow.ts"), /return \{ auth, reuseBrowser: false \};/);
});

// The page-side expressions, run in a sandbox with a fake DOM.
function fakeDocument({ animations = [] as { pause: () => void }[] } = {}) {
  const elements = new Map<string, { id: string; textContent: string }>();
  const appended: string[] = [];
  const document = {
    getElementById: (id: string) => elements.get(id) ?? null,
    createElement: () => ({ id: "", textContent: "" }),
    head: { appendChild: (el: { id: string; textContent: string }) => { elements.set(el.id, el); appended.push(el.id); } },
    documentElement: { appendChild: () => { throw new Error("head is present"); } },
    getAnimations: () => animations,
    activeElement: null as unknown,
  };
  return { document, appended, elements };
}

test("CALM_PAGE_EXPRESSION parses, adds one style element however often it runs, and pauses every animation", () => {
  let paused = 0;
  const { document, appended, elements } = fakeDocument({ animations: [{ pause: () => { paused += 1; } }, { pause: () => { paused += 1; } }] });
  assert.doesNotThrow(() => new vm.Script(CALM_PAGE_EXPRESSION));
  const first = vm.runInNewContext(CALM_PAGE_EXPRESSION, { document });
  const second = vm.runInNewContext(CALM_PAGE_EXPRESSION, { document });
  assert.deepEqual(appended, [CALM_STYLE_ID], "one style element across two runs");
  assert.equal(paused, 4, "each run pauses the two animations getAnimations returns");
  assert.equal(first.animationsPaused, 2);
  assert.equal(second.styleApplied, true);
  const css = elements.get(CALM_STYLE_ID)!.textContent;
  for (const rule of ["animation-play-state: paused", "transition: none", "scroll-behavior: auto"]) assert.match(css, new RegExp(rule));
});

test("CALM_PAGE_EXPRESSION REPORTS a page whose getAnimations throws, and calmingIncomplete refuses it", () => {
  const { document } = fakeDocument();
  document.getAnimations = () => { throw new Error("no animations API"); };
  const read = vm.runInNewContext(CALM_PAGE_EXPRESSION, { document });
  assert.equal(read.animationsPaused, 0);
  assert.equal(read.error, "no animations API");
  assert.match(calmingIncomplete(read)!, /could not be listed: no animations API/);
});

test("CALM_PAGE_EXPRESSION counts an animation that would not pause, and calmingIncomplete refuses it", () => {
  const stubborn = { pause: () => { throw new Error("locked"); } };
  const { document } = fakeDocument({ animations: [{ pause: () => undefined }, stubborn] });
  const read = vm.runInNewContext(CALM_PAGE_EXPRESSION, { document });
  assert.equal(read.animationsPaused, 1);
  assert.equal(read.animationsFailed, 1);
  assert.match(calmingIncomplete(read)!, /1 animation\(s\) would not pause/);
});

test("calmingIncomplete: complete only when the style is in and every animation paused; a failed CDP read is incomplete", () => {
  assert.equal(calmingIncomplete({ animationsPaused: 3, animationsFailed: 0, error: null, styleApplied: true }), null);
  assert.match(calmingIncomplete({ animationsPaused: null, error: "socket closed", styleApplied: null })!, /style could not be applied/);
  assert.match(calmingIncomplete({ animationsPaused: null, styleApplied: true })!, /did not answer/);
});

test("an incomplete calming refuses the capture before anything is read", () => {
  const core = source("capture-core.ts");
  const calm = core.indexOf("calmingIncomplete(calmed)");
  assert.ok(calm > core.indexOf("calmPage()"), "the read is judged");
  assert.match(core.slice(calm, calm + 200), /throw captureFault\(FAULT\.PAGE_NOT_CALMED/);
  assert.ok(calm < core.indexOf("viewportMeasure()"), "refused before the viewport or any probe reads the page");
});

/** Run SCROLL_SETTLE_EXPRESSION against a fake clock and frame loop; `scrollAt(ms)` is the scroll position then. */
function runSettle(scrollAt: (ms: number) => number, { frames = true, activeElement = null as object | null } = {}) {
  let now = 0;
  const timers: { at: number; fn: () => void }[] = [];
  const queue: (() => void)[] = [];
  const sandbox = {
    performance: { now: () => now },
    window: { get scrollX() { return 0; }, get scrollY() { return scrollAt(now); } },
    document: { activeElement },
    requestAnimationFrame: (fn: () => void) => { if (frames) queue.push(fn); },
    setTimeout: (fn: () => void, ms: number) => { timers.push({ at: now + ms, fn }); },
  };
  let result: { settledMs: number; timedOut: boolean } | undefined;
  (vm.runInNewContext(SCROLL_SETTLE_EXPRESSION, sandbox) as Promise<typeof result>).then((r) => { result = r; });
  return {
    async advance(totalMs: number, step = 16) {
      for (let t = 0; t < totalMs; t += step) {
        now += step;
        for (const timer of timers.filter((x) => x.at <= now)) { timers.splice(timers.indexOf(timer), 1); timer.fn(); }
        const frame = queue.splice(0);
        frame.forEach((fn) => fn());
        await Promise.resolve();
      }
      await Promise.resolve();
      return result;
    },
  };
}

test("SCROLL_SETTLE_EXPRESSION resolves after 100 ms of stable positions", async () => {
  const run = runSettle(() => 400);
  const result = await run.advance(300);
  assert.equal(result?.timedOut, false);
  assert.ok(result!.settledMs >= 100 && result!.settledMs < 150, `settled at ${result!.settledMs}`);
});

test("SCROLL_SETTLE_EXPRESSION waits out a scroll that moves, then settles 100 ms after it stops", async () => {
  const run = runSettle((ms) => Math.min(ms, 400));
  const result = await run.advance(900);
  assert.equal(result?.timedOut, false);
  assert.ok(result!.settledMs >= 500, `moved until 400 ms, so not before 500 ms; got ${result!.settledMs}`);
});

test("SCROLL_SETTLE_EXPRESSION resolves at 1 s with timedOut when positions keep changing", async () => {
  const run = runSettle((ms) => ms);
  const result = await run.advance(1_200);
  assert.equal(result?.timedOut, true);
  assert.ok(result!.settledMs >= 1_000 && result!.settledMs <= 1_100, `settled at ${result!.settledMs}`);
});

test("SCROLL_SETTLE_EXPRESSION still resolves when no animation frame ever fires", async () => {
  const run = runSettle(() => 0, { frames: false });
  const result = await run.advance(1_200);
  assert.equal(result?.timedOut, true);
});

test("the scroll tally counts waits, timeouts and the longest wait", () => {
  const tally = newScrollSettleTally();
  recordScrollSettle(tally, { settledMs: 110, timedOut: false });
  recordScrollSettle(tally, { settledMs: 1_000, timedOut: true });
  recordScrollSettle(tally, null);
  assert.deepEqual(tally, { waits: 3, timedOut: 2, maxMs: 1_000, places: [null, null, null] });
});

test("the scroll tally keeps where the focus stood at each wait, in order (A11-1124)", () => {
  const tally = newScrollSettleTally();
  const place = { box: { left: -200, top: 4, width: 90, height: 20 }, offscreen: true, ratio: 1, scrolled: [{ depth: 2, left: 1150, top: 0 }] };
  recordScrollSettle(tally, { settledMs: 110, timedOut: false, place });
  recordScrollSettle(tally, { settledMs: 110, timedOut: false });
  assert.deepEqual(tally.places, [place, null]);
});

test("SCROLL_SETTLE_EXPRESSION still resolves when the focused element's place cannot be read (A11-1124)", async () => {
  const run = runSettle(() => 0, { activeElement: {} });
  const result = await run.advance(300);
  assert.equal(result?.timedOut, false);
  assert.equal((result as { place?: unknown }).place, null);
});

test("the Tab walk waits for scrolling to settle between the Tab press and reading the focused control", () => {
  const probes = source("capture-probes.ts");
  const start = probes.indexOf("async function pressTabAndObserve(");
  const body = probes.slice(start, probes.indexOf("\n}\n", start));
  const press = body.indexOf('nvda.press("Tab")');
  const settle = body.indexOf("waitForScrollToSettle()");
  const read = body.indexOf("reportFocusedControl()");
  assert.ok(press >= 0 && press < settle && settle < read, "Tab, then settle, then NVDA's read");
});

test("the page is calmed once it settles and again right before the Tab walk", () => {
  const core = source("capture-core.ts");
  assert.ok(core.indexOf("await waitForPageToSettle(diag)") < core.indexOf("calmPage()"), "calm after the page settles");
  const probes = source("capture-probes.ts");
  const start = probes.indexOf("async function probeFocusOrder(");
  const body = probes.slice(start, probes.indexOf("\n}\n", start));
  assert.ok(body.indexOf("calmPage()") >= 0 && body.indexOf("calmPage()") < body.indexOf("walkOrFault()"),
    "calm before the walk");
  assert.match(body, /scrollSettle,\n/, "the focusOrder mark carries the scroll-settle tally");
});

test("the new module ships with the worker", () => {
  assert.match(source("worker-files.ts"), /"clean-capture\.ts"/);
  assert.match(source("worker-files.ts"), /"profile-release\.ts"/);
  assert.match(source("worker-files.ts"), /"focus-place\.ts"/);
});