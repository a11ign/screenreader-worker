import { test } from "node:test";
import assert from "node:assert/strict";

import { holdFrozenTime, type FrozenHoldSeams } from "./capture-core.ts";

type Recorder = { events: string[]; marks: Array<[string, unknown]>; sends: string[] };

function harness(): { seams: FrozenHoldSeams; rec: Recorder; inputs: Record<string, unknown> } {
  const rec: Recorder = { events: [], marks: [], sends: [] };
  const inputs: Record<string, unknown> = { press: async () => "spoken" };
  const seams: FrozenHoldSeams = {
    ready: async () => { rec.events.push("ready"); },
    inputs,
    openSession: () => ({
      evaluate: async () => undefined,
      send: async (method: string) => { rec.sends.push(method); return {}; },
      onEvent: () => undefined,
      close: () => { rec.events.push("session closed"); },
    }),
    startPump: ({ send }) => {
      rec.events.push("pump started");
      void send("Page.captureScreenshot", {});
      return { stop: async () => { rec.events.push("pump stopped"); return { frames: 3, frameErrors: 1, pumpMs: 300 }; } };
    },
  };
  return { seams, rec, inputs };
}

const guard = { grant: async () => true, timeStats: () => ({ grants: 0, grantedMs: 0, awaitedEvaluates: 0, grantTimeouts: 0 }) };

test("holding frozen time starts the frame pump on its own page session (A11-707)", async () => {
  const { seams, rec } = harness();
  const release = await holdFrozenTime(guard, { mark: (name, detail) => rec.marks.push([name, detail]) }, seams);
  assert.deepEqual(rec.events, ["ready", "pump started"]);
  assert.deepEqual(rec.sends, ["Page.captureScreenshot"]);
  await release();
});

test("the release stops the pump, marks frozenPageFrames, then closes the session, and puts the inputs back", async () => {
  const { seams, rec, inputs } = harness();
  const original = inputs.press;
  const release = await holdFrozenTime(guard, { mark: (name, detail) => rec.marks.push([name, detail]) }, seams);
  assert.notEqual(inputs.press, original);
  await release();
  assert.equal(inputs.press, original);
  assert.deepEqual(rec.events.slice(-2), ["pump stopped", "session closed"]);
  assert.deepEqual(rec.marks, [["frozenPageFrames", { frames: 3, frameErrors: 1, pumpMs: 300 }]]);
});

test("the session is closed even when the pump cannot be stopped", async () => {
  const { seams, rec } = harness();
  seams.startPump = () => ({ stop: async () => { throw new Error("gone"); } });
  const release = await holdFrozenTime(guard, { mark: () => undefined }, seams);
  await assert.rejects(release(), /gone/);
  assert.deepEqual(rec.events.slice(-1), ["session closed"]);
});

test("without a frozen-page guard nothing is held, opened or started", async () => {
  const { seams, rec } = harness();
  const release = await holdFrozenTime(null, { mark: (name, detail) => rec.marks.push([name, detail]) }, seams);
  await release();
  assert.deepEqual(rec.events, []);
  assert.deepEqual(rec.marks, []);
});
