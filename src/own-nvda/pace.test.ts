// A11-1126: our NVDA's keys held to another capture's moments, on a stand-in clock. No NVDA, no browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs } from "@rstest/core";

import { createDiagnostics } from "../capture-pure.ts";
import { anchorWith } from "../capture-setup.ts";
import { withPageClock } from "../page-clock-session.ts";
import { FakeAddon, says } from "./fake-addon.ts";
import { atOwnPace, createPace, pacedHeldMs, pacedWait, requestedOwnPace, runningPace, type OwnPace, type PaceCheckpoint, type PaceClock } from "./pace.ts";
import { ownNvdaSession } from "./session.ts";

function standIn(startMs = 1_000_000) {
  let now = startMs;
  const clock: PaceClock = { now: () => now, sleep: async (ms) => { now += ms; } };
  return { clock, pass: (ms: number) => { now += ms; } };
}

const at = (event: string, [ageMs, spanMs, keys]: [number, number, number], more: Partial<PaceCheckpoint> = {}): PaceCheckpoint =>
  ({ event, nth: 1, ageMs, spanMs, keys, ...more });
const pacing = (...checkpoints: PaceCheckpoint[]) => {
  const time = standIn();
  return { ...time, pace: createPace({ checkpoints }, time.clock) };
};

test("after a checkpoint the keys are spread from the page's age there over the other capture's time", () => {
  const { pace, pass } = pacing(at("pageSettled", [600, 0, 0]), at("readThrough", [10_000, 8_000, 4]), at("sweep", [40_000, 0, 0]));
  pace.mark("pageSettled", { waitedMs: 600 });
  pace.mark("readThrough");
  const holds: number[] = [];
  for (let key = 0; key < 4; key += 1) {
    const hold = pace.nextKeyHoldMs();
    holds.push(hold);
    pass(hold); // the age is 600 at the mark, then exactly what was asked
  }
  assert.deepEqual(holds, [9_400, 2_000, 2_000, 2_000]); // ages 10000, 12000, 14000, 16000
});

test("keys past the expected count are held to the span's end and no longer, and a late key is made at once", () => {
  const { pace, pass } = pacing(at("pageSettled", [0, 6_000, 2]), at("sweep", [0, 0, 0]));
  pace.mark("pageSettled", { waitedMs: 0 });
  assert.equal(pace.nextKeyHoldMs(), 0);
  assert.equal(pace.nextKeyHoldMs(), 3_000);
  assert.equal(pace.nextKeyHoldMs(), 6_000);
  assert.equal(pace.nextKeyHoldMs(), 6_000);
  pass(20_000);
  assert.equal(pace.nextKeyHoldMs(), 0);
});

test("a checkpoint that expects no key holds the first to its age and any after to the span's end", () => {
  const { pace } = pacing(at("pageSettled", [5_000, 2_000, 0]), at("sweep", [0, 0, 0]));
  pace.mark("pageSettled", { waitedMs: 0 });
  assert.equal(pace.nextKeyHoldMs(), 5_000);
  assert.equal(pace.nextKeyHoldMs(), 7_000);
});

test("nothing is held before the first load, and nothing after the last checkpoint", () => {
  const { pace } = pacing(at("nvdaStart", [5_000, 1_000, 1]), at("sweep", [9_000, 1_000, 1]));
  pace.mark("nvdaStart");
  assert.equal(pace.nextKeyHoldMs(), 0);
  pace.mark("pageSettled", { waitedMs: 0 });
  pace.mark("sweep");
  assert.equal(pace.nextKeyHoldMs(), 0);
});

test("the age counts from the latest load: a new load the pace does not name ends the hold, and a named one paces its own", () => {
  const { pace, pass } = pacing(at("readThrough", [30_000, 0, 0]), at("pageSettled", [4_000, 0, 0], { nth: 3 }), at("done", [0, 0, 0]));
  pace.mark("pageSettled", { waitedMs: 500 });
  pace.mark("readThrough");
  assert.equal(pace.nextKeyHoldMs(), 29_500);
  pass(29_500);
  pace.mark("pageSettled", { waitedMs: 500 }); // the second load, which the pace does not name
  assert.equal(pace.nextKeyHoldMs(), 0);
  pace.mark("pageSettled", { waitedMs: 500 });
  assert.equal(pace.nextKeyHoldMs(), 3_500);
});

test("marks are matched forward only, by name, type and the how-manieth; one that never comes is recorded", () => {
  const { pace } = pacing(
    at("pageSettled", [0, 0, 0]), at("sweep", [1_000, 0, 0], { type: "heading" }), at("sweep", [2_000, 0, 0], { type: "link" }),
    at("sweep", [3_000, 0, 0], { type: "heading", nth: 2 }), at("done", [4_000, 0, 0]),
  );
  pace.mark("pageSettled", { waitedMs: 0 });
  pace.mark("sweep", { type: "link" }); // the heading sweep is skipped
  pace.mark("sweep", { type: "heading" }); // behind the cursor now: changes nothing
  pace.mark("viewport"); // not named
  assert.equal(pace.nextKeyHoldMs(), 2_000);
  pace.mark("sweep", { type: "heading" });
  assert.equal(pace.nextKeyHoldMs(), 3_000);
  assert.deepEqual(pace.record(), {
    checkpoints: [
      { event: "pageSettled", nth: 1, askedAgeMs: 0, ageMs: 0 },
      { event: "sweep", type: "link", nth: 1, askedAgeMs: 2_000, ageMs: 0 },
      { event: "sweep", type: "heading", nth: 2, askedAgeMs: 3_000, ageMs: 0 },
    ],
    missing: [{ event: "sweep", type: "heading", nth: 1 }, { event: "done", nth: 1 }],
    holds: 2, heldMs: 5_000, longestHoldMs: 3_000,
  });
});

