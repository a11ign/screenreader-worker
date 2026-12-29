// The rule before NVDA+Tab (A11-1124), on a stand-in clock: when the key is held, what ends the wait and what is counted.
import { describe, expect, test } from "@rstest/core";

import { FocusPlace, FOCUS_PLACE_BOUNDS, type FocusPlaceIo, type NotComparable, type PageFocus, type PageFocusPlace } from "./focus-place.ts";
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

describe("the key is pressed", () => {
  test("at once where both say the same about off screen", async () => {
    for (const offscreen of [true, false]) {
      const { io, listened, asked } = world({ page: () => place(offscreen), nvda: () => near(offscreen, 140), askMs: 3 });
      const rule = new FocusPlace("wait");
      expect((await rule.beforeKey(io, 900)).endedBy).toBe("agreed");
      expect(listened).toEqual([]);
      expect(asked).toEqual({ page: 1, near: 1 });
      expect(rule.record()).toEqual({ mode: "wait", asked: 1, askedMs: 6, waits: 0, waitedMs: 0, ceilings: 0, notComparable: 0 });
    }
  });

  test("once NVDA, late, says what the page says: asked every 50 ms, with when each was asked after the last Tab", async () => {
    const { io, listened } = world({ nvda: behindUntil(1_120) });
    const rule = new FocusPlace("wait");
    const step = await rule.beforeKey(io, 900);
    expect(step).toEqual({
      first: { page: place(true), pageAtMs: 100, nvda: { rect: { left: 140, top: 40, width: 90, height: 20 }, offscreen: false }, nvdaAtMs: 100 },
      atKey: { page: place(true), pageAtMs: 250, nvda: { rect: { left: -200, top: 40, width: 90, height: 20 }, offscreen: true }, nvdaAtMs: 250 },
      endedBy: "agreed", waitedMs: 150,
    });
    expect(listened).toEqual([50, 50, 50]);
    expect(rule.record()).toMatchObject({ waits: 1, waitedMs: 150, ceilings: 0 });
  });

  test("where NVDA still says off screen and the page says on screen", async () => {
    const { io } = world({ page: () => place(false), nvda: (now) => (now < 1_080 ? near(true, 140) : near(false, 140)) });
    const step = await new FocusPlace("wait").beforeKey(io, null);
    expect(step).toMatchObject({ endedBy: "agreed", waitedMs: 100 });
    expect(step.first).toMatchObject({ pageAtMs: null, nvdaAtMs: null });
  });

  test("where the boxes agree and the states still differ: that is the browser's own answer", async () => {
    const { io, listened } = world({ nvda: () => near(false, -198, 42) });
    expect((await new FocusPlace("wait").beforeKey(io, null)).endedBy).toBe("boxes");
    expect(listened).toEqual([]);
  });

  test("the boxes agree within 2 device pixels of left and of top, and no further", async () => {
    for (const [left, top] of [[-203, 40], [-200, 43]]) {
      const { io } = world({ nvda: () => near(false, left, top) });
      expect((await new FocusPlace("wait").beforeKey(io, null)).endedBy).toBe("ceiling");
    }
  });

  test("the page's box is taken to device pixels by its ratio", async () => {
    const { io } = world({ page: () => place(true, 1.5), nvda: () => near(false, -300, 60) });
    expect((await new FocusPlace("wait").beforeKey(io, null)).endedBy).toBe("boxes");
  });

  test("when the boxes come to agree during the wait", async () => {
    const { io } = world({ nvda: (now) => near(false, now < 1_100 ? 140 : BOX.left) });
    expect(await new FocusPlace("wait").beforeKey(io, null)).toMatchObject({ endedBy: "boxes", waitedMs: 100 });
  });
});

