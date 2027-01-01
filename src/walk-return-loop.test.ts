/**
 * A11-1183: the loop's time, its one crash and the shapes a request may ask. What a round does in a capture is `press-last.test.ts`'s; the answer of
 * a whole capture is `walk-return-loop-capture.test.ts`'s.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { createDiagnostics } from "./capture-pure.ts";
import { FAULT } from "./capture-faults.ts";
import type { AfterStep } from "./keyboard-return-steps.ts";
import { LONGEST_LOOP_SECONDS, runWalkReturnLoop, walkReturnLoopOptionFor } from "./walk-return-loop.ts";
import { WORKER_FILES } from "./worker-files.ts";

const rounds = (diag: ReturnType<typeof createDiagnostics>) => diag.entries.filter((entry) => entry.event === "walkReturnRound") as unknown as { round: number; stop: string; by: string; ms: number }[];

/** A clock that each round moves on by `each` ms. */
function clocked(each: number) {
  let at = 0;
  const hooks: (AfterStep | undefined)[] = [];
  const round = async (_deadline: number, hook: AfterStep | undefined) => { hooks.push(hook); at += each; return { stop: "left-page", by: "reload" }; };
  return { now: () => at, round, hooks };
}

test("rounds are repeated until the seconds have passed, each marked with how it ended and its time", async () => {
  const diag = createDiagnostics();
  const { now, round } = clocked(400);
  await runWalkReturnLoop({ loop: { seconds: 1 }, diag, now, round });
  assert.deepEqual(rounds(diag).map(({ round: n, stop, by, ms }) => [n, stop, by, ms]), [1, 2, 3].map((n) => [n, "left-page", "reload", 400]));
});

test("no round starts that would run into the capture's abandonment, and one round runs at least", async () => {
  for (const [abandonsAtMs, expected] of [[11_200, 3], [11_100, 2], [0, 1]] as const) {
    const diag = createDiagnostics();
    const { now, round } = clocked(400);
    await runWalkReturnLoop({ loop: { seconds: 540 }, diag, now, round, abandonsAtMs });
    assert.equal(rounds(diag).length, expected);
  }
});

test("the crash is asked at the first round's navigate step, once over two attempts that share the marks", async () => {
  const diag = createDiagnostics();
  let crashes = 0;
  const attempt = async () => {
    const { now, round, hooks } = clocked(1_000);
    await runWalkReturnLoop({
      loop: { seconds: 2, crashBrowser: true }, diag, now, crash: async () => { crashes += 1; },
      round: async (deadline, hook) => {
        await hook?.("windowToFront");
        await hook?.("navigate");
        return round(deadline, hook);
      },
    });
    return hooks;
  };
  await assert.rejects(attempt(), { code: FAULT.BROWSER_LOST });
  assert.equal(crashes, 1);
  assert.equal(diag.entries.filter((entry) => entry.event === "walkReturnCrash").length, 1);
  const second = await attempt();
  assert.equal(crashes, 1);
  assert.deepEqual(second, [undefined, undefined]);
});

test("a loop that does not ask for the crash has no hook", async () => {
  const diag = createDiagnostics();
  const { now, round, hooks } = clocked(600);
  await runWalkReturnLoop({ loop: { seconds: 1, crashBrowser: false }, diag, now, round });
  assert.deepEqual(hooks, [undefined, undefined]);
});

test("a request says the field in one shape, or is refused", () => {
  assert.deepEqual(walkReturnLoopOptionFor({}), {});
  assert.deepEqual(walkReturnLoopOptionFor({ walkReturnLoop: { seconds: 1 } }), { walkReturnLoop: { seconds: 1 } });
  assert.deepEqual(walkReturnLoopOptionFor({ walkReturnLoop: { seconds: LONGEST_LOOP_SECONDS, crashBrowser: true } }),
    { walkReturnLoop: { seconds: 540, crashBrowser: true } });
  for (const asked of [true, null, 5, [], {}, { seconds: 0 }, { seconds: 541 }, { seconds: 1.5 }, { seconds: "5" }, { seconds: 5, crashBrowser: "yes" }, { seconds: 5, extra: 1 }]) {
    assert.throws(() => walkReturnLoopOptionFor({ walkReturnLoop: asked }), /walkReturnLoop/, JSON.stringify(asked));
  }
  for (const beside of [{ auth: {} }, { formState: {} }]) {
    assert.throws(() => walkReturnLoopOptionFor({ walkReturnLoop: { seconds: 5 }, ...beside }), /cannot be combined/);
  }
  for (const file of ["walk-return-loop.ts", "keyboard-return-steps.ts"]) assert.ok(WORKER_FILES.includes(file), file);
});
