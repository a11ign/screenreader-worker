import assert from "node:assert/strict";

import { test } from "@rstest/core";

import { lastOfAttempt, markViewportChange, sameViewport, sizeCaptureWindow } from "./capture-window.ts";
import type { SizingWindow } from "./capture-window.types.ts";
import { HOLDING_PAGE, openSizingWindow, REST_LIMIT_MS, REST_QUIET_MS, restExpression } from "./capture-window-devtools.ts";
import { restingWindow, withDevelopmentTools } from "./capture-window-stand-in.ts";

const AT_REST = { innerWidth: 1912, innerHeight: 948 };

async function sized(target: ReturnType<typeof standIn>) {
  const diag = diagnostics();
  await sizeCaptureWindow(diag, target.open);
  assert.equal(diag.marks.length, 1);
  return diag.marks[0] ?? {};
}

function diagnostics() {
  const marks: Record<string, unknown>[] = [];
  return { marks, mark: (event: string, detail?: Record<string, unknown>) => { marks.push({ event, ...detail }); } };
}

function standIn(over: Partial<SizingWindow> = {}) {
  const order: string[] = [];
  const now = { atRest: false, state: "normal" };
  const window: SizingWindow = {
    isAtRest: async () => now.atRest,
    noteAtRest: async () => { now.atRest = true; },
    state: async () => now.state,
    maximize: async () => { order.push("maximize"); now.state = "maximized"; },
    size: async () => (now.state === "maximized" ? { innerWidth: 1912, innerHeight: 914 } : { innerWidth: 1896, innerHeight: 954 }),
    hold: async () => { order.push("hold"); },
    rest: async () => { order.push("rest"); return { ...AT_REST, limitReached: false }; },
    close: () => { order.push("close"); },
    ...over,
  };
  return { order, open: async () => window };
}

test("the window is maximised, then leaves the new tab, then is waited for, and the mark holds the size at rest", async () => {
  const target = standIn();
  const { tookMs, ...mark } = await sized(target);
  assert.deepEqual(target.order, ["maximize", "hold", "rest", "close"]);
  assert.equal(typeof tookMs, "number");
  assert.deepEqual(mark, {
    event: "windowSized", ok: true, ...AT_REST, limitReached: false, windowState: "maximized", already: false,
    beforeMaximising: { innerWidth: 1896, innerHeight: 954 }, afterMaximising: { innerWidth: 1912, innerHeight: 914 },
  });
});

test("a second call only reads the window, and says already", async () => {
  const target = standIn();
  await sized(target);
  target.order.length = 0;
  const mark = await sized(target);
  assert.deepEqual(target.order, ["close"]);
  assert.deepEqual([mark.ok, mark.already, mark.innerWidth, mark.innerHeight], [true, true, 1912, 914]);
});

test.each([
  ["at rest but not maximised", { isAtRest: async () => true, state: async (): Promise<string> => "normal" }],
  ["maximised but never seen at rest", { state: async (): Promise<string> => "maximized" }],
] as const)("a window %s is sized", async (_name, over) => {
  const target = standIn(over);
  const { already } = await sized(target);
  assert.equal(already, false);
  assert.deepEqual(target.order, ["maximize", "hold", "rest", "close"]);
});

test("a window that a first call did not see come to rest is sized again, and does not read as ok", async () => {
  const target = standIn({ rest: async () => ({ ...AT_REST, limitReached: true }) });
  await sized(target);
  const mark = await sized(target);
  assert.deepEqual([mark.ok, mark.already, mark.limitReached], [false, false, true]);
});

test.each([
  ["is not maximised", { state: async () => "normal" }, "the window is normal, not maximized"],
  ["never rests", { rest: async () => ({ ...AT_REST, limitReached: true }) }, `the window had not come to rest after ${REST_LIMIT_MS} ms`],
] as const)("a window that %s is marked ok: false with why, and keeps what was read", async (_name, over, why) => {
  const mark = await sized(standIn(over));
  assert.deepEqual([mark.ok, mark.why, mark.innerHeight], [false, why, 948]);
});

test("a refused DevTools call is marked and does not throw, and the connection is closed", async () => {
  const target = standIn({ maximize: async () => { throw new Error("CDP: Browser.setWindowBounds: refused"); } });
  const mark = await sized(target);
  assert.deepEqual([mark.ok, mark.why], [false, "CDP: Browser.setWindowBounds: refused"]);
  assert.deepEqual(target.order, ["close"]);
});

test("no DevTools port at all is marked and does not throw", async () => {
  const diag = diagnostics();
  await sizeCaptureWindow(diag, async () => { throw new Error("fetch failed"); });
  assert.deepEqual([diag.marks[0]?.ok, diag.marks[0]?.why], [false, "fetch failed"]);
});

