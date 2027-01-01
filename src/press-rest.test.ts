// A11-969: the rest before a press: how long it waits for a scroll to end, and what it tallies. Who rests is in `press-last.test.ts`.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { createDiagnostics } from "./capture-pure.ts";
import { atOwnPace } from "./own-nvda/pace.ts";
import { restAfterScroll, restsFromNow, SCROLL_MAX_MS } from "./press-rest.ts";

/** A clock that only sleeping moves, over a page that last scrolled at `scrolledAt(now)`. */
async function rest(sinceAt: (now: number) => number | null | undefined) {
  let now = 0;
  const rests = restsFromNow();
  await restAfterScroll({ sinceScrollMs: async () => sinceAt(now), sleep: async (ms) => { now += ms; }, now: () => now });
  return { waited: now, tally: rests() };
}

test("a press after a scroll waits until nothing has scrolled for more than 250 ms, and is tallied", async () => {
  assert.deepEqual(await rest((now) => now + 100), { waited: 151, tally: { count: 1, ms: 151, unread: 0 } });
});

test("a scroll long past, or none at all, is no rest", async () => {
  assert.deepEqual(await rest(() => 251), { waited: 0, tally: { count: 0, ms: 0, unread: 0 } });
  assert.deepEqual(await rest(() => null), { waited: 0, tally: { count: 0, ms: 0, unread: 0 } });
});

test("a page that never stops scrolling is pressed after 1 s", async () => {
  assert.equal(SCROLL_MAX_MS, 1_000);
  assert.deepEqual(await rest(() => 0), { waited: 1_000, tally: { count: 1, ms: 1_000, unread: 0 } });
});

test("a page that cannot be asked is not waited for, and is counted", async () => {
  assert.deepEqual(await rest(() => undefined), { waited: 0, tally: { count: 0, ms: 0, unread: 1 } });
});

test("a page that does not answer is not waited for past the limit", { timeout: 5_000 }, async () => {
  const rests = restsFromNow();
  const from = Date.now();
  await restAfterScroll({ sinceScrollMs: () => new Promise(() => undefined) });
  assert.ok(Date.now() - from < SCROLL_MAX_MS + 500);
  assert.equal(rests().unread, 1);
});

test("a paced capture waits for its pace before the rest, so nothing comes between the rest and the press (A11-1126)", async () => {
  const log: string[] = [];
  const checkpoint = (event: string) => ({ event, nth: 1, ageMs: 5_000, spanMs: 0, keys: 0 });
  const clock = { now: () => 0, sleep: async (ms: number) => { log.push(`held ${ms}`); } };
  await atOwnPace({ checkpoints: [checkpoint("pageSettled"), checkpoint("done")] }, createDiagnostics(), async (diag) => {
    diag.mark("pageSettled", { waitedMs: 0 });
    await restAfterScroll({ sinceScrollMs: async () => { log.push("asked"); return null; } });
  }, clock);
  assert.deepEqual(log, ["held 5000", "asked"]);
});
