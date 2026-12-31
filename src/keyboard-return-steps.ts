/**
 * A MARK BEFORE EACH STEP OF THE KEYBOARD'S RETURN (A11-1183). After a walk that left the page, `takeKeyboardBack` (`capture-probes.ts`) brings the
 * window forward and loads the page again, and Edge has ended somewhere in that with nothing to say which call it was in. Each step now leaves a
 * `keyboardReturnStep` mark before it starts, so the last one names the call. A mark is a push to a list: nothing is waited for.
 */
import type { CaptureDiagnostics } from "./capture-pure.ts";
import type { WalkStartReloadSeams } from "./walk-start-reload.ts";

export type KeyboardReturnStep =
  | "windowToFront" | "keyboardAsked" | "tabStopsCounted" | "dialogLogTaken" | "navigate" | "settle" | "prepare" | "calm" | "listeners"
  | "bufferRefresh" | "landedUrl" | "contentCounted" | "pageWatch" | "keyboardAskedAgain" | "windowToFrontAgain" | "keyboardAskedLast";

/** Told after a step's mark and before its call. A step waits for what it returns. */
export type AfterStep = (step: KeyboardReturnStep) => Promise<unknown> | void;
export type MarkStep = (step: KeyboardReturnStep) => Promise<unknown>;

export function keyboardReturnMarker(diag: Pick<CaptureDiagnostics, "mark">, afterStep?: AfterStep): MarkStep {
  return async (step) => {
    diag.mark("keyboardReturnStep", { step });
    await afterStep?.(step);
  };
}

/**
 * The reload's seams, each marked before it runs. `navigate` marks its own two steps (`dialogKeepingSeams`). The tab stops are counted once before
 * the load and then polled, and a polled step is marked once.
 */
export function markedReloadSeams(seams: WalkStartReloadSeams, step: MarkStep): WalkStartReloadSeams {
  const before = <A extends unknown[], R>(name: KeyboardReturnStep, call: (...args: A) => Promise<R>) =>
    async (...args: A) => { await step(name); return call(...args); };
  let counts = 0;
  return {
    ...seams,
    tabbableCount: async () => {
      counts += 1;
      if (counts <= 2) await step(counts === 1 ? "tabStopsCounted" : "contentCounted");
      return seams.tabbableCount();
    },
    settle: before("settle", seams.settle),
    prepare: before("prepare", seams.prepare),
    calm: before("calm", seams.calm),
    installFocusListener: before("listeners", seams.installFocusListener),
    refreshBuffer: before("bufferRefresh", seams.refreshBuffer),
    currentPageUrl: before("landedUrl", seams.currentPageUrl),
    installPageWatch: before("pageWatch", seams.installPageWatch),
  };
}
