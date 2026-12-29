// THE RULE BEFORE A KEY (A11-1091), with its askers passed in and a clock of its own: no browser and no NVDA.
import { describe, expect, test } from "@rstest/core";
import { CATCH_UP_BOUNDS, CatchUp, type CatchUpBounds, type CatchUpIo, type NearAnswer } from "./page-caught-up.ts";
import type { PageAnswer, PageQuestion } from "./page-changes.ts";

const RECT = { left: 0, top: 0, width: 100, height: 20 };
const still: PageAnswer = { origin: 1, ready: true, stillForMs: 9_999, changed: false, nearStillForMs: null, opaque: false, frameMs: 0, sinceChangeMs: null, byHeight: false };
const NEAR: NearAnswer = { rect: RECT, text: "next", focus: { states: [], rect: null } };

/** A page and an NVDA described by what they say at a moment of the fake clock. */
function world({ page = () => still, near = () => NEAR, bufferAt = () => null, changedSinceKey = false, loading = () => false }: {
  page?: (at: number, question: PageQuestion) => PageAnswer | null;
  near?: (at: number) => NearAnswer | null;
  bufferAt?: (at: number) => number | null;
  changedSinceKey?: boolean;
  loading?: (at: number) => boolean;
} = {}) {
  let at = 1_000;
  const log: string[] = [];
  const io: CatchUpIo = {
    page: {
      ask: async (question) => { log.push(question.rect ? "page:near" : "page"); return page(at, question); },
      ignore: async () => { log.push("ignore"); },
    },
    near: async () => { log.push("near"); return near(at); },
    marker: async () => { log.push("marker"); },
    listen: async (ms) => { at += Math.max(1, ms); },
    bufferChangedAt: () => bufferAt(at),
    changedSinceKey: () => changedSinceKey,
    bufferLoading: () => loading(at),
    now: () => at,
  };
  return { io, log, now: () => at };
}

/** A rule whose document has already had a key, so the next question is about the line. */
async function seen(bounds: Partial<CatchUpBounds> = {}) {
  const rule = new CatchUp(bounds);
  await rule.beforeKey(world().io);
  return rule;
}

/** A page whose change near the line ends at `untilMs` of the clock. */
const changingUntil = (untilMs: number) => (at: number): PageAnswer => {
  const stillFor = Math.max(0, at - untilMs);
  return { ...still, changed: stillFor < 300, stillForMs: stillFor, nearStillForMs: stillFor < 300 ? stillFor : null };
};

