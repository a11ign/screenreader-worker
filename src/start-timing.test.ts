// What each part of a capture's start costs, and the signals that replaced the worker's own waits (A11-1046, step 1).
import { describe, expect, test } from "@rstest/core";
import { answerClock, listsNvda, markNvdaStartStages, nvdaStartStages, NVDA_GONE_POLL_MS, timed, untilNvdaGone } from "./start-timing.ts";

const marks = () => {
  const seen: Record<string, unknown>[] = [];
  return { seen, mark: (event: string, info: Record<string, unknown> = {}) => { seen.push({ event, ...info }); return seen.length; } };
};

describe("timed", () => {
  test("marks both ends of work that succeeds, and returns its result", async () => {
    const { seen, mark } = marks();
    await expect(timed(mark, ["asked", "done"], async () => 7)).resolves.toBe(7);
    expect(seen).toEqual([{ event: "asked" }, { event: "done", ok: true }]);
  });

  test("marks both ends of work that fails, and still fails", async () => {
    const { seen, mark } = marks();
    await expect(timed(mark, ["asked", "done"], async () => { throw new Error("stuck"); })).rejects.toThrow("stuck");
    expect(seen).toEqual([{ event: "asked" }, { event: "done", ok: false, error: "stuck" }]);
  });
});

test("the time since the last answer is null before there is one, then counts from the newest", () => {
  let now = 100;
  const clock = answerClock(() => now);
  expect(clock.msSinceAnswer()).toBeNull();
  clock.answered();
  now = 350;
  expect(clock.msSinceAnswer()).toBe(250);
  clock.answered();
  now = 360;
  expect(clock.msSinceAnswer()).toBe(10);
});

/** A process list that reports NVDA `alive` times, then gone; a `sleep` that moves the clock. */
function nvdaProcess(alive: number, read: () => void = () => {}) {
  let now = 0;
  let asks = 0;
  const slept: number[] = [];
  return {
    slept,
    seams: {
      running: async () => { read(); asks += 1; return asks <= alive; },
      sleep: async (ms: number) => { slept.push(ms); now += ms; },
      now: () => now,
    },
  };
}

describe("untilNvdaGone", () => {
  test("does not wait at all for a process that has already gone", async () => {
    const { seams, slept } = nvdaProcess(0);
    await expect(untilNvdaGone(seams, 8_000)).resolves.toEqual({ gone: true, waitedMs: 0 });
    expect(slept).toEqual([]);
  });

  test("returns as soon as the process has gone", async () => {
    const { seams } = nvdaProcess(3);
    await expect(untilNvdaGone(seams, 8_000)).resolves.toEqual({ gone: true, waitedMs: 3 * NVDA_GONE_POLL_MS });
  });

  test("gives up at the limit, and says the process had not gone", async () => {
    const { seams, slept } = nvdaProcess(Number.POSITIVE_INFINITY);
    await expect(untilNvdaGone(seams, 250)).resolves.toEqual({ gone: false, waitedMs: 250 });
    expect(slept).toEqual([100, 100, 50]);
  });

  test("an unreadable process list is never 'gone': the limit is the wait, and it says why", async () => {
    const { seams } = nvdaProcess(0, () => { throw new Error("tasklist missing"); });
    await expect(untilNvdaGone(seams, 300)).resolves.toEqual({ gone: false, waitedMs: 300, listError: "tasklist missing" });
  });
});

test("only a row naming nvda.exe says NVDA runs", () => {
  expect(listsNvda(`"nvda.exe","4242","Console","1","90,000 K"`)).toBe(true);
  expect(listsNvda("INFO: No tasks are running which match the specified criteria.")).toBe(false);
});

const entry = (time: string, message: string, level = "DEBUG") => `${level} - core.main (${time}) - MainThread (1200):\n${message}\n`;

describe("NVDA's start-up stages", () => {
  test("times each stage line from the first, and leaves every other line out", () => {
    const log = entry("10:00:00.500", "Starting NVDA version 2026.3.2 AMD64", "INFO")
      + entry("10:00:00.900", "Config dir: C:\\x")
      + entry("10:00:01.250", "Initializing speech")
      + entry("10:00:03.000", "NVDA initialized", "INFO");
    expect(nvdaStartStages(log.replace(/\n/g, "\r\n"))).toEqual([
      { stage: "Starting NVDA version 2026.3.2 AMD64", atMs: 0 },
      { stage: "Initializing speech", atMs: 750 },
      { stage: "NVDA initialized", atMs: 2500 },
    ]);
  });

  test("a start that crosses midnight is still counted forwards", () => {
    const log = entry("23:59:59.900", "Initializing tones") + entry("00:00:00.100", "Initializing speech");
    expect(nvdaStartStages(log).map((s) => s.atMs)).toEqual([0, 200]);
  });

  test("a log that cannot be read is said, and does not throw", async () => {
    const { seen, mark } = marks();
    await markNvdaStartStages(mark, async () => { throw new Error("ENOENT"); });
    expect(seen).toEqual([{ event: "nvdaStartStages", stages: null, error: "ENOENT" }]);
  });
});