const WHOLE: OwnPace = { checkpoints: [at("pageSettled", [8_000, 0, 0]), at("done", [0, 0, 0])] };

test("a capture at a pace tells it each mark, records it at the end, and holds nothing afterwards", async () => {
  const diag = createDiagnostics();
  const time = standIn();
  await atOwnPace(WHOLE, diag, async (marking) => {
    marking.mark("pageSettled", { waitedMs: 0 });
    assert.equal(runningPace()!.nextKeyHoldMs(), 8_000);
    assert.equal(pacedHeldMs(), 8_000);
  }, time.clock);
  assert.equal(runningPace(), null);
  assert.equal(pacedHeldMs(), 0);
  assert.deepEqual(diag.entries.map((mark) => mark.event), ["pageSettled", "ownPace"]);
  assert.equal((diag.entries[0] as unknown as { waitedMs: number }).waitedMs, 0); // the mark keeps its own fields
  assert.equal((diag.entries[1] as unknown as { heldMs: number }).heldMs, 8_000);
});

test("a capture that fails ends its pace too, and the next one starts afresh", async () => {
  const diag = createDiagnostics();
  await assert.rejects(atOwnPace(WHOLE, diag, async (marking) => {
    marking.mark("pageSettled", { waitedMs: 0 });
    throw new Error("broke off");
  }, standIn().clock), /broke off/);
  assert.equal(runningPace(), null);
  assert.equal(diag.entries.at(-1)!.event, "ownPace");
  await atOwnPace(WHOLE, diag, async (marking) => {
    marking.mark("pageSettled", { waitedMs: 0 });
    assert.equal(runningPace()!.nextKeyHoldMs(), 8_000);
  }, standIn().clock);
});

test("without a pace: the same diagnostics, the same session, and an arrow, a quick key, Tab, Enter and typed text go out as today", async () => {
  const addon = new FakeAddon();
  addon.reply = () => says(["x"]);
  const session = ownNvdaSession({ installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" }, { start: addon.start });
  await session.start();
  const diag = createDiagnostics();
  const never: PaceClock = { now: () => assert.fail("nothing is timed"), sleep: () => assert.fail("nothing is held") };
  await atOwnPace(undefined, diag, async (marking) => {
    assert.equal(marking, diag);
    assert.equal(withPageClock(session, () => null), session);
    marking.mark("pageSettled", { waitedMs: 0 });
    await session.next();
    await session.press("h");
    await session.press("Tab");
    await session.press("Enter");
    await session.type("ab");
  }, never);
  assert.deepEqual(addon.keys, ["downarrow", "h", "tab", "enter", "a", "b"]);
  assert.deepEqual(diag.entries.map((mark) => mark.event), ["pageSettled"]);
  await session.stop();
});

test("a wait taken ahead of a key holds as long as the key would, counts no key, and is nothing when the key is due", async () => {
  const { pace, clock } = pacing(at("pageSettled", [1_000, 6_000, 2]), at("sweep", [0, 0, 0]));
  assert.equal(pace.waitForNextKey(), null); // nothing to pace from yet
  pace.mark("pageSettled", { waitedMs: 0 });
  const from = clock.now();
  await pace.waitForNextKey();
  assert.equal(clock.now() - from, 1_000);
  assert.equal(pace.waitForNextKey(), null);
  assert.equal(pace.nextKeyHoldMs(), 0); // the key waited for, still the first
  assert.equal(pace.nextKeyHoldMs(), 3_000);
  assert.equal(pace.record().heldMs, 4_000);
});

test("without a pace the wait before a probe's look is nothing: the anchor's keys go out at the same moment", async () => {
  assert.equal(pacedWait(), null);
  const sent: [string, number][] = [];
  rs.useFakeTimers();
  try {
    const from = Date.now();
    const anchoring = anchorWith({ press: async (key) => { sent.push([key, Date.now() - from]); }, settle: async () => undefined },
      async () => false);
    await anchoring; // no timer is advanced: a wait that slept would never end
    assert.deepEqual(sent, [["Escape", 0], ["Control+Home", 0]]);
    assert.equal(rs.getTimerCount(), 0);
  } finally {
    rs.useRealTimers();
  }
});

test("a checkpoint that is a word is refused as not an object", () => {
  assert.throws(() => requestedOwnPace({ checkpoints: ["sweep"] }, "own"), /checkpoints\[0\] is not an object/);
});
