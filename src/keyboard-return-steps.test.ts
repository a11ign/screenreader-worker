/** A11-1183: the marks over the reload's seams. Their order in a capture's return is `press-last.test.ts`'s. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { keyboardReturnMarker, markedReloadSeams } from "./keyboard-return-steps.ts";
import { reloadBeforeWalk, type WalkStartReloadSeams } from "./walk-start-reload.ts";
import { createDiagnostics } from "./capture-pure.ts";

function seams(calls: string[], over: Partial<WalkStartReloadSeams> = {}): WalkStartReloadSeams {
  const note = <T>(name: string, value: T) => async () => { calls.push(name); return value; };
  return {
    tabbableCount: note("tabbableCount", 3), currentPageUrl: note("currentPageUrl", "u"), navigate: note("navigate", undefined),
    settle: note("settle", undefined), prepare: note("prepare", undefined), calm: note("calm", {}),
    installFocusListener: note("installFocusListener", { installed: true }), installDialogWatch: note("installDialogWatch", { installed: true }),
    installPageWatch: note("installPageWatch", undefined), refreshBuffer: note("refreshBuffer", undefined), sleep: async () => undefined, now: () => 0,
    ...over,
  };
}
const AT_LOAD = { count: 3, url: "u" };
const stepsIn = (diag: ReturnType<typeof createDiagnostics>) => diag.entries.map((entry) => (entry as unknown as { step: string }).step);

test("a marked reload makes the calls an unmarked one does, with a mark before each step and one for the polled count", async () => {
  const plain: string[] = [];
  const marked: string[] = [];
  const diag = createDiagnostics();
  const options = { force: true };
  const expected = await reloadBeforeWalk(AT_LOAD, seams(plain), options);
  assert.deepEqual(await reloadBeforeWalk(AT_LOAD, markedReloadSeams(seams(marked), keyboardReturnMarker(diag)), options), expected);
  assert.deepEqual(marked, plain);
  assert.equal(marked.filter((call) => call === "tabbableCount").length, 3, "positive control: the content was counted twice after the load");
  assert.deepEqual(stepsIn(diag), ["tabStopsCounted", "settle", "prepare", "calm", "listeners", "bufferRefresh", "landedUrl", "contentCounted", "pageWatch"]);
});

test("the mark is made before the call, so a call that fails is the last one named", async () => {
  const diag = createDiagnostics();
  const lost = seams([], { calm: () => Promise.reject(new Error("gone")) });
  await reloadBeforeWalk(AT_LOAD, markedReloadSeams(lost, keyboardReturnMarker(diag)), { force: true });
  assert.equal(stepsIn(diag).at(-1), "calm");
});

test("a step waits for what is told of it, after its mark", async () => {
  const diag = createDiagnostics();
  const seen: unknown[] = [];
  await keyboardReturnMarker(diag, async (step) => { await Promise.resolve(); seen.push(step, stepsIn(diag)); })("navigate");
  assert.deepEqual(seen, ["navigate", ["navigate"]]);
});
