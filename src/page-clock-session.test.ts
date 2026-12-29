// A11-985: the session of a held capture makes the move each call's input is owed, for either backend.
import { test } from "node:test";
import { rs } from "@rstest/core";
import assert from "node:assert/strict";

import { createDiagnostics } from "./capture-pure.ts";
import { NAV_TIMEOUT_MS, withTimeout } from "./capture-setup.ts";
import { atOwnPace, type Pace } from "./own-nvda/pace.ts";
import { guidepupSession, type GuidepupNvda } from "./guidepup-session.ts";
import { LONGEST_INPUT_MOVE_MS } from "./held-timers.ts";
import { actBoundMs, HELD_KEY_CALL_BOUND_MS, typeBoundMs, withPageClock, type HeldCall } from "./page-clock-session.ts";
import type { ScreenReaderSession } from "./screen-reader-session.ts";

const MOVING = ["press", "perform", "type", "act", "next"] as const;
const READS = ["itemText", "lastSpokenPhrase", "spokenPhraseLog", "clearSpokenPhraseLog"] as const;

function fake(log: string[]): GuidepupNvda {
  const call = (name: string) => async (...args: unknown[]) => { log.push([name, ...args].join(" ")); return name; };
  return { keyboardCommands: {}, ...Object.fromEntries([...MOVING, ...READS].map((name) => [name, call(name)])) } as unknown as GuidepupNvda;
}

const movesInto = (log: string[]) => () => ({ settle: async () => { log.push("settle"); }, pay: async () => { log.push("pay"); } });

/** Ours is its own object with optional controls; guidepup's is wrapped by `guidepupSession`. */
const BACKENDS: Record<string, (log: string[]) => ScreenReaderSession> = {
  guidepup: (log) => guidepupSession(fake(log)),
  own: (log) => ({ ...fake(log), readingMode: () => "browse" }) as unknown as ScreenReaderSession,
};

for (const [backend, make] of Object.entries(BACKENDS)) {
  test(`${backend}: a key call waits for the move under way, is made, then pays; a read does neither`, async () => {
    const log: string[] = [];
    const session = withPageClock(make(log), movesInto(log)) as unknown as Record<string, (arg: string) => Promise<string>>;
    for (const name of MOVING) {
      log.length = 0;
      assert.equal(await session[name]("x"), name);
      assert.deepEqual(log, ["settle", `${name} x`, "pay"]);
    }
    for (const name of READS) {
      log.length = 0;
      await session[name]("x");
      assert.equal(log.length, 1, name);
    }
  });

  test(`${backend}: a key call that fails still pays, and with no hold the session is the backend's own object`, async () => {
    const log: string[] = [];
    const own = make(log);
    assert.equal(withPageClock(own, () => null), own);
    own.press = async () => { throw new Error("no reply"); };
    await assert.rejects(withPageClock(own, movesInto(log)).press("Tab"), /no reply/);
    assert.deepEqual(log, ["settle", "pay"]);
  });
}

test("the optional controls of our own session pass through", () => {
  const session = withPageClock(BACKENDS.own([]), movesInto([])) as unknown as { readingMode: () => string };
  assert.equal(session.readingMode(), "browse");
});

test("a typed text's bound grows with its length only while a page is held", () => {
  assert.equal(typeBoundMs("x".repeat(30), 6_000, () => null), 6_000);
  assert.equal(typeBoundMs("x".repeat(30), 6_000, movesInto([])), 21_000);
});

test("an activation's bound grows by two of the longest input moves only while a page is held", () => {
  assert.equal(actBoundMs(5_000, () => null), 5_000);
  assert.equal(LONGEST_INPUT_MOVE_MS, 5_500);
  assert.equal(actBoundMs(5_000, movesInto([])), 16_000);
});

test("a held page's key call outlasts a caller's shorter bound, and is still bounded; a free one is not given longer (A11-1104)", async () => {
  const press = (takesMs: number) => ({ ...fake([]), press: () => new Promise((resolve) => setTimeout(resolve, takesMs, "pressed")) });
  const bounded = (takesMs: number, held: boolean) => {
    const moves = held ? movesInto([]) : () => null;
    const session = withPageClock(press(takesMs) as unknown as ScreenReaderSession, moves);
    return withTimeout(session.press("Tab"), 6_000, "tab").then(String, (error: Error) => error.message);
  };
  for (const [takesMs, held, expected] of [
    [11_000, true, "pressed"],
    [18_000, true, "tab timed out after 17000ms"],
    [7_000, false, "tab timed out after 6000ms"],
  ] as const) {
    rs.useFakeTimers();
    try {
      const result = bounded(takesMs, held);
      await rs.advanceTimersByTimeAsync(20_000);
      assert.equal(await result, expected);
    } finally { rs.useRealTimers(); }
  }
});

