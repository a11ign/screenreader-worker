/**
 * `dialogAtStart` (A11-698): is a MODAL dialog open when the walk starts, and did the walk begin inside it?
 *
 * The sealing rule and the entry into a sealing modal (A11-819) live here too, so the census and the entry cannot drift.
 *
 * Self-contained page-side JS, no imports. `browser-session.ts` embeds the same text in the focus reset AND in the DOM
 * census's `openDialog`, so there is one copy of the rule; a test can run it in `node:vm`. The modal rule is the DOM census's `openDialog`, word for word: a rendered
 * `role=dialog|alertdialog` with `aria-modal="true"` that is not inert, or a rendered `:modal` `<dialog>`. A non-modal dialog does not
 * hold Tab, so it does not count.
 *
 * The name is a string, never a count, for the census's reason: readers of a mark take its numeric fields.
 */

/** Declares `findOpenModal()`: the open modal dialog element, or null. Embedded by every expression below. */
export const FIND_OPEN_MODAL_SOURCE = `
  const findOpenModal = () => {
    // An aria-modal element that is itself inert (a closed off-canvas drawer) holds nothing, and would hide the live one.
    const visible = (el) => !el.closest("[aria-hidden='true']") && !el.closest("[inert]");
    return [...document.querySelectorAll("[role='dialog'][aria-modal='true'], [role='alertdialog'][aria-modal='true']")]
        .filter(visible)
        .find((el) => typeof el.checkVisibility !== "function" || el.checkVisibility())
      || [...document.querySelectorAll("dialog")]
        .find((el) => typeof el.matches === "function" && el.matches(":modal")
          && (typeof el.checkVisibility !== "function" || el.checkVisibility()))
      || null;
  };`;

/** Declares `modalName(el)`: the dialog's label, labelledby id, id or tag, at most 80 characters. */
export const MODAL_NAME_SOURCE = `
  const modalName = (modal) => ((modal.getAttribute("aria-label") || "").trim()
    || (modal.getAttribute("aria-labelledby") || "").trim()
    || (modal.getAttribute("id") || "").trim()
    || modal.tagName.toLowerCase()).slice(0, 80);`;

/**
 * DOES A MODAL SEAL THE PAGE (A11-801, A11-819)? Declares `findSealingModal()`, which needs `findOpenModal` declared before it.
 *
 * `showModal()` makes everything outside the dialog inert, and a script can do the same for an `aria-modal` one by setting
 * `inert` on its siblings (page 18605's cookie banner does). A native modal is looked for first, since it seals whatever
 * else claims to be modal. An `aria-modal` one seals only when EVERY link outside it is inert: a closed menu marked inert
 * beside a cookie banner seals nothing. `modals` is what seals (several when several native modals are open), empty when
 * nothing does; `linksOutside` is the not-`aria-hidden` links outside the first modal.
 */
export const SEALING_MODAL_SOURCE = `
  const findSealingModal = () => {
    const natives = [...document.querySelectorAll("dialog")].filter((el) => typeof el.matches === "function"
      && el.matches(":modal") && (typeof el.checkVisibility !== "function" || el.checkVisibility()));
    const modal = natives[0] || findOpenModal();
    const outsideModal = (el) => !(typeof modal.contains === "function" && modal.contains(el));
    const linksOutside = modal ? [...document.querySelectorAll("a[href], [role='link']")]
      .filter((el) => !el.closest("[aria-hidden='true']")).filter(outsideModal) : [];
    const scriptSealed = linksOutside.length > 0
      && linksOutside.every((el) => typeof el.closest === "function" && !!el.closest("[inert]"));
    const modals = natives.length ? natives : scriptSealed ? [modal] : [];
    return { modals, linksOutside, outsideModal };
  };`;

/**
 * Declares `focusInModal(modal)`: focus on the dialog itself, else on its first button or link that accepts it (A11-820).
 * True when focus stayed on the one tried. Never adds a `tabindex`: nothing on the page is edited.
 * `controlsFirst` tries the dialog LAST (A11-819): NVDA in focus mode on a text field went silent when focus moved to the
 * dialog element, and read on when it moved to a link.
 */
export const FOCUS_IN_MODAL_SOURCE = `
  const focusInModal = (modal, controlsFirst) => {
    const controls = [...modal.querySelectorAll("button, a[href], input[type='button'], input[type='submit'], input[type='reset']")];
    return (controlsFirst ? [...controls, modal] : [modal, ...controls])
      .some((target) => { target.focus({ preventScroll: true }); return document.activeElement === target; });
  };`;

/**
 * Page-side: is the page sealed, and is focus inside the modal that seals it? `{ sealed, inside, name, focused }`;
 * `name` is that modal's (the one holding focus, else the first), `focused` says what has focus (tag and label).
 */
export const SEALED_MODAL_STATE_EXPRESSION = `(() => {${FIND_OPEN_MODAL_SOURCE}${SEALING_MODAL_SOURCE}${MODAL_NAME_SOURCE}
  const { modals } = findSealingModal();
  const el = document.activeElement;
  const held = modals.find((modal) => !!el && modal.contains(el));
  const label = el && el !== document.body && el.getAttribute
    ? (el.getAttribute("aria-label") || el.textContent || el.getAttribute("id") || "").trim().replace(/\\s+/g, " ") : "";
  return {
    sealed: modals.length > 0,
    inside: !!held,
    name: modals.length ? modalName(held || modals[0]) : null,
    focused: el ? (el.tagName.toLowerCase() + " " + label).trim().slice(0, 80) : null,
  };
})()`;

/**
 * Page-side: move focus into the sealing modal, the first that keeps it. The focus event log's two listeners are detached
 * around the move, as `FOCUS_RESET_EXPRESSION` does, so our move never reads as the page's (F55). Clicks nothing,
 * presses no key, changes no attribute. `{ moved }`: focus is on another element than before.
 */
export const ENTER_SEALED_MODAL_EXPRESSION = `(() => {${FIND_OPEN_MODAL_SOURCE}${SEALING_MODAL_SOURCE}${FOCUS_IN_MODAL_SOURCE}
  const before = document.activeElement;
  const fromField = !!before && (before.isContentEditable || (typeof before.matches === "function"
    && before.matches("textarea, select, input:not([type=button]):not([type=submit]):not([type=reset]):not([type=checkbox]):not([type=radio])")));
  const onIn = window.__a11yFocusIn;
  const onOut = window.__a11yFocusOut;
  if (onIn) document.removeEventListener("focusin", onIn, true);
  if (onOut) document.removeEventListener("focusout", onOut, true);
  try { findSealingModal().modals.some((modal) => focusInModal(modal, fromField)); } finally {
    if (onIn) document.addEventListener("focusin", onIn, true);
    if (onOut) document.addEventListener("focusout", onOut, true);
  }
  return { moved: document.activeElement !== before };
})()`;

/** Page-side: `{ open, name }`. `name` is the dialog's label, labelledby id, id or tag, at most 80 characters. */
export const DIALOG_AT_START_EXPRESSION = `(() => {${FIND_OPEN_MODAL_SOURCE}${MODAL_NAME_SOURCE}
  const modal = findOpenModal();
  if (!modal) return { open: false, name: null };
  return { open: true, name: modalName(modal) };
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
