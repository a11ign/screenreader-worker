# Page 18605 failed with an empty structure because a modal dialog held the page (A11-801)

Page 18605 failed in both passes of exam 5 (job `fj-20261221T163448Z-2f909f`) and in the recapture (`fj-20261221T174520Z-395876`): "the page has 1 headings and 82 links, but the structure is empty". **Read** means seen in the saved records or the code. **Measured** means a test ran it. **Guess** means not proved. The page host is `capture-host`.

## The three whys

1. *Why is the structure empty?* **Read:** every sweep ran and ended `exhausted` with 0 found, in established browse mode; the read-through got 2 entries. Browse mode worked. It had nothing to land on.
2. *Why was there nothing to land on outside the dialog?* **Read:** the cookie dialog is a `div` with `role="dialog"` and `aria-modal="true"`, and its script sets `inert` on every other child of `body` (the saved copy's script). The browser's accessibility tree therefore holds only the dialog: 1 heading, 1 link, 1 graphic, 2 form controls. The DOM census counts 82 links because it counts the page behind too. It is **not** a native `<dialog>`: the first write-up guessed it was, and that guess was wrong.
3. *Why not even the dialog's own heading?* **Measured** on hand-written pages (below): with focus outside a dialog, NVDA's quick navigation does not go into it. **Guess** for 18605 itself, which was not captured with focus inside its dialog.

## Does quick navigation work inside a modal dialog?

**Measured**, NVDA 2026.1.1, `a11y-worker-12`, job `fj-20261221T204724Z-34e925`. Each page has two headings and three links behind a dialog with one heading, one link and two buttons.

| dialog | focus at start | headings, links and buttons the sweeps found |
|---|---|---|
| `aria-modal`, page left live | on `body` | the page's 2 headings and 3 links; **none of the dialog's** |
| `aria-modal`, page left live | on a button inside | the dialog's heading, link and 2 buttons only |
| native `showModal()`, `closedby="none"` | inside | the dialog's heading, link and 2 buttons only |

Yes: quick navigation works inside a modal dialog when focus is in it.

- **Read:** a native modal that Escape can close was closed during the capture (job `fj-20261221T202608Z-171ef5`: `dialogAtStart.open` true, then `openDialog` null and the page behind was read). **Guess:** the worker's own Escape closed it.
- **Not run:** a native modal that stays open with focus outside it.

## What changed

**Measured** (`src/dom-census-expression.test.ts`): the census records `behindModal: { heading, link }`, what a modal seals off: everything outside a native `showModal()` dialog, or what a script made `inert` behind an `aria-modal` one. It is `null` when nothing is sealed. `failIfStructureSweepsSkipped` names the counts in its message and mark. On a box, 0.23.15 reported `behindModal: null` for 18605 (job `fj-20261221T203240Z-373185`), because it looked at native modals only; the `inert` case is added after that run and is tested, not captured.

**18605 still fails**, and should: the dialog has a heading and a link, and none was found. This change does not move focus into the dialog, so it does not fix that. ADR 0021 and ADR 0047 forbid filling evidence from the browser's tree.
