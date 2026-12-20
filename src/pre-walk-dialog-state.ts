/**
 * A modal that was open when the capture began stays open for the probes before the Tab walk (A11-724).
 *
 * Check B (fj-20261219T012441Z-38fa47) had 18112's OneTrust banner open at `dialogAtStart` on both passes and at the
 * `focus` pageState (1087 tabbable). On pass 2 it was gone by the walk (816 tabbable, `animationsPaused: 7`), on pass 1 it
 * was not, so the two passes walked different pages. The only things between those reads that can reach a page's own
 * dialog are the probes' Escape presses (`anchorToTop`, and the two deliberate Escapes of `focusReveal`), and a local
 * Chromium with the prelude left the same banner open on 10 of 10 loads for 120 s, so page JS does not close it.
 *
 * So a probe that presses Escape asks first: is the open modal the one `dialogAtStart` recorded? If so the press is held
 * back and the probe says so. A dialog a probe opened itself is not the recorded one and is closed as before
 * (`leftOpenBeforeWalk`, `disclosureRestore`).
 *
 * A11-760: holding Escape back is not enough for `focusReveal`. On 18114 ("Item added to your cart") the start dialog was open
 * on all four captures of the gate's two builds; on the one pass whose sweeps finished early enough for `focusReveal` to run,
 * its six Tabs reached the site's search field, the page closed the dialog, and the walk read a different page (22 stops
 * against 150). So `focusReveal` does not run on a capture that began with a dialog open, and decides that before its deadline.
 */
import { readDialogAtStart, type DialogAtStart } from "./dialog-at-start.ts";

/** The capture's own `dialogAtStart` record, from its marks (the last one wins, as a retried capture appends a second). `null` when absent or unreadable. */
export function dialogAtStartFrom(entries: readonly { event?: string; [key: string]: unknown }[]): DialogAtStart | null {
  const marks = entries.filter((entry) => entry.event === "dialogAtStart");
  const last = marks[marks.length - 1];
  return last ? readDialogAtStart(last) : null;
}

/** Is `openNow` the modal the capture started with? Both must be open and name the same dialog; an unreadable `openNow` is not a yes. */
export function escapeHeldForDialog(atStart: DialogAtStart | null, openNow: DialogAtStart | null): boolean {
  return atStart?.open === true && openNow?.open === true && atStart.name === openNow.name;
}

export type EscapeHold = {
  /** True when the Escape about to be pressed must be held back. Counts and remembers the hold. */
  shouldHold: () => Promise<boolean>;
  /** Presses `press` unless the hold applies. */
  pressUnlessHeld: (press: () => Promise<unknown>) => Promise<boolean>;
  /** How many presses were held back. */
  held: () => number;
};

export function escapeHoldFor(
  entries: readonly { event?: string; [key: string]: unknown }[],
  readOpen: () => Promise<DialogAtStart | null>,
  record: (fields: Record<string, unknown>) => void,
): EscapeHold {
  let held = 0;
  const shouldHold = async () => {
    const atStart = dialogAtStartFrom(entries);
    if (atStart?.open !== true) return false;
    if (!escapeHeldForDialog(atStart, await readOpen())) return false;
    held += 1;
    record({ escapeHeldForDialogAtStart: true, dialog: atStart.name, held });
    return true;
  };
  return {
    shouldHold,
    pressUnlessHeld: async (press) => {
      if (await shouldHold()) return false;
      await press();
      return true;
    },
    held: () => held,
  };
}

/** The name of the modal the capture began with, when `focusReveal` must not run because of it; `null` when it may. */
export function focusRevealHeldForDialogAtStart(entries: readonly { event?: string; [key: string]: unknown }[]): string | null {
  const atStart = dialogAtStartFrom(entries);
  return atStart?.open === true ? atStart.name : null;
}