describe("near the line", () => {
  test("nothing changed: one question of the page, and NVDA is not asked", async () => {
    const rule = await seen();
    const { io, log } = world();
    expect(await rule.beforeKey(io)).toBeNull();
    expect(log).toEqual(["page"]);
  });

  test("a change elsewhere: NVDA says where, the page says nothing there, and the key goes at once", async () => {
    const rule = await seen();
    const { io, log, now } = world({ page: () => ({ ...still, changed: true, stillForMs: 0 }) });
    expect(await rule.beforeKey(io)).toBeNull();
    expect(log).toEqual(["page", "near", "page:near"]);
    expect(now()).toBe(1_000);
  });

  test("a change near: the key goes 300 ms after the last one, after a marker and a second near that agrees", async () => {
    const rule = await seen();
    const { io, log, now } = world({ page: changingUntil(2_000) });
    expect(await rule.beforeKey(io)).toMatchObject({ why: "near", endedBy: "quiet" });
    expect(now()).toBe(2_300);
    expect(log.slice(-3)).toEqual(["marker", "near", "page:near"]);
  });

  test("an update of NVDA's buffer with nothing changed and nothing that can hide a change: NVDA is not asked", async () => {
    const rule = await seen();
    const { io, log } = world({ changedSinceKey: true });
    expect(await rule.beforeKey(io)).toBeNull();
    expect(log).toEqual(["page"]);
  });

  test("an answer judged by height alone is counted", async () => {
    const rule = await seen();
    await rule.beforeKey(world({ page: (_at, { rect }) => ({ ...still, changed: true, stillForMs: 0, byHeight: rect !== null }) }).io);
    expect(rule.record().byHeight).toBe(1);
  });

  test.each([
    ["the line's place", (at: number): NearAnswer => ({ ...NEAR, rect: { ...RECT, top: at < 1_600 ? at : 40 } })],
    ["the next line's text", (at: number): NearAnswer => ({ ...NEAR, text: at < 1_600 ? String(at) : "last" })],
  ])("a second near that differs in %s is asked again", async (_name, near) => {
    const rule = await seen();
    const { io, log, now } = world({ page: changingUntil(1_000), near });
    expect(await rule.beforeKey(io)).toMatchObject({ endedBy: "quiet" });
    expect(now()).toBeGreaterThanOrEqual(1_300);
    expect(log.filter((entry) => entry === "marker").length).toBeGreaterThan(1);
  });

  test("a page that never stops ends on the ceiling, which names it and has it remembered", async () => {
    const rule = await seen();
    const { io, log } = world({ page: () => ({ ...still, changed: true, stillForMs: 0, nearStillForMs: 0 }) });
    expect(await rule.beforeKey(io)).toEqual({ why: "near", endedBy: "ceiling", ms: CATCH_UP_BOUNDS.ceilingMs, missing: "page" });
    expect(log).toContain("ignore");
    expect(rule.record()).toMatchObject({ waits: 2, ceilings: 1, waitedMs: 4_500 }); // with the first document's load
  });

  test("an activation waits its shorter bound, and remembers nothing: 1 s does not show a change never stops", async () => {
    const rule = await seen();
    const { io, log } = world({ page: () => ({ ...still, changed: true, stillForMs: 0, nearStillForMs: 0 }) });
    expect(await rule.beforeKey(io, { short: true })).toMatchObject({ endedBy: "ceiling", ms: CATCH_UP_BOUNDS.shortCeilingMs });
    expect(log).not.toContain("ignore");
  });

  test("the capture's bound cuts a wait short, then no key waits near a line, and both are counted", async () => {
    const rule = await seen({ captureCeilingMs: 5_000 });
    const never = () => ({ ...still, changed: true, stillForMs: 0, nearStillForMs: 0 });
    expect(await rule.beforeKey(world({ page: never }).io)).toMatchObject({ ms: 4_000 });
    const second = world({ page: never });
    expect(await rule.beforeKey(second.io)).toMatchObject({ ms: 1_000 });
    expect(second.log).not.toContain("ignore"); // cut short, the change has not shown that it never stops
    expect(await rule.beforeKey(world({ page: never }).io)).toBeNull();
    expect(rule.record()).toMatchObject({ waits: 3, ceilings: 3, waitedMs: 5_500 }); // the load's 500 ms is not of the bound
  });
});

