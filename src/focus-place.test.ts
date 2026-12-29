// What is recorded before and after NVDA+Tab (A11-1124), on a stand-in clock.
import { describe, expect, test } from "@rstest/core";

import { FocusPlace, type FocusPlaceIo, type NotComparable, type PageFocus, type PageFocusPlace } from "./focus-place.ts";
import type { NearAnswer } from "./page-caught-up.ts";
import { watchPageChanges } from "./page-changes.ts";

const BOX = { left: -200, top: 40, width: 90, height: 20 };
const place = (offscreen: boolean, ratio = 1): PageFocusPlace => ({ box: BOX, offscreen, ratio, scrolled: [] });
const near = (offscreen: boolean, left = BOX.left, top = BOX.top): NearAnswer =>
  ({ rect: null, text: null, focus: { states: offscreen ? ["FOCUSED", "OFFSCREEN"] : ["FOCUSED"], rect: { left, top, width: 90, height: 20 } } });
/** NVDA's answer from a tree that lags: where the link stood before, until `at`. */
const behindUntil = (at: number) => (now: number) => (now < at ? near(false, 140) : near(true));

interface World { page?: (now: number) => PageFocus | null; nvda?: (now: number) => NearAnswer | null; askMs?: number }

/** A page question takes `askMs` and so does NVDA's; `listened` holds each wait. */
function world({ page = () => place(true), nvda = () => near(true), askMs = 0 }: World = {}) {
  const clock = { now: 1_000 };
  const listened: number[] = [];
  const asked = { page: 0, near: 0 };
  const io: FocusPlaceIo = {
    page: async () => { asked.page += 1; clock.now += askMs; return page(clock.now); },
    near: async () => { asked.near += 1; clock.now += askMs; return nvda(clock.now); },
    listen: async (ms) => { listened.push(ms); clock.now += ms; },
    now: () => clock.now,
  };
  return { io, clock, listened, asked };
}

describe("before the key", () => {
  test("one question of each, with when each was asked after the last Tab, and no wait though they differ", async () => {
    const { io, listened, asked } = world({ nvda: () => near(false, 140), askMs: 3 });
    const rule = new FocusPlace();
    expect(await rule.beforeKey(io, 900)).toEqual({
      first: { page: place(true), pageAtMs: 100, nvda: { rect: { left: 140, top: 40, width: 90, height: 20 }, offscreen: false }, nvdaAtMs: 103 },
    });
    expect(listened).toEqual([]);
    expect(asked).toEqual({ page: 1, near: 1 });
    expect(rule.record()).toEqual({ mode: "record", asked: 1, askedMs: 6, notComparable: 0 });
  });

  test("with no Tab before it, no time is said", async () => {
    const { io } = world();
    expect((await new FocusPlace().beforeKey(io, null)).first).toMatchObject({ pageAtMs: null, nvdaAtMs: null });
  });
});

describe("what cannot be compared is counted", () => {
  const reasons: NotComparable[] = ["no element", "frame", "closed shadow root", "no box"];

  test.each(reasons)("%s: NVDA is not asked", async (reason) => {
    const { io, asked } = world({ page: () => ({ notComparable: reason }) });
    const rule = new FocusPlace();
    expect(await rule.beforeKey(io, null)).toMatchObject({ first: { page: null, nvda: null, notComparable: reason } });
    expect(asked.near).toBe(0);
    expect(rule.record().notComparable).toBe(1);
  });

  test.each([
    ["page unanswered", { page: () => null }],
    ["nvda unanswered", { nvda: () => null }],
    ["no nvda place", { nvda: (): NearAnswer => ({ rect: null, text: null, focus: null }) }],
    ["no nvda place", { nvda: (): NearAnswer => ({ rect: null, text: null, focus: { states: [], rect: null } }) }],
  ] as [NotComparable, World][])("%s", async (reason, answers) => {
    const { io } = world(answers);
    const rule = new FocusPlace();
    expect(await rule.beforeKey(io, null)).toMatchObject({ first: { notComparable: reason } });
    expect(rule.record().notComparable).toBe(1);
  });
});

describe("after the key", () => {
  test("both are asked again 250 ms and 1 s after it", async () => {
    const { io, clock } = world({ nvda: behindUntil(1_400), askMs: 2 });
    const rule = new FocusPlace();
    const step = await rule.beforeKey(io, 1_000);
    const sentAt = clock.now;
    await rule.afterKey(io, step, { tabAt: 1_000, sentAt });
    expect(step.later!.map((sample) => [sample.pageAtMs! - (sentAt - 1_000), sample.nvda!.offscreen])).toEqual([[250, false], [1_000, true]]);
    expect(rule.record()).toEqual({ mode: "record", asked: 1, askedMs: 4, notComparable: 0 });
  });

  test("an ask whose time has passed is made at once", async () => {
    const { io, listened } = world();
    const rule = new FocusPlace();
    const step = await rule.beforeKey(io, null);
    await rule.afterKey(io, step, { tabAt: null, sentAt: 0 });
    expect(listened).toEqual([0, 0]);
  });
});

// The page watch's side of the question, with a made-up DevTools socket.
describe("the page watch asks where the focus is", () => {
  const watching = (value: unknown) => watchPageChanges({ open: () => ({
    send: async (method: string) => (method === "Page.getFrameTree" ? { frameTree: { frame: { id: "frame" } } }
      : method === "Page.createIsolatedWorld" ? { executionContextId: 1 } : { result: { value } }),
    dropped: () => false,
    close: () => undefined,
  }) as never });

  test("and hands on the page's answer", async () => {
    expect(await watching(place(true)).focused()).toEqual(place(true));
  });

  test("and says null where the page answered nothing", async () => {
    expect(await watching(undefined).focused()).toBeNull();
  });
});
