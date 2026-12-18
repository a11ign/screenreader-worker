/**
 * `dialogAtStart` (A11-698): is a MODAL dialog open when the walk starts, and did the walk begin inside it?
 *
 * Self-contained page-side JS, no imports. `browser-session.ts` embeds the same text in the focus reset AND in the DOM
 * census's `openDialog`, so there is one copy of the rule; a test can run it in `node:vm`. The modal rule is the DOM census's `openDialog`, word for word: a rendered
 * `role=dialog|alertdialog` with `aria-modal="true"`, or a rendered `:modal` `<dialog>`. A non-modal dialog does not
 * hold Tab, so it does not count.
 *
 * The name is a string, never a count, for the census's reason: readers of a mark take its numeric fields.
 */

/** Declares `findOpenModal()`: the open modal dialog element, or null. Embedded by every expression below. */
export const FIND_OPEN_MODAL_SOURCE = `
  const findOpenModal = () => {
    const visible = (el) => !el.closest("[aria-hidden='true']");
    return [...document.querySelectorAll("[role='dialog'][aria-modal='true'], [role='alertdialog'][aria-modal='true']")]
        .filter(visible)
        .find((el) => typeof el.checkVisibility !== "function" || el.checkVisibility())
      || [...document.querySelectorAll("dialog")]
        .find((el) => typeof el.matches === "function" && el.matches(":modal")
          && (typeof el.checkVisibility !== "function" || el.checkVisibility()))
      || null;
  };`;

/** Page-side: `{ open, name }`. `name` is the dialog's label, labelledby id, id or tag, at most 80 characters. */
export const DIALOG_AT_START_EXPRESSION = `(() => {${FIND_OPEN_MODAL_SOURCE}
  const modal = findOpenModal();
  if (!modal) return { open: false, name: null };
  const name = ((modal.getAttribute("aria-label") || "").trim()
    || (modal.getAttribute("aria-labelledby") || "").trim()
    || (modal.getAttribute("id") || "").trim()
    || modal.tagName.toLowerCase()).slice(0, 80);
  return { open: true, name };
})()`;

/** Page-side: is focus inside the open modal? `null` when none is open or focus cannot be read. */
export const WALK_BEGAN_INSIDE_EXPRESSION = `(() => {${FIND_OPEN_MODAL_SOURCE}
  try {
    const modal = findOpenModal();
    if (!modal) return null;
    const active = document.activeElement;
    return !!active && modal.contains(active);
  } catch (error) { return null; }
})()`;

export type DialogAtStart = { open: boolean; name: string | null };
export type DialogAtStartOnWalk = DialogAtStart & { walkBeganInside: boolean | null };

/** Reads a page answer into the record; anything unreadable is `null`, never "no dialog". */
export function readDialogAtStart(value: unknown): DialogAtStart | null {
  const v = value as { open?: unknown; name?: unknown } | null | undefined;
  if (!v || typeof v.open !== "boolean") return null;
  return { open: v.open, name: v.open && typeof v.name === "string" ? v.name : null };
}
