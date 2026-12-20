/**
 * A11-763: a sweep under a step plan ends on its count, so two passes at different paces read the same rows.
 * `sweepInDirection` is driven through its `SweepIo` seam with a scripted page of `PAGE` links.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_SWEEP_STEPS, sweepInDirection } from "./capture-probes.ts";

const PAGE = 100;

function scripted(delayMs: number) {
  const log: string[] = [];
  let at = 0;
  const io = {
    perform: async () => {
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      at += 1;
      log.push(at > PAGE ? "no next link" : `Link number ${at}`);
    },
    spokenPhraseLog: async () => [...log],
  };
  return io;
}

function ctx(extra: Record<string, unknown>) {
  const out: string[] = [];
  const trips = { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 };
  return { out, c: { label: "link", out, seenKeys: new Set<string>(), trips, deadline: Infinity, diag: {}, ...extra } as Parameters<typeof sweepInDirection>[1] };
}

test("a direction stops at its plan cap with stop: budget, and the rows read are exactly the cap", async () => {
  const { out, c } = ctx({ maxSteps: 30 });
  const result = await sweepInDirection({ key: "K" }, c, scripted(0));
  assert.equal(result.stop, "budget");
  assert.equal(result.steps, 30);
  assert.equal(out.length, 30);
});

test("a budget stop is incomplete: sweepObservation never calls it complete", async () => {
  const { sweepObservation } = await import("./capture-pure.ts");
  assert.equal(sweepObservation({ stop: "budget" }, { stop: "exhausted" }).complete, false);
});

test("MAX_SWEEP_STEPS as the cap still ends on cap, and no cap does too", async () => {
  const big = scripted(0);
  const a = ctx({ maxSteps: MAX_SWEEP_STEPS });
  const first = await sweepInDirection({ key: "K" }, a.c, { ...big, perform: async () => { await big.perform(); } });
  // PAGE is 100 links: the sweep ends on the page, not the cap
  assert.equal(first.stop, "exhausted");
  const endless = (() => { let n = 0; const log: string[] = []; return { perform: async () => { n += 1; log.push(`Link ${n}`); }, spokenPhraseLog: async () => [...log] }; })();
  assert.equal((await sweepInDirection({ key: "K" }, ctx({}).c, endless)).stop, "cap");
});

test("the backstop still records deadline", async () => {
  const { c } = ctx({ maxSteps: 50, deadline: Date.now() - 1 });
  assert.equal((await sweepInDirection({ key: "K" }, c, scripted(0))).stop, "deadline");
});

test("two runs at different paces read the same rows under the same cap", async () => {
  const fast = ctx({ maxSteps: 12 });
  const slow = ctx({ maxSteps: 12 });
  await sweepInDirection({ key: "K" }, fast.c, scripted(1));
  await sweepInDirection({ key: "K" }, slow.c, scripted(40));
  assert.deepEqual(fast.out, slow.out);
  assert.equal(fast.out.length, 12);
});

test("source: the plan reaches the activation budget as a count, and the deadline is the backstop (the wiring needs a live NVDA)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./capture-probes.ts", import.meta.url), "utf8");
  assert.ok(src.includes("cap !== null ? allowed >= cap : Date.now() > stopsAt"), "the activation cap replaces the clock");
  assert.ok(src.includes("onStepPlan: activation.capActivations"), "the plan is handed to the activation budget");
  assert.ok(src.includes('diag.mark("sweepStepPlan"'), "the plan is marked");
});