test("each resize starts the quiet again: one at 20 ms and later ones to 1,300 ms are all waited for", async () => {
  const resizes = [20, 180, 340, 500, 660, 820, 980, 1140, 1300];
  const read = await restingWindow(restExpression(REST_QUIET_MS, REST_LIMIT_MS), resizes);
  assert.deepEqual(read, { innerWidth: 1896, innerHeight: 963, limitReached: false, atMs: 1300 + REST_QUIET_MS, listening: 0 } as never);
});

test("a window with no resize rests after the quiet", async () => {
  const read = await restingWindow(restExpression(REST_QUIET_MS, REST_LIMIT_MS), []);
  assert.deepEqual([read.atMs, read.limitReached], [REST_QUIET_MS, false]);
});

test("a window that never rests ends at the guard, and says so", async () => {
  const read = await restingWindow(restExpression(REST_QUIET_MS, REST_LIMIT_MS), Array.from({ length: 30 }, (_, i) => (i + 1) * 150));
  assert.deepEqual([read.atMs, read.limitReached, read.listening], [REST_LIMIT_MS, true, 0]);
});

const FULL = { innerWidth: 1912, innerHeight: 948, devicePixelRatio: 1 };

test.each([
  { name: "equal", from: FULL, to: FULL, same: true },
  { name: "another height", from: FULL, to: { ...FULL, innerHeight: 988 }, same: false },
  { name: "another width", from: FULL, to: { ...FULL, innerWidth: 1896 }, same: false },
  { name: "another pixel ratio", from: FULL, to: { ...FULL, devicePixelRatio: 2 }, same: false },
  { name: "a first reading without a pixel ratio", from: AT_REST, to: FULL, same: true },
  { name: "a second reading without a pixel ratio", from: FULL, to: AT_REST, same: true },
  { name: "a failed first reading", from: { innerWidth: null, innerHeight: null }, to: FULL, same: null },
  { name: "a failed second reading", from: FULL, to: { innerWidth: 1912, innerHeight: null }, same: null },
  { name: "no first reading", from: undefined, to: FULL, same: null },
])("two readings: $name", ({ from, to, same }) => {
  assert.equal(sameViewport(from, to), same);
});

test("only a change is marked, with both sizes and between what", () => {
  const diag = diagnostics();
  assert.equal(markViewportChange(diag, { between: "start and end", from: FULL, to: FULL }), true);
  assert.equal(markViewportChange(diag, { between: "start and end", from: undefined, to: FULL }), null);
  assert.deepEqual(diag.marks, []);
  assert.equal(markViewportChange(diag, { between: "opening and start", from: AT_REST, to: { ...FULL, innerHeight: 988, targetMatch: "matched" } }), false);
  assert.deepEqual(diag.marks, [{ event: "viewportChanged", between: "opening and start", from: AT_REST, to: { ...FULL, innerHeight: 988 } }]);
});

test("a retried capture compares the marks of its own attempt only", () => {
  const entries = [{ event: "browserSelected" }, { event: "windowSized", innerHeight: 954 }, { event: "recovered" }, { event: "browserSelected" }];
  assert.equal(lastOfAttempt(entries, "windowSized"), undefined);
  assert.equal(lastOfAttempt([...entries, { event: "windowSized", innerHeight: 948 }], "windowSized")?.innerHeight, 948);
  assert.equal(lastOfAttempt([{ event: "windowSized", innerHeight: 948 }], "windowSized")?.innerHeight, 948);
});

async function holdAgainstStandIn() {
  const window = await openSizingWindow(1);
  try {
    await window.hold();
  } finally {
    window.close();
  }
}

test.each([
  { name: "a new tab is left, and the hold ends only once the holding page says it is loaded", href: "about:blank", loadedAtLook: 3, navigations: [HOLDING_PAGE] },
  { name: "a tab already on the holding page is not navigated again", href: HOLDING_PAGE, loadedAtLook: 1, navigations: [] },
])("$name", async ({ href, loadedAtLook, navigations }) => {
  await withDevelopmentTools({ href, loadedAtLook, msPerLook: 1000 }, async (seen) => {
    await holdAgainstStandIn();
    assert.deepEqual([seen.looks, seen.navigations], [loadedAtLook, navigations]);
  });
});

test("a holding page that never loads ends the hold after 5 s, and says so", async () => {
  await withDevelopmentTools({ href: "about:blank", loadedAtLook: Infinity, msPerLook: 1000 }, async (seen) => {
    await assert.rejects(holdAgainstStandIn(), /the holding page did not load/);
    assert.equal(seen.looks, 5);
  });
});
