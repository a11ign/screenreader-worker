/** The sweep's walk decision (A11-695), driven through the real `walkSweep` and `sweepInDirection` over a modelled page. */
import { strict as assert } from "node:assert";

import { test } from "@rstest/core";

import { MAX_SWEEP_STEPS, sweepInDirection, walkSweep } from "./capture-probes.ts";

type Trips = Parameters<typeof walkSweep>[0];
const newTrips = (): Trips => ({ count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 });
const PREV = { dir: "prev" }, NEXT = { dir: "next" };

/**
 * A page of `n` links at positions 0..n-1 and a caret that is a number: `anchorEnd` puts it past the last link, or ON the
 * last one (`underCaret`), which a quick-navigation step never reaches. The fake NVDA answers by caret position.
 */
function modelledPage(n: number, { underCaret = false, caretAt = n }: { underCaret?: boolean, caretAt?: number } = {}) {
  const log: string[] = [];
  const m = { caret: caretAt, log, prevSteps: 0, nextSteps: 0, anchors: [] as string[] };
  const io = {
    perform: async (cmd: object) => {
      const forward = (cmd as { dir: string }).dir === "next";
      if (forward) m.nextSteps += 1; else m.prevSteps += 1;
      const at = forward ? m.caret + 1 : m.caret - 1;
      if (at < 0 || at >= n) log.push(forward ? "no next link" : "no previous link");
      else { m.caret = at; log.push(`link ${at}`); }
    },
    spokenPhraseLog: async () => log.slice(),
  };
  const anchorEnd = async () => { m.anchors.push("end"); m.caret = underCaret ? n - 1 : n; };
  const anchorTop = async () => { m.anchors.push("top"); m.caret = -1; };
  return { m, io, anchorEnd, anchorTop };
}

function sweepOf(page: ReturnType<typeof modelledPage>, extra: Partial<Parameters<typeof walkSweep>[1]> = {}) {
  const trips = newTrips();
  const out: string[] = [];
  const ctx = { label: "link", out, seenKeys: new Set<string>(), onItem: null, deadline: Date.now() + 60_000, diag: undefined as never, trips };
  const walks = {
    type: "link",
    prev: () => sweepInDirection(PREV, ctx, page.io), next: () => sweepInDirection(NEXT, ctx, page.io),
    found: () => out.length, onPrevDone: () => undefined,
    anchorEnd: page.anchorEnd, anchorTop: page.anchorTop, escape: async () => undefined,
    tailStep: () => page.io.perform(PREV),
    readHead: async () => false,
    ...extra,
  };
  return { out, run: () => walkSweep(trips, walks as Parameters<typeof walkSweep>[1]) };
}

test("a leaf sweep anchored at the end records all 10 links in reverse order with a tail check of at most 3 steps", async () => {
  const page = modelledPage(10);
  const { out, run } = sweepOf(page);
  const r = await run();
  assert.deepEqual(out, Array.from({ length: 10 }, (_, i) => `link ${9 - i}`));
  assert.equal(r.forward, "tail");
  assert.equal(r.anchored, true);
  assert.equal(r.prevOutcome?.steps, 10);
  // the tail's one unrecorded step is counted in prevSteps by the model: 10 reads, 1 "no previous", then 1 tail step
  assert.ok(page.m.nextSteps <= 3, `forward steps ${page.m.nextSteps}`);
  assert.equal(r.nextOutcome?.stop, "exhausted");
});

test("the link under the caret at the end is found by the tail check", async () => {
  const page = modelledPage(10, { underCaret: true });
  const { out, run } = sweepOf(page);
  await run();
  assert.equal(out.length, 10);
  assert.equal(out[out.length - 1], "link 9", "the last link, unreachable backwards, is the tail's row");
  assert.equal(out[0], "link 8");
});

test("200 links: the backward walk caps at 150 and the walk from the top records the rest, wherever the caret was", async () => {
  for (const caretAt of [0, 73, 200]) {
    const page = modelledPage(200, { caretAt });
    const { out, run } = sweepOf(page);
    const r = await run();
    assert.equal(r.prevOutcome?.stop, "cap");
    assert.equal(r.prevOutcome?.steps, MAX_SWEEP_STEPS);
    assert.equal(r.forward, "fromTop");
    assert.equal(new Set(out).size, 200, `caret ${caretAt}`);
    assert.deepEqual(page.m.anchors, ["end", "top", "top"], "no first element was read, so the walk starts from the top again");
  }
});

test("a first-step silence that speaks after Escape records the rows and recovered: true", async () => {
  const page = modelledPage(4);
  let escaped = 0;
  const { out, run } = sweepOf(page, {
    escape: async () => { escaped += 1; },
    prev: (() => {
      let calls = 0;
      return async () => {
        calls += 1;
        if (calls === 1) return { stop: "silent", steps: 0 };
        out.push("link 3", "link 2");
        return { stop: "exhausted", steps: 2 };
      };
    })(),
    next: async () => ({ stop: "exhausted", steps: 0 }),
  });
  const r = await run();
  assert.equal(escaped, 1);
  assert.deepEqual(r.silentRecovery, { tried: true, recovered: true });
  assert.equal(r.forward, "tail");
});

test("a page that stays silent is retried exactly once and recorded silent", async () => {
  const page = modelledPage(4);
  let escaped = 0, prevCalls = 0;
  const { run } = sweepOf(page, {
    escape: async () => { escaped += 1; },
    prev: async () => { prevCalls += 1; return { stop: "silent", steps: 0 }; },
    next: async () => ({ stop: "silent", steps: 0 }),
  });
  const r = await run();
  assert.equal(prevCalls, 2);
  assert.equal(escaped, 1);
  assert.equal(r.prevOutcome?.stop, "silent");
  assert.deepEqual(r.silentRecovery, { tried: true, recovered: false });
  assert.equal(r.forward, "fromHere");
});

test("a container sweep keeps both walks and anchors nothing", async () => {
  const page = modelledPage(3);
  const { run } = sweepOf(page, { type: "list" });
  const r = await run();
  assert.equal(r.anchored, false);
  assert.equal(r.forward, "fromHere");
  assert.deepEqual(page.m.anchors, []);
});

test("a sweep that activates controls keeps its whole forward walk, so a field an activation inserted below is still read", async () => {
  const page = modelledPage(4);
  const { run } = sweepOf(page, { activates: true });
  const r = await run();
  assert.equal(r.anchored, true);
  assert.equal(r.forward, "fromHere");
});

test("a container sweep that hears nothing at its first step is not retried", async () => {
  const page = modelledPage(4);
  let prevCalls = 0;
  const { run } = sweepOf(page, { type: "list", prev: async () => { prevCalls += 1; return { stop: "silent", steps: 0 }; } });
  const r = await run();
  assert.equal(prevCalls, 1);
  assert.equal(r.silentRecovery, undefined);
});

test("A11-819: the only link is under the caret at the end and the census says there is one: the walk from the top records it", async () => {
  const page = modelledPage(1, { underCaret: true });
  const { out, run } = sweepOf(page, { mayHold: true });
  const r = await run();
  assert.equal(r.forward, "fromTop");
  assert.deepEqual(out, ["link 0"]);
});

test("A11-819: an empty sweep of a page that holds none of the type, or could not say, keeps the tail check", async () => {
  for (const mayHold of [false, undefined]) {
    const page = modelledPage(0);
    const r = await sweepOf(page, { mayHold }).run();
    assert.equal(r.forward, "tail", `mayHold ${mayHold}`);
    assert.deepEqual(page.m.anchors, ["end", "end"], `mayHold ${mayHold}: never goes to the top`);
  }
});
