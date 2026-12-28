/**
 * One hard-timeout budget across a capture and its local retry (A11-849). Two full budgets outlast the fleet's 620 s wait, so the answer,
 * with its fault and marks, reached nobody. The REAL `runCapture`; `captureWithNvda` is the only stub and makes marks the way the real one does.
 */
// A11-1086: the code's own waits run on the stand-in clock, not on real seconds.
import * as standInTimers from "./stand-in-clock.ts" with { rstest: "importActual" };
rs.mock("node:timers/promises", () => ({ ...standInTimers }));
beforeEach(() => standInTimers.useStandInClock());
afterEach(() => standInTimers.useRealClock());
import { test } from "node:test";
import assert from "node:assert/strict";
import { rs, afterEach, beforeEach } from "@rstest/core";
import * as browserGuard from "./browser-guard.ts" with { rstest: "importActual" };
import * as captureCore from "./capture-core.ts" with { rstest: "importActual" };
import * as desktopPrepare from "./desktop-prepare.ts" with { rstest: "importActual" };
import { FAULT } from "./capture-faults.ts";
import { retryBudget } from "./hard-timeout.ts";
import { budgetAfterLoginWait } from "./capture-pure.ts";

const BUDGET_MS = 2_000;
rs.hoisted(() => { process.env.A11Y_CAPTURE_HARD_TIMEOUT_MS = "2000"; });

type Attempt = { afterMs: number; then: "fault" | "succeed" | "hang" };
const script = rs.hoisted(() => ({ plan: [] as Attempt[], attempts: 0 }));

rs.mock("./capture-core.ts", () => ({
  ...captureCore,
  captureWithNvda: async (_url: string, opts: { diagnosticsSink: { event: string; title?: string }[] }) => {
    const attempt = script.plan[script.attempts];
    script.attempts += 1;
    opts.diagnosticsSink.push({ event: "documentReady", title: `attempt ${script.attempts}` });
    if (!attempt || attempt.then === "hang") return new Promise(() => {}); // waiting on NVDA, forever
    await new Promise((r) => setTimeout(r, attempt.afterMs));
    if (attempt.then === "succeed") return { transcript: ["a"], diagnostics: opts.diagnosticsSink };
    const { captureFault, FAULT: codes } = await import("./capture-faults.ts");
    throw captureFault(codes.SCREEN_READER_MUTE, "NVDA said nothing");
  },
}));
rs.mock("./desktop-prepare.ts", () => ({ ...desktopPrepare, prepareDesktop: async () => undefined }));
// The real guard ends a browser after each capture, which spawns `cmd` and takes the test down where there is none.
rs.mock("./browser-guard.ts", () => ({
  ...browserGuard,
  createBrowserGuard: () => ({
    beginCapture: () => ({ failure: new Promise(() => {}), end: () => undefined }),
    watchTick: async () => undefined,
    afterCapture: async () => undefined,
  }),
}));

import { runCapture } from "./server.ts";

async function answer(plan: Attempt[], opts: object = {}) {
  script.plan = plan;
  script.attempts = 0;
  const out: { code?: number; body?: Record<string, unknown>; tookMs: number } = { tookMs: 0 };
  const startedAt = performance.now();
  const res = {
    writeHead: (code: number) => { out.code = code; },
    end: (text: string) => { out.body = JSON.parse(text); out.tookMs = performance.now() - startedAt; },
    once: () => undefined,
  };
  void runCapture(res, { url: "http://127.0.0.1/", opts, captureId: undefined }).catch(() => undefined);
  for (let waited = 0; out.code === undefined && waited < 4 * BUDGET_MS; waited += 10) await new Promise((r) => setTimeout(r, 10));
  return out;
}
const titles = (marks: unknown) =>
  (marks as { event: string; title?: string }[]).filter((m) => m.event === "documentReady").map((m) => m.title);
const LATE: Attempt[] = [{ afterMs: 0.6 * BUDGET_MS, then: "fault" }, { afterMs: 0, then: "succeed" }];

test("a fault after more than half the budget answers at once, with its own marks and retrySkipped", async () => {
  const out = await answer(LATE);
  assert.equal(script.attempts, 1);
  assert.equal(out.code, 500);
  assert.equal(out.body?.fault, FAULT.SCREEN_READER_MUTE);
  assert.deepEqual(titles(out.body?.diagnostics), ["attempt 1"]);
  assert.equal(out.body?.reachedPhase, "documentReady");
  assert.equal(out.body?.earlierAttempts, undefined);
  const { elapsedMs, remainingMs } = out.body?.retrySkipped as { elapsedMs: number; remainingMs: number };
  assert.ok(elapsedMs > BUDGET_MS / 2, `elapsedMs ${elapsedMs}`);
  assert.equal(elapsedMs + remainingMs, BUDGET_MS);
});

