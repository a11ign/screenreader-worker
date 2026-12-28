// A11-1086: the stand-in clock reaches both import paths of the worker's sleeps, ends a loop that spins on the clock,
// keeps real speed when asked, and leaves the real timers behind it.
import { afterEach, describe, expect, rs, test } from "@rstest/core";
import { setTimeout as sleep } from "node:timers/promises";
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };

rs.mock("node:timers/promises", () => ({ ...standInTimers }));

const realSetTimeout = globalThis.setTimeout;
const realSetImmediate = globalThis.setImmediate;
const realDateNow = Date.now;
const realPerformanceNow = performance.now;
/** Real time, whatever stands in: `process.hrtime` is never faked. */
const realMs = () => Number(process.hrtime.bigint() / 1_000_000n);

afterEach(() => standInTimers.useRealClock());

describe("run on", () => {
  test.each([
    ["node:timers/promises", () => sleep(30_000, "slept")],
    ["the global setTimeout", () => new Promise<string>((resolve) => setTimeout(() => resolve("slept"), 30_000))],
  ])("a 30 s sleep through %s takes no real time and 30 s on the clock", async (_path, wait) => {
    standInTimers.useStandInClock();
    const [real, clock, monotonic] = [realMs(), Date.now(), performance.now()];
    expect(await wait()).toBe("slept");
    expect(Date.now() - clock).toBe(30_000);
    expect(performance.now() - monotonic).toBeGreaterThanOrEqual(30_000);
    expect(realMs() - real).toBeLessThan(5_000);
  });

  test("an aborted sleep rejects as node's does, before and during the wait", async () => {
    standInTimers.useStandInClock();
    const controller = new AbortController();
    const pending = sleep(30_000, undefined, { signal: controller.signal });
    const why = new Error("stop");
    controller.abort(why);
    await expect(pending).rejects.toMatchObject({ name: "AbortError", code: "ABORT_ERR", cause: why });
    await expect(sleep(1, undefined, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  });

  test.each([["Date", () => Date.now()], ["performance", () => performance.now()]])(
    "a loop that spins on %s.now ends", async (_name, now) => {
      standInTimers.useStandInClock();
      const deadline = now() + 50;
      let reads = 0;
      while (now() < deadline && reads < 100_000) reads += 1;
      expect(reads).toBeLessThan(2_000);
    });
});

describe("at real pace", () => {
  test("a long sleep is not over until the test advances past it", async () => {
    standInTimers.useStandInClock("real-pace");
    let settled = false;
    const real = realMs();
    const pending = sleep(30_000).then(() => { settled = true; });
    await new Promise((resolve) => realSetTimeout(resolve, 100));
    expect(settled).toBe(false);
    await rs.advanceTimersByTimeAsync(30_000);
    await pending;
    expect(realMs() - real).toBeLessThan(5_000);
  });

  test("the clock moves by itself at real speed", async () => {
    standInTimers.useStandInClock("real-pace");
    const [clock, real] = [Date.now(), realMs()];
    await standInTimers.realPause(300);
    expect(Date.now() - clock).toBeGreaterThanOrEqual(100);
    expect(Date.now() - clock).toBeLessThanOrEqual(realMs() - real + 100);
  });

  test("advancing until the work settles covers a long bound and gives the work's own answer", async () => {
    standInTimers.useStandInClock("real-pace");
    const [clock, real] = [Date.now(), realMs()];
    await expect(standInTimers.advanceUntil(sleep(10_000, "slept"))).resolves.toBe("slept");
    await expect(standInTimers.advanceUntil(sleep(1_000).then(() => { throw new Error("no"); }))).rejects.toThrow("no");
    expect(Date.now() - clock).toBeGreaterThanOrEqual(11_000);
    expect(realMs() - real).toBeLessThan(5_000);
  });
});

test("run on, every timer is the fake one, and `setImmediate` too", () => {
  const names = ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate"] as const;
  const real = names.map((name) => globalThis[name]);
  standInTimers.useStandInClock();
  expect(names.filter((name, at) => globalThis[name] === real[at])).toEqual([]);
});

test.each([["Date", () => Date.now()], ["performance", () => performance.now()]])(
  "%s.now moves 1 ms at the twentieth further read of one instant, not before", (_name, now) => {
    standInTimers.useStandInClock();
    const first = now();
    const further = Array.from({ length: 20 }, now);
    expect(further.slice(0, 19).filter((at) => at !== first)).toEqual([]);
    expect(further[19]! - first).toBe(1);
  });

test("a sleep that is over lets go of its signal, and `ref: false` lets go of the process", async () => {
  standInTimers.useStandInClock();
  const { signal } = new AbortController();
  const removed = rs.spyOn(signal, "removeEventListener");
  await sleep(5, undefined, { signal });
  expect(removed).toHaveBeenCalledWith("abort", expect.any(Function));
  standInTimers.useRealClock();
  const timers = rs.spyOn(globalThis, "setTimeout");
  const held = [sleep(1), sleep(1, undefined, { ref: false })];
  expect(timers.mock.results.map((result) => (result.value as NodeJS.Timeout).hasRef())).toEqual([true, false]);
  timers.mockRestore();
  await held[0];
});

test("advancing moves the clock by the step it is given", async () => {
  standInTimers.useStandInClock("real-pace");
  const clock = Date.now();
  await standInTimers.advanceUntil(sleep(10), 5);
  expect(Date.now() - clock).toBeLessThan(400);
});

describe("put on the clock for each test", () => {
  standInTimers.useStandInClockForEachTest("real-pace");

  test("at the pace asked for: `setImmediate` stays real", () => {
    expect(globalThis.setTimeout).not.toBe(realSetTimeout);
    expect(globalThis.setImmediate).toBe(realSetImmediate);
  });
});

test("the real timers and clocks are back afterwards", async () => {
  standInTimers.useStandInClock();
  expect(globalThis.setTimeout).not.toBe(realSetTimeout);
  standInTimers.useRealClock();
  expect(globalThis.setTimeout).toBe(realSetTimeout);
  expect(Date.now).toBe(realDateNow);
  expect(performance.now).toBe(realPerformanceNow);
  const real = realMs();
  await sleep(30);
  expect(realMs() - real).toBeGreaterThanOrEqual(20);
});
