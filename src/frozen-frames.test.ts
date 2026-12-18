import { test } from "node:test";
import assert from "node:assert/strict";

import { FRAME_PUMP_MS, startFramePump } from "./frozen-frames.ts";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test("an input that is answered only once the browser has had a frame resolves while the pump runs (A11-707)", async () => {
  let frames = 0;
  const send = async () => { frames += 1; return {}; };
  // The screen reader's answer to an input comes once the browser has heard of the page's change, which a frame carries.
  const framesWhenAsked = frames;
  const answered = (async () => { while (frames === framesWhenAsked) await wait(2); return "spoken"; })();
  const pump = startFramePump({ send, periodMs: 5 });
  const outcome = await Promise.race([answered, wait(1000).then(() => "timed out")]);
  const stats = await pump.stop();
  assert.equal(outcome, "spoken");
  assert.ok(stats.frames >= 1);
});

test("without the pump no frame is asked for, so the same input never resolves", async () => {
  let frames = 0;
  const answered = (async () => { while (frames === 0) await wait(2); return "spoken"; })();
  assert.equal(await Promise.race([answered, wait(100).then(() => "timed out")]), "timed out");
  frames = 1; // let the poll end
  await answered;
});

test("the pump never has two frames in flight, and asks for the smallest screenshot", async () => {
  let open = 0, widest = 0;
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const send = async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    open += 1; widest = Math.max(widest, open);
    await wait(15);
    open -= 1;
    return {};
  };
  const pump = startFramePump({ send, periodMs: 1 });
  await wait(120);
  const stats = await pump.stop();
  assert.equal(widest, 1);
  assert.ok(stats.frames >= 3);
  assert.equal(calls[0]?.method, "Page.captureScreenshot");
  assert.deepEqual(calls[0]?.params.clip, { x: 0, y: 0, width: 1, height: 1, scale: 1 });
});

test("stop ends the pump: no frame is asked for after it", async () => {
  let frames = 0;
  const pump = startFramePump({ send: async () => { frames += 1; return {}; }, periodMs: 2 });
  await wait(30);
  const stats = await pump.stop();
  const atStop = frames;
  await wait(40);
  assert.equal(frames, atStop);
  assert.equal(stats.frames, atStop);
});

test("a failing frame is counted and never thrown, and the pump goes on", async () => {
  let calls = 0;
  const send = async () => { calls += 1; throw new Error("no page"); };
  const pump = startFramePump({ send, periodMs: 2 });
  await wait(40);
  const stats = await pump.stop();
  assert.equal(stats.frames, 0);
  assert.ok(stats.frameErrors >= 2);
  assert.equal(stats.frameErrors, calls);
});

test("the period is a hundred milliseconds of wall time", () => {
  assert.equal(FRAME_PUMP_MS, 100);
});

test("stop does not wait for ever on a frame that never answers", async () => {
  const pump = startFramePump({ send: () => new Promise<never>(() => undefined), periodMs: 2, stopWaitMs: 30 });
  await wait(20);
  const started = Date.now();
  const stats = await pump.stop();
  assert.ok(Date.now() - started < 500);
  assert.equal(stats.frames, 0);
});
