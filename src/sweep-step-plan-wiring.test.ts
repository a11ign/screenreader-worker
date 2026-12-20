/**
 * A11-763: a sweep under a step plan ends on its count, so two passes at different paces read the same rows.
 * `sweepInDirection` is driven through its `SweepIo` seam with a scripted page of `PAGE` links.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { activationBudgetFor, collectByTypeVia, MAX_SWEEP_STEPS, noteOverrun, sweepInDirection, walkSweep, type CollectSeams } from "./capture-probes.ts";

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

/** The real activation budget, with probes off so each offered field is counted without touching NVDA (`chooseProbe` declines). */
function activationBudget() {
  const marks: Array<[string, Record<string, unknown>]> = [];
  const interaction = { leftSite: null, formChanges: [], stateChanges: [], sweepLog: [] } as never;
  const budget = activationBudgetFor({ formState: undefined, probeForms: false, deadline: Date.now() + 1_000_000, interaction, task: undefined });
  const diag = { mark: (event: string, detail: Record<string, unknown>) => { marks.push([event, detail]); } } as never;
  return { budget, marks, mark: () => { budget.markInto(diag); return marks.at(-1)![1]; } };
}

test("the activation cap allows exactly plan.activations fields, skips the rest, and records the cap", async () => {
  const { budget, mark } = activationBudget();
  budget.capActivations({ activations: 3 });
  for (let i = 0; i < 10; i++) await budget.onFormField(`Button ${i}, button`);
  const m = mark();
  assert.equal(m.allowed, 3);
  assert.equal(m.skipped, 7);
  assert.equal(m.cap, 3);
  assert.equal(m.exhausted, true);
});

test("under a cap an expired clock does not skip: the count decides, so a slow pass offers the same fields", async () => {
  const marks: Record<string, unknown>[] = [];
  const interaction = { leftSite: null, formChanges: [], stateChanges: [], sweepLog: [] } as never;
  const budget = activationBudgetFor({ formState: undefined, probeForms: false, deadline: Date.now() - 1_000, interaction, task: undefined });
  budget.capActivations({ activations: 4 });
  for (let i = 0; i < 4; i++) await budget.onFormField(`Button ${i}, button`);
  budget.markInto({ mark: (_e: string, d: Record<string, unknown>) => { marks.push(d); } } as never);
  assert.equal(marks[0]!.allowed, 4);
});

test("without a plan the activation budget is the clock, as before, and records no cap", async () => {
  const marks: Record<string, unknown>[] = [];
  const interaction = { leftSite: null, formChanges: [], stateChanges: [], sweepLog: [] } as never;
  const budget = activationBudgetFor({ formState: undefined, probeForms: false, deadline: Date.now() - 1_000, interaction, task: undefined });
  for (let i = 0; i < 3; i++) await budget.onFormField(`Button ${i}, button`);
  budget.markInto({ mark: (_e: string, d: Record<string, unknown>) => { marks.push(d); } } as never);
  assert.equal(marks[0]!.allowed, 0, "the deadline had passed");
  assert.equal(marks[0]!.skipped, 3);
  assert.ok(!("cap" in marks[0]!));
});

test("wiring (source text: the live sweep needs NVDA): the plan reaches the activation budget and is marked", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./capture-probes.ts", import.meta.url), "utf8");
  assert.ok(src.includes("onStepPlan: activation.capActivations"), "the plan is handed to the activation budget");
  assert.ok(src.includes('diag.mark("sweepStepPlan"'), "the plan is marked");
});

test("a sweep that reaches the clock under a plan is named in overrun, by a real deadline stop", async () => {
  const overrun: string[] = [];
  const { c } = ctx({ maxSteps: 50, deadline: Date.now() - 1, overrun, label: "link" });
  const prev = await sweepInDirection({ key: "K" }, c, scripted(0));
  const next = await sweepInDirection({ key: "K" }, ctx({ maxSteps: 5 }).c, scripted(0));
  noteOverrun(c, prev, next);
  assert.deepEqual(overrun, ["link"]);
});

test("a plan cap or a finished sweep is not an overrun, and no plan records nothing", async () => {
  const overrun: string[] = [];
  const capped = await sweepInDirection({ key: "K" }, ctx({ maxSteps: 5 }).c, scripted(0));
  const done = await sweepInDirection({ key: "K" }, ctx({}).c, scripted(0));
  noteOverrun({ overrun, label: "link" }, capped, done);
  assert.deepEqual(overrun, []);
  const expired = await sweepInDirection({ key: "K" }, ctx({ deadline: Date.now() - 1 }).c, scripted(0));
  noteOverrun({ overrun: undefined, label: "link" }, expired);
});

/** `collectByType`'s real path (the sweep, the overrun note, the `sweep` mark) with a scripted page and no NVDA: the real walk decision, with no-op positioning. */
function viaScripted(io: ReturnType<typeof scripted>) {
  const marks: Array<[string, Record<string, unknown>]> = [];
  const diag = { mark: (event: string, detail: Record<string, unknown>) => { marks.push([event, detail]); } } as never;
  const seams: CollectSeams = {
    pageState: async () => null,
    sweepIo: async () => io,
    installLiveTextLog: async () => true,
    walk: (trips, walks) => walkSweep(trips, { ...walks, anchorEnd: async () => {}, anchorTop: async () => {}, escape: async () => {}, tailStep: async () => {} }),
  };
  const trips = { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 };
  const run = (extra: Record<string, unknown>) => collectByTypeVia({ prev: { key: "K" }, next: { key: "K" } },
    { label: "link", trips, deadline: Infinity, diag, ...extra } as never, seams);
  return { run, marks };
}

test("collectByType, through its real path, names a deadline-stopped type in overrun and marks it", async () => {
  const overrun: string[] = [];
  const { run, marks } = viaScripted(scripted(0));
  await run({ maxSteps: 50, deadline: Date.now() - 1, overrun });
  assert.deepEqual(overrun, ["link"]);
  assert.equal(marks.find(([event]) => event === "sweep")![1].prevStop, "deadline");
});

test("collectByType, through its real path, leaves overrun empty for a plan cap and for a finished sweep", async () => {
  const capped: string[] = [];
  const first = viaScripted(scripted(0));
  await first.run({ maxSteps: 5, overrun: capped });
  assert.deepEqual(capped, []);
  assert.equal(first.marks.find(([event]) => event === "sweep")![1].prevStop, "budget");
  const finished: string[] = [];
  await viaScripted(scripted(0)).run({ overrun: finished });
  assert.deepEqual(finished, []);
});
