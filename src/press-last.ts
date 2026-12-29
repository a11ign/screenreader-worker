/**
 * PRESS LAST (A11-808): every sweep and the Tab walk read the page before any control is pressed, and the presses run in a
 * step of their own after them.
 *
 * The form-field sweep pressed each disclosure as it walked past it, so the sweeps after it and the Tab walk read whatever
 * the presses left, and on 13 of exam 5's 38 pages that evidence had to be set aside. Here are the step's decisions and the
 * order it runs them in, with the screen reader and the browser behind `PressStepIo`.
 */
import { ACTIVATION_P90_MS } from "./sweep-budget.ts";
import { probeKindFor, formPressCount } from "./capture-pure.ts";
import { NO_KEYBOARD } from "./browse-mode-guard.ts";
import { walkStartReloadNeeded, type WalkStartReload } from "./walk-start-reload.ts";

/** How far past the capture's soft deadline the press step, and its re-read after a submit, may run. */
const PRESS_OVERRUN_MS = 45_000;

/** The press step starts no press that could not end by `PRESS_OVERRUN_MS` past the capture's deadline. */
export function pressStopsAt(captureDeadline: number): number {
  return captureDeadline + PRESS_OVERRUN_MS - ACTIVATION_P90_MS;
}

/** True when some field the sweep read earns a press. When none does, the step presses no key and loads nothing. */
export function hasSomethingToPress(phrases: readonly string[], gates: { probeForms?: boolean | undefined; task?: string | undefined }): boolean {
  return phrases.some((phrase) => probeKindFor(phrase, gates) !== null);
}

/** Escape, arrows, typed digits and a focused control can leave the page as no visitor loaded it, without changing how many tab stops it has. */
export function mustReloadBeforePressing(ran: { dialogEscape: unknown; arrowNavigation: unknown; typedFeedback: unknown; focusProbeLoaded?: boolean }): boolean {
  return Boolean(ran.dialogEscape || ran.arrowNavigation || ran.typedFeedback || ran.focusProbeLoaded);
}

/**
 * After the presses: a submit, task or toggle may have left another page under the end-of-capture checks, and a
 * disclosure not shown closed would be under the route-change probe.
 */
export function mustLoadAfterPressing(pressed: { formChanges: unknown[]; unmeasuredPresses?: unknown[] | undefined; stateChanges: { restored?: boolean | null }[] }, probeNavigation: boolean | undefined): boolean {
  if (formPressCount(pressed) > 0) return true;
  return Boolean(probeNavigation) && pressed.stateChanges.some((change) => change.restored !== true);
}

/** Why nothing may be pressed: the page wanted a reload and did not get a clean one, so it is not known. `null` when it may. */
export function pressRefusal(reload: WalkStartReload, forced: boolean): string | null {
  return forced || walkStartReloadNeeded(reload) ? reload.error : null;
}

export type PressStepIo = {
  /** Load the page again when its tab-stop count changed or `force` says a probe may have changed it, and record which. */
  reload: (force: boolean) => Promise<WalkStartReload>;
  /**
   * Put NVDA in browse mode and walk the form fields again, offering each to the guarded press callback.
   * Answers why the walk ended before it had read them all, or `null`.
   */
  walkFields: (stopsAt: number) => Promise<string | null>;
  /** Read the fields again after a submit. `[]` when nothing was submitted. */
  reread: (deadline: number) => Promise<string[]>;
};

export type PressStepInput = {
  /** The fields the sweep read. */
  fields: readonly string[];
  gates: { probeForms?: boolean | undefined; task?: string | undefined };
  forceReload: boolean;
  captureDeadline: number;
  /** The guarded press callback, and the count of fields it was never offered. */
  offer: (phrase: string) => Promise<unknown>;
  skipUnoffered: (fields: readonly string[], why: string) => void;
  leftSite: () => boolean;
};

/** `notRun` is why no field could be offered at all; `postSubmitFields` is the re-read after a submit. */
export type PressStepResult = { notRun: string | null; postSubmitFields: string[] };

const OUT_OF_TIME = "the capture ran out of time before the press step";

export async function runPressStep(input: PressStepInput, io: PressStepIo, now: () => number = Date.now): Promise<PressStepResult> {
  if (!hasSomethingToPress(input.fields, input.gates)) {
    // Offered all the same, so `activationBudget` still says how many fields were considered.
    for (const field of input.fields) await input.offer(field);
    return { notRun: null, postSubmitFields: [] };
  }
  const notRun = await pressTheFields(input, io, now);
  if (input.leftSite()) return { notRun, postSubmitFields: [] };
  return { notRun, postSubmitFields: await io.reread(input.captureDeadline + PRESS_OVERRUN_MS) };
}

/** Why no field could be offered, or `null` when the walk ran. Fields it did not reach are counted as not reached. */
async function pressTheFields(input: PressStepInput, io: PressStepIo, now: () => number): Promise<string | null> {
  const stopsAt = pressStopsAt(input.captureDeadline);
  const skipAll = (why: string) => {
    input.skipUnoffered(input.fields, why);
    return why;
  };
  if (now() > stopsAt) return skipAll(OUT_OF_TIME);
  const refusal = pressRefusal(await io.reload(input.forceReload), input.forceReload);
  if (refusal) return skipAll(`the page could not be loaded again before pressing: ${refusal}`);
  if (now() > stopsAt) return skipAll(OUT_OF_TIME);
  const cutShort = await io.walkFields(stopsAt);
  if (cutShort && !input.leftSite()) input.skipUnoffered(input.fields, cutShort);
  // A11-882: no field was offered at all, so the channel must not read as a page with nothing to press.
  return cutShort === NO_KEYBOARD ? NO_KEYBOARD : null;
}
