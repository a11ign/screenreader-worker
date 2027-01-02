// A11-1046: when a start made ahead of a capture may be used. One condition broken per case.
import { expect, test } from "@rstest/core";
import { createPreparedStart, PREPARED_MAX_AGE_MS, type StartRequest } from "./prepared-start.ts";

const REQUEST: StartRequest = { backend: "guidepup", browser: "edge", launchArgs: ["--a"] };

function harness({ fails = false } = {}) {
  const world = { now: 0, alive: true, fails, made: 0, ended: [] as string[] };
  const prepared = createPreparedStart<number>({
    make: async () => { if (world.fails) throw new Error("no page"); world.made += 1; return world.made; },
    end: async (value, why) => { world.ended.push(`${value}: ${why}`); },
    alive: async () => world.alive,
    now: () => world.now,
  });
  return { world, prepared };
}

test("an unused, fresh start made for the same request is taken once", async () => {
  const { world, prepared } = harness();
  await prepared.prepare(REQUEST);
  world.now = PREPARED_MAX_AGE_MS;
  expect(await prepared.take({ ...REQUEST })).toEqual({ prepared: true, value: 1, ageMs: PREPARED_MAX_AGE_MS });
  expect(await prepared.take(REQUEST)).toEqual({ prepared: false, why: "none was made" });
  expect(world.ended).toEqual([]);
});

test.each([
  ["another backend", { backend: "own" }, {}, "it was made for another backend, browser launch line or tree recording"],
  ["a tree recording NVDA", { treeRecording: true }, {}, "it was made for another backend, browser launch line or tree recording"],
  ["another browser", { browser: "chrome" }, {}, "it was made for another backend, browser launch line or tree recording"],
  ["another launch line", { launchArgs: ["--b"] }, {}, "it was made for another backend, browser launch line or tree recording"],
  ["over two minutes old", {}, { now: PREPARED_MAX_AGE_MS + 1_000 }, "it was 121 s old"],
  ["a process gone", {}, { alive: false }, "a process of it had gone"],
])("%s: it is ended and the capture is told why", async (_name, request, later, why) => {
  const { world, prepared } = harness();
  await prepared.prepare(REQUEST);
  Object.assign(world, later);
  expect(await prepared.take({ ...REQUEST, ...request })).toEqual({ prepared: false, why });
  expect(world.ended).toEqual([`1: ${why}`]);
});

test("a stale start whose process has gone is said to have gone: the enquiry is what records a crash (A11-1061)", async () => {
  const { world, prepared } = harness();
  await prepared.prepare(REQUEST);
  Object.assign(world, { now: PREPARED_MAX_AGE_MS + 1_000, alive: false });
  expect(await prepared.take(REQUEST)).toEqual({ prepared: false, why: "a process of it had gone" });
});

test("a failed preparation is reported by the next capture and not tried again before it", async () => {
  const { world, prepared } = harness({ fails: true });
  await prepared.prepare(REQUEST);
  expect(world.made).toBe(0);
  expect(await prepared.take(REQUEST)).toEqual({ prepared: false, why: "the preparation failed: no page" });
  expect(await prepared.take(REQUEST)).toEqual({ prepared: false, why: "none was made" });
});

test("one ended before its request says why to the next, once", async () => {
  const { prepared } = harness();
  await prepared.prepare(REQUEST);
  await prepared.end("a timed start");
  expect(await prepared.take(REQUEST)).toEqual({ prepared: false, why: "a timed start" });
  expect(await prepared.take(REQUEST)).toEqual({ prepared: false, why: "none was made" });
});

test("a request during the preparation waits for it, and so does an end", async () => {
  const { world, prepared } = harness();
  void prepared.prepare(REQUEST);
  expect(await prepared.take(REQUEST)).toMatchObject({ prepared: true });
  void prepared.prepare(REQUEST);
  await prepared.end("shutdown");
  expect(world.ended).toEqual(["2: shutdown"]);
});

test("an NVDA made with the tree record serves no capture without it, and does serve one with it (A11-1258)", async () => {
  const recording = { ...REQUEST, treeRecording: true };
  const { prepared } = harness();
  await prepared.prepare(recording);
  expect(await prepared.take({ ...REQUEST, treeRecording: false })).toMatchObject({ prepared: false });
  await prepared.prepare(recording);
  expect(await prepared.take(recording)).toMatchObject({ prepared: true });
  await prepared.prepare(REQUEST);
  expect(await prepared.take({ ...REQUEST, treeRecording: false })).toMatchObject({ prepared: true });
});
