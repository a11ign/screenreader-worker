/**
 * A modal that was open when the capture began stays open for the probes before the Tab walk (A11-724).
 *
 * Check B (fj-20261219T012441Z-38fa47) had 18112's OneTrust banner open at `dialogAtStart` on both passes and at the
 * `focus` pageState (1087 tabbable). On pass 2 it was gone by the walk (816 tabbable, `animationsPaused: 7`), on pass 1 it
 * was not, so the two passes walked different pages. The only things between those reads that can reach a page's own
 * dialog are the probes' Escape presses (`anchorToTop`, and the two deliberate Escapes of `focusReveal`), and a local
 * Chromium with the prelude left the same banner open on 10 of 10 loads for 120 s, so page JS does not close it.
 *
 * So every HOUSEKEEPING Escape (one that only puts NVDA back in browse mode) asks first, and is held back and marked when both
 * are true (A11-820: the first anchor's Escape closed a `showModal()` dialog before anything was read):
 *   1. the open modal is the one `dialogAtStart` recorded: a dialog a probe opened is closed as before (`leftOpenBeforeWalk`,
 *      `disclosureRestore`);
 *   2. focus reads `clear`: NVDA needs no Escape to leave focus mode. When focus types, or cannot be read, the press is sent,
 *      because typing navigation keys into the page is the worse fault (A11-702).
 *
 * The RECOVERY anchors (`capture-setup.ts`) hold on rule 1 alone, whatever focus reads (`"anyFocus"`): none of them is the press
 * that restores browse mode. The first anchor follows the two made while waiting for the document, and the re-read after a
 * one-phrase transcript follows the first anchor with focus unmoved, so a second Escape would reach the page. A page that moves focus
 * into a field in between leaves NVDA in focus mode through that re-read, which then stays one phrase: the dialog is kept at the cost of the read.
 *
 * A11-819: a capture whose entry read focus inside a modal that SEALS the page holds every one of these Escapes while any
 * modal is open or the page cannot be read, whatever focus reads. That includes a modal whose only target is a field: a
 * sweep whose check held an Escape mid-way, or left focus on the field, refuses its keys, so nothing is typed.
 *
 * A11-760: holding Escape back is not enough for `focusReveal`. On 18114 ("Item added to your cart") the start dialog was open
 * on all four captures of the gate's two builds; on the one pass whose sweeps finished early enough for `focusReveal` to run,
 * its six Tabs reached the site's search field, the page closed the dialog, and the walk read a different page (22 stops
 * against 150). So `focusReveal` does not run on a capture that began with a dialog open, and decides that before its deadline.
 */
import { pacedWait } from "./own-nvda/pace.ts";
import { focusTypesIntoPage, type FocusDescriptor } from "./browse-mode-guard.ts";
import { readDialogAtStart, type DialogAtStart } from "./dialog-at-start.ts";

/** The capture's own `dialogAtStart` record, from its marks (the last one wins, as a retried capture appends a second). `null` when absent or unreadable. */
export function dialogAtStartFrom(entries: readonly { event?: string; [key: string]: unknown }[]): DialogAtStart | null {
  const marks = entries.filter((entry) => entry.event === "dialogAtStart");
  const last = marks[marks.length - 1];
  return last ? readDialogAtStart(last) : null;
}

/**
 * The modal a sealed capture reads inside (A11-819): the name in the last `sealedModal` mark AFTER the last `dialogAtStart`
 * mark, because a retried capture shares the marks and an earlier attempt's entry says nothing about this one. `null` unless
 * that entry read focus inside.
 */
export function sealedModalName(entries: readonly { event?: string; [key: string]: unknown }[]): string | null {
  const events = entries.map((entry) => entry.event);
  const at = events.lastIndexOf("sealedModal");
  return at > events.lastIndexOf("dialogAtStart") && entries[at]?.entered === true ? String(entries[at].name) : null;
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

/** What the hold reads from the page, at the moment of the press. `"anyFocus"`: a recovery anchor, held whatever focus reads. */
export type EscapeHoldReads = { readOpen: () => Promise<DialogAtStart | null>; readFocus: (() => Promise<FocusDescriptor>) | "anyFocus" };

export function escapeHoldFor(
  entries: readonly { event?: string; [key: string]: unknown }[],
  { readOpen, readFocus }: EscapeHoldReads,
  record: (fields: Record<string, unknown>) => void,
): EscapeHold {
  let held = 0;
  const hold = (fields: Record<string, unknown>) => {
    held += 1;
    record({ ...fields, held });
    return true;
  };
  const shouldHold = async () => {
    // A11-819: a capture that entered a sealing modal reads inside it, so no Escape reaches it, whatever focus reads. A page
    // that cannot be read may still have the modal up.
    if (sealedModalName(entries) !== null) {
      const open = await readOpen().catch(() => null);
      return open?.open === false ? false : hold({ escapeHeldForSealedModal: true, dialog: open?.name ?? null });
    }
    const atStart = dialogAtStartFrom(entries);
    if (atStart?.open !== true) return false;
    if (!escapeHeldForDialog(atStart, await readOpen())) return false;
    if (readFocus !== "anyFocus" && focusTypesIntoPage(await readFocus().catch(() => null)) !== "clear") return false;
    return hold({ escapeHeldForDialogAtStart: true, dialog: atStart.name });
  };
  return {
    shouldHold,
    pressUnlessHeld: async (press) => {
      await pacedWait(); // A11-1126: a paced capture waits before the dialog is looked for, not between that and the key
      if (await shouldHold()) return false;
      await press();
      return true;
    },
    held: () => held,
  };
}

/** The name of the modal the capture began with, when `focusReveal` must not run because of it; `null` when it may. A sealed capture (A11-819) is one. */
export function focusRevealHeldForDialogAtStart(entries: readonly { event?: string; [key: string]: unknown }[]): string | null {
  const atStart = dialogAtStartFrom(entries);
  return atStart?.open === true ? atStart.name : sealedModalName(entries);
}