describe("near the line: what the page cannot see, and what is not answered", () => {
  test("a frame near the line, which the page cannot see into, is waited for by the buffer's quiet", async () => {
    const rule = await seen();
    const { io, now } = world({
      page: (_at, { rect, anywhere }) => ({ ...still, opaque: Boolean(rect) || Boolean(anywhere) }),
      bufferAt: (at) => Math.min(at, 1_500),
      changedSinceKey: true,
    });
    expect(await rule.beforeKey(io)).toMatchObject({ endedBy: "quiet" });
    expect(now()).toBe(1_800);
  });

  test("a frame near the line with no buffer update since the last key is not waited for", async () => {
    const rule = await seen();
    const { io } = world({ page: (_at, { rect }) => ({ ...still, changed: true, opaque: Boolean(rect) }), bufferAt: () => 1_000 });
    expect(await rule.beforeKey(io)).toBeNull();
  });

  test("a buffer still updating at the ceiling is named as the missing signal", async () => {
    const rule = await seen();
    const { io } = world({ page: (_at, { rect, anywhere }) => ({ ...still, opaque: Boolean(rect) || Boolean(anywhere) }), bufferAt: (at) => at, changedSinceKey: true });
    expect(await rule.beforeKey(io)).toMatchObject({ endedBy: "ceiling", missing: "buffer" });
  });

  test("the questions before the wait are part of its bound", async () => {
    const rule = await seen();
    const slow = world({ page: () => ({ ...still, changed: true, nearStillForMs: 0 }) });
    const near = slow.io.near;
    slow.io.near = async () => { await slow.io.listen(500); return near(); };
    const held = await rule.beforeKey(slow.io);
    expect(held!.ms).toBeLessThan(CATCH_UP_BOUNDS.ceilingMs + 600);
  });

  test("a line that moves with nothing changing is not asked about without pause, and nothing is remembered", async () => {
    const rule = await seen();
    const { io, log } = world({ page: changingUntil(1_000), near: (at) => ({ ...NEAR, rect: { ...RECT, top: at } }) });
    expect(await rule.beforeKey(io)).toMatchObject({ endedBy: "ceiling", missing: "line" });
    expect(log.filter((entry) => entry === "near").length).toBeLessThanOrEqual(CATCH_UP_BOUNDS.ceilingMs / CATCH_UP_BOUNDS.askEveryMs + 2);
    expect(log).not.toContain("ignore");
  });

  test("NVDA saying no place presses the key", async () => {
    const rule = await seen();
    const { io } = world({ page: () => ({ ...still, changed: true, nearStillForMs: 0 }), near: () => ({ ...NEAR, rect: null }) });
    expect(await rule.beforeKey(io)).toBeNull();
    expect(rule.record().unanswered).toBe(0);
  });

  test("a near never answered presses the key and is counted", async () => {
    const rule = await seen();
    const { io } = world({ page: () => ({ ...still, changed: true }), near: () => null });
    expect(await rule.beforeKey(io)).toBeNull();
    expect(rule.record().unanswered).toBe(1);
  });

  test("a page that does not answer presses the key and is counted", async () => {
    const rule = await seen();
    expect(await rule.beforeKey(world({ page: () => null }).io)).toBeNull();
    expect(rule.record()).toMatchObject({ asked: 2, unanswered: 1 });
  });

  test("a page that stops answering during a wait ends it on the bound", async () => {
    const rule = await seen();
    const { io } = world({ page: (at) => (at > 1_000 ? null : { ...still, changed: true, nearStillForMs: 0 }) });
    expect(await rule.beforeKey(io)).toMatchObject({ endedBy: "ceiling", missing: "page" });
  });
});

describe("what the record keeps of the questions before a key", () => {
  test("a key that was not held: the page's answer, with no near", async () => {
    const rule = await seen();
    await rule.beforeKey(world({ page: () => ({ ...still, stillForMs: 1_234.4, sinceChangeMs: 2_000.6, frameMs: 33.6 }) }).io);
    expect(rule.lastQuestion()).toEqual({ ms: 0, frameMs: 34, changed: false, stillForMs: 1_234, sinceChangeMs: 2_001, bufferChanged: false });
  });

  test("NVDA asked: the first near and the page's answer about its place, though a later one differs", async () => {
    const rule = await seen();
    const { io } = world({ page: changingUntil(1_000), near: () => ({ ...NEAR, wholeDocument: true }), changedSinceKey: true });
    await rule.beforeKey(io);
    expect(rule.lastQuestion()).toEqual({ ms: 0, frameMs: 0, changed: true, stillForMs: 0, sinceChangeMs: null, bufferChanged: true,
      near: { answered: true, placed: true, wholeDocument: true, nearStillForMs: 0, opaque: false } });
  });

  test.each([
    ["never answered", null, { answered: false }],
    ["with no place", { ...NEAR, rect: null }, { answered: true, placed: false }],
  ])("a near %s is kept as that", async (_name, near, kept) => {
    const rule = await seen();
    await rule.beforeKey(world({ page: () => ({ ...still, changed: true }), near: () => near }).io);
    expect(rule.lastQuestion()!.near).toEqual(kept);
  });

  test("a load asks NVDA too, and that is kept: of the focus, with no place asked of the page", async () => {
    const rule = new CatchUp();
    await rule.beforeKey(world({ near: () => ({ ...NEAR, wholeDocument: true }) }).io);
    expect(rule.lastQuestion()!.near).toEqual({ answered: true, placed: true, wholeDocument: true });
  });

  test("a page that did not answer leaves only what was known without it", async () => {
    const rule = await seen();
    await rule.beforeKey(world({ page: () => null }).io);
    expect(rule.lastQuestion()).toEqual({ ms: 0, bufferChanged: false });
  });
});