test("a skipped retry is not a recovery: after three of them an early fault is still retried", async () => {
  for (let skipped = 0; skipped < 3; skipped += 1) await answer(LATE);
  const out = await answer([{ afterMs: 0, then: "fault" }, { afterMs: 0, then: "succeed" }]);
  assert.equal(script.attempts, 2);
  assert.equal(out.code, 200);
});

test("an early fault and a retry that succeeds answers 200 with earlierAttempts and no retrySkipped", async () => {
  const out = await answer([{ afterMs: 0, then: "fault" }, { afterMs: 0, then: "succeed" }]);
  assert.equal(out.code, 200);
  assert.equal((out.body?.earlierAttempts as unknown[]).length, 1);
  assert.equal("retrySkipped" in (out.body ?? {}), false);
});

// The wait a retried code login may add (60 s) is far over this file's budget, so such a capture is never retried here.
test("an early fault is not retried when the retry's login may wait for a code window that no longer fits (A11-61)", async () => {
  const early: Attempt[] = [{ afterMs: 0, then: "fault" }, { afterMs: 0, then: "succeed" }];
  const codeLogin = await answer(early, { auth: { login: [], loginBlock: {}, flow: [], upTo: 0 } });
  assert.equal(script.attempts, 1);
  assert.equal(codeLogin.body?.fault, FAULT.SCREEN_READER_MUTE);
  assert.ok(codeLogin.body?.retrySkipped, "the answer says why there was no retry");
  await answer(early, { auth: { login: [], flow: [], upTo: 0 } });
  assert.equal(script.attempts, 2, "CONTROL: a steps login types no code and is retried");
  await answer([{ afterMs: 0, then: "succeed" }]); // a clean capture, so the recovery does not count against the next test
});

// Last: its orphan never ends.
test("an early fault and a retry that hangs answers hard-timeout within ONE budget of the first attempt's start", async () => {
  const out = await answer([{ afterMs: 0.3 * BUDGET_MS, then: "fault" }, { afterMs: 0, then: "hang" }]);
  assert.equal(out.code, 500);
  assert.equal(out.body?.fault, FAULT.HARD_TIMEOUT);
  // Two budgets would answer at 1.3 budgets: the first attempt's 0.3 and then a full one for the retry.
  assert.ok(out.tookMs < 1.25 * BUDGET_MS, `answered after ${out.tookMs} ms of a ${BUDGET_MS} ms budget`);
  assert.match(String(out.body?.error), new RegExp(`hard timeout of ${BUDGET_MS} ms`));
  assert.deepEqual(titles(out.body?.diagnostics), ["attempt 2"]);
  const earlier = out.body?.earlierAttempts as { fault: string; diagnostics: unknown }[];
  assert.equal(earlier[0]?.fault, FAULT.SCREEN_READER_MUTE);
  assert.deepEqual(titles(earlier[0]?.diagnostics), ["attempt 1"]);
  assert.equal("retrySkipped" in (out.body ?? {}), false);
});

test("the retry gets the time left, and only when that is at least the time already used", () => {
  const at = (nowMs: number) => retryBudget({ budgetMs: 1_000, startedAtMs: 100, nowMs });
  assert.deepEqual(at(600), { fits: true, elapsedMs: 500, remainingMs: 500 });
  assert.deepEqual(at(601), { fits: false, elapsedMs: 501, remainingMs: 499 });
  assert.deepEqual(at(1_100), { fits: false, elapsedMs: 1_000, remainingMs: 0 });
  assert.deepEqual(at(1_500), { fits: false, elapsedMs: 1_400, remainingMs: 0 });
});

test("a retry that may take longer than the first attempt needs that much more left (A11-61)", () => {
  const spent = { budgetMs: 520, startedAtMs: 0, nowMs: 240 };
  assert.equal(retryBudget(spent).fits, true);
  assert.equal(retryBudget({ ...spent, extraMs: 40 }).fits, true);
  assert.equal(retryBudget({ ...spent, extraMs: 41 }).fits, false);
});

test("a login's wait for a code window comes out of the capture's budget, never more than half of it (A11-61)", () => {
  assert.equal(budgetAfterLoginWait(420_000, 60_000), 360_000);
  assert.equal(budgetAfterLoginWait(420_000, 0), 420_000);
  assert.equal(budgetAfterLoginWait(10_000, 60_000), 5_000);
  const opts = { maxMs: 100_000 };
  assert.equal(captureCore.withLoginWait(opts, { codeWaitMs: 30_000 }).maxMs, 70_000);
  assert.equal(captureCore.withLoginWait(opts, null), opts);
});