test("a held key call's bound is a navigation's own and two of the longest input moves", () => {
  assert.equal(HELD_KEY_CALL_BOUND_MS, NAV_TIMEOUT_MS + 2 * LONGEST_INPUT_MOVE_MS);
});

/** A pace that holds every key `holdMs`, and says so into `log`. */
const paceInto = (log: string[], holdMs: number) => () =>
  ({ nextKeyHoldMs: () => holdMs, sleep: async (ms: number) => { log.push(`held ${ms}`); } }) as unknown as Pace;

test("a paced key call is held first, then waits for the move, is made and pays; a read is neither held nor bounded (A11-1126)", async () => {
  const log: string[] = [];
  const session = withPageClock(BACKENDS.own(log), movesInto(log), paceInto(log, 40_000));
  const press = session.press("Tab") as HeldCall;
  assert.equal(press.heldBoundMs, 40_000 + HELD_KEY_CALL_BOUND_MS);
  await press;
  assert.deepEqual(log, ["held 40000", "settle", "press Tab", "pay"]);
  log.length = 0;
  await session.lastSpokenPhrase();
  assert.deepEqual(log, ["lastSpokenPhrase"]);
});

test("a pace alone wraps the session: the key waits its hold, and its bound is the hold and ten seconds (A11-1126)", async () => {
  for (const [holdMs, calls] of [[3_000, ["held 3000", "press Tab"]], [0, ["press Tab"]]] as const) {
    const log: string[] = [];
    const press = withPageClock(BACKENDS.own(log), () => null, paceInto(log, holdMs)).press("Tab") as HeldCall;
    assert.equal(press.heldBoundMs, holdMs + 10_000);
    await press;
    assert.deepEqual(log, calls);
  }
});

test("a session wrapped for a pace that has ended holds nothing and gives no longer bound (A11-1126)", async () => {
  const log: string[] = [];
  let running: Pace | null = paceInto(log, 5_000)();
  const session = withPageClock(BACKENDS.own(log), () => null, () => running);
  running = null;
  const press = session.press("Tab") as HeldCall;
  assert.equal(press.heldBoundMs, undefined);
  await press;
  assert.deepEqual(log, ["press Tab"]);
});

test("the pace of the running capture is the one a session is wrapped with, and its hold outlasts the caller's bound (A11-1126)", async () => {
  const session = BACKENDS.own([]);
  const pace = { checkpoints: [{ event: "pageSettled", nth: 1, ageMs: 60_000, spanMs: 0, keys: 0 }, { event: "done", nth: 1, ageMs: 0, spanMs: 0, keys: 0 }] };
  rs.useFakeTimers();
  try {
    const done = atOwnPace(pace, createDiagnostics(), async (diag) => {
      diag.mark("pageSettled", { waitedMs: 0 });
      return await withTimeout(withPageClock(session, () => null).press("Tab"), 6_000, "tab");
    });
    await rs.advanceTimersByTimeAsync(61_000);
    assert.equal(await done, "press");
  } finally { rs.useRealTimers(); }
  assert.equal(withPageClock(session, () => null), session);
});

test("our way out of focus mode, two keys behind the wrapper, is held and counted as two at a pace, and untouched without one (A11-1126)", async () => {
  const log: string[] = [];
  const control = { current: async () => "focus" as const, leaveFocusMode: async () => { log.push("left"); } };
  const own = { ...BACKENDS.own([]), readingMode: control } as ScreenReaderSession;
  let holds = 0;
  const pace = () => ({ nextKeyHoldMs: () => (holds += 1) * 1_000, sleep: async (ms: number) => { log.push(`held ${ms}`); } }) as unknown as Pace;
  const paced = withPageClock(own, () => null, pace).readingMode!;
  assert.equal(await paced.current(), "focus");
  await paced.leaveFocusMode();
  assert.deepEqual(log, ["held 1000", "held 2000", "left"]);
  assert.equal(withPageClock(own, movesInto([]), () => null).readingMode, control);
});