describe("after a load", () => {
  test("a new document is waited for until 500 ms quiet, with the focus the same at both ends", async () => {
    const rule = new CatchUp();
    const { io, log, now } = world({ page: (at) => ({ ...still, stillForMs: at - 1_000 }) });
    expect(await rule.beforeKey(io)).toEqual({ why: "load", endedBy: "quiet", ms: 500 });
    expect(now()).toBe(1_500);
    expect(log.filter((entry) => entry === "near")).toHaveLength(2);
  });

  test("a focus object that moves is waited for until it stands", async () => {
    const near = (at: number): NearAnswer => ({ ...NEAR, focus: { states: at < 1_400 ? ["OFFSCREEN"] : [], rect: null } });
    const { io, now } = world({ near });
    expect(await new CatchUp().beforeKey(io)).toMatchObject({ endedBy: "quiet" });
    expect(now()).toBe(2_000);
  });

  test.each([
    ["a page not yet loaded", { page: (at: number) => ({ ...still, ready: at >= 2_000 }) }, 2_000],
    ["NVDA's buffer loading", { loading: (at: number) => at < 2_000 }, 2_000],
    ["a buffer update", { bufferAt: (at: number) => Math.min(at, 2_000) }, 2_500],
    ["a change or a scroll on the page", { page: (at: number) => ({ ...still, stillForMs: Math.max(0, at - 2_000) }) }, 2_500],
  ])("%s holds the key", async (_name, parts, endsAt) => {
    const { io, now } = world(parts);
    expect(await new CatchUp().beforeKey(io)).toMatchObject({ why: "load", endedBy: "quiet" });
    expect(now()).toBeGreaterThanOrEqual(endsAt);
    expect(now()).toBeLessThan(endsAt + 100);
  });

  test("a document replaced during the wait starts the quiet again", async () => {
    const rule = new CatchUp();
    const { io, now } = world({ page: (at) => ({ ...still, origin: at < 1_400 ? 1 : 2 }) });
    expect(await rule.beforeKey(io)).toMatchObject({ endedBy: "quiet" });
    expect(now()).toBe(1_900);
    const next = world({ page: () => ({ ...still, origin: 2 }) });
    expect(await rule.beforeKey(next.io)).toBeNull(); // the new document is the one the key was pressed in
  });

  test("a page that never stops ends on the ceiling, is remembered, and does not count against the capture's waits", async () => {
    const rule = new CatchUp({ captureCeilingMs: 100 });
    const { io, log } = world({ page: () => ({ ...still, stillForMs: 0 }) });
    expect(await rule.beforeKey(io)).toEqual({ why: "load", endedBy: "ceiling", ms: 4_000, missing: "page" });
    expect(log).toContain("ignore");
    const later = world({ page: changingUntil(1_000) });
    expect(await rule.beforeKey(later.io)).toMatchObject({ why: "near", endedBy: "ceiling", ms: 100 });
  });

  test("a load that never completes is not taken for a page that never stops", async () => {
    const { io, log } = world({ page: () => ({ ...still, ready: false, stillForMs: 0 }) });
    expect(await new CatchUp().beforeKey(io)).toMatchObject({ endedBy: "ceiling", missing: "load" });
    expect(log).not.toContain("ignore");
  });

  test("a document being replaced, which cannot answer for a moment, is asked again", async () => {
    const rule = new CatchUp();
    const { io, now } = world({ page: (at) => (at > 1_000 && at < 1_300 ? null : still) });
    expect(await rule.beforeKey(io)).toMatchObject({ why: "load", endedBy: "quiet" });
    expect(now()).toBeGreaterThanOrEqual(1_500);
    expect(rule.record().unanswered).toBe(1); // one key, however many questions
  });

  test("a page that stays unanswering after a load is given up after 1 s", async () => {
    const { io, now } = world({ page: (at) => (at > 1_000 ? null : still) });
    expect(await new CatchUp().beforeKey(io)).toMatchObject({ endedBy: "ceiling", missing: "load" });
    expect(now()).toBeLessThan(1_000 + CATCH_UP_BOUNDS.unansweredMs + 2 * CATCH_UP_BOUNDS.askEveryMs);
  });

  test("an activation's wait after a load has the activation's bound", async () => {
    const { io, log } = world({ page: () => ({ ...still, stillForMs: 0 }) });
    expect(await new CatchUp().beforeKey(io, { short: true })).toMatchObject({ ms: 1_000 });
    expect(log).not.toContain("ignore");
  });
});