describe("the last guard", () => {
  const never = () => near(false, 140);

  test("one key waits 1 s at most, and says so", async () => {
    const { io } = world({ nvda: never });
    const rule = new FocusPlace("wait");
    expect(await rule.beforeKey(io, null)).toMatchObject({ endedBy: "ceiling", waitedMs: FOCUS_PLACE_BOUNDS.ceilingMs });
    expect(rule.record()).toMatchObject({ waits: 1, waitedMs: 1_000, ceilings: 1 });
  });

  test("a capture's keys wait 5 s in all, the last with what is left, and none after", async () => {
    const { io, listened } = world({ nvda: never });
    const rule = new FocusPlace("wait", { captureCeilingMs: 1_200 });
    await rule.beforeKey(io, null);
    expect((await rule.beforeKey(io, null)).waitedMs).toBe(200);
    const before = listened.length;
    expect(await rule.beforeKey(io, null)).toMatchObject({ endedBy: "ceiling", waitedMs: 0 });
    expect(listened.length).toBe(before);
    expect(rule.record()).toMatchObject({ asked: 3, waits: 2, waitedMs: 1_200, ceilings: 3 });
    expect(FOCUS_PLACE_BOUNDS.captureCeilingMs).toBe(5_000);
  });

  test("the last listen of a wait does not pass its end", async () => {
    const { io, listened } = world({ nvda: never });
    await new FocusPlace("wait", { ceilingMs: 70 }).beforeKey(io, null);
    expect(listened).toEqual([50, 20]);
  });
});

describe("what cannot be compared is pressed at once and counted", () => {
  const reasons: NotComparable[] = ["no element", "frame", "closed shadow root", "no box"];

  test.each(reasons)("%s: NVDA is not asked", async (reason) => {
    const { io, asked, listened } = world({ page: () => ({ notComparable: reason }) });
    const rule = new FocusPlace("wait");
    const step = await rule.beforeKey(io, null);
    expect(step).toMatchObject({ endedBy: "not-comparable", first: { page: null, nvda: null, notComparable: reason } });
    expect(asked.near).toBe(0);
    expect(listened).toEqual([]);
    expect(rule.record()).toMatchObject({ notComparable: 1, waits: 0 });
  });

  test.each([
    ["page unanswered", { page: () => null }],
    ["nvda unanswered", { nvda: () => null }],
    ["no nvda place", { nvda: (): NearAnswer => ({ rect: null, text: null, focus: null }) }],
    ["no nvda place", { nvda: (): NearAnswer => ({ rect: null, text: null, focus: { states: [], rect: null } }) }],
  ] as [NotComparable, World][])("%s", async (reason, answers) => {
    const { io } = world(answers);
    const rule = new FocusPlace("wait");
    expect(await rule.beforeKey(io, null)).toMatchObject({ endedBy: "not-comparable", first: { notComparable: reason } });
    expect(rule.record().notComparable).toBe(1);
  });

  test("also when it comes to that during a wait", async () => {
    const { io } = world({ page: (now) => (now < 1_100 ? place(true) : { notComparable: "no element" }), nvda: () => near(false, 140) });
    const rule = new FocusPlace("wait");
    expect(await rule.beforeKey(io, null)).toMatchObject({ endedBy: "not-comparable", waitedMs: 100 });
    expect(rule.record()).toMatchObject({ notComparable: 1, waits: 1, ceilings: 0 });
  });
});

describe('"record" never waits', () => {
  test("it says the key was pressed while they differed, and asks again 250 ms and 1 s after the key", async () => {
    const { io, clock, listened } = world({ nvda: behindUntil(1_400), askMs: 2 });
    const rule = new FocusPlace("record");
    const step = await rule.beforeKey(io, 1_000);
    expect(step.endedBy).toBe("differs");
    expect(listened).toEqual([]);
    const sentAt = clock.now;
    await rule.afterKey(io, step, { tabAt: 1_000, sentAt });
    expect(step.later!.map((sample) => [sample.pageAtMs! - (sentAt - 1_000), sample.nvda!.offscreen])).toEqual([[250, false], [1_000, true]]);
    expect(rule.record()).toEqual({ mode: "record", asked: 1, askedMs: 4, waits: 0, waitedMs: 0, ceilings: 0, notComparable: 0 });
  });

  test("an ask whose time has passed is made at once", async () => {
    const { io, listened } = world();
    const rule = new FocusPlace("record");
    const step = await rule.beforeKey(io, null);
    await rule.afterKey(io, step, { tabAt: null, sentAt: 0 });
    expect(listened).toEqual([0, 0]);
  });

  test('"wait" asks nothing after the key', async () => {
    const { io, asked } = world();
    const rule = new FocusPlace("wait");
    const step = await rule.beforeKey(io, null);
    await rule.afterKey(io, step, { tabAt: null, sentAt: 1_000 });
    expect(asked).toEqual({ page: 1, near: 1 });
    expect(step).not.toHaveProperty("later");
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
