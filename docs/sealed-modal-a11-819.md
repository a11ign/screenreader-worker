# A page that a modal seals is read from inside it (A11-819)

Checked on one box, `a11y-worker-8`, on 2026-12-22: release 0.27.0 (trial, capture protocol 46), NVDA 2026.3.2, Edge 156.0.4314.42. **That box check did not pass: two of its seven pages failed.** Their causes were changed (capture protocol 47), and [release 0.28.0 passed the four-page check](#the-check-of-protocol-47) the same day. **Measured** means seen in the saved records of the jobs named below. **Guess** means not proved.

## The rule

A modal seals the page when it is a native `showModal()` dialog, or an `aria-modal` one with every link outside it `inert`. Before the read-through and before each sweep the worker moves focus into it: the dialog itself, else its first button or link. It presses nothing, and the steps that press do not run. `observed` says where it read: `insideModal`, `complete: false` and `heldBy` on the sweeps and the transcript, `insideModal` on `focusOrder`, and `asked: false` with a reason on each step not run. Every capture marks `sealedModal`.

Since protocol 47, when the entry finds focus where keys type (a field, or a role such as `combobox`), the order is turned round: a button or link first, the dialog last.

## The check

Jobs: `fj-20261222T195217Z-1382f9` (the seven pages), `fj-20261222T200358Z-1eac15` (`field.html` again). One pass, `--probe typing,dialog`.

| # | page | result |
|---|---|---|
| 1 | `ordinary.html` (no dialog) | **pass**: not sealed; 2 headings; no `insideModal`. Its one link was not listed (defect 1) |
| 2 | `aria-inert.html` | **pass**: entered; the dialog's heading, link and 2 buttons, nothing from behind |
| 3 | `held.html` (native, `closedby="none"`) | **pass**: the same |
| 4 | `index.html` (native, Escape can close it) | **pass**: the same, and the dialog is open at the end |
| 5 | 18605's saved copy | **fail**: the capture succeeds, entered, heading and 2 buttons, every sweep `insideModal` and `complete: false`; the link sweep found 0 |
| 6 | `field.html` (native, `autofocus` e-mail field) | **fail**: "NVDA is running but not speaking", four attempts in two jobs |
| 7 | `aria.html` (page behind left live) | **pass**: not sealed; the page's 2 headings and 3 links |

The box was put back to the manifest's release (worker code `5936b67530156a24`) at 20:21Z, 33 minutes after the first deploy command; `fleet status` then listed no trial.

## Defect 1: a link that ends the page is not listed

**Measured:** 18605's read-through and Tab walk had the link; its link sweep ended `exhausted` both ways with 0. The same on `link-last.html` (`fj-20261222T200539Z-0f841e`, a dialog that ends in its only link) and on `link-end.html` (`fj-20261222T200548Z-1d1179`, **no dialog**, a page that ends in its only link). So it is not about modals.

The sweep starts at the end of the document, with the caret on the last element, which quick navigation does not reach. The tail check steps back and then forward, and with only one link there is nothing to step back to. Protocol 47: when the backward walk of a heading, graphic or link sweep records nothing and the census says the page has that type, the sweep walks from the top, as after a cap. The census only decides whether to ask NVDA again. It can count more than NVDA reaches (an unrendered image, or what is behind a native modal), and then the sweep pays for a walk that finds nothing.

**Not covered:** a form field. A button that is the only form field and ends the page is still missed, because the census has no count of what quick navigation calls a form field.

## Defect 2: NVDA went silent after focus left a text field for the dialog

**Measured:** on `field.html` focus was moved from the field to the `<dialog>` element, then NVDA read one `U+FFFC` and nothing else. On `field-aria.html` (`fj-20261222T200539Z-0f841e`: an `aria-modal` dialog, sealed, with the same field) focus went from the field to the link, and NVDA read the dialog. On `held.html` and `index.html` focus went from `body` to the dialog, and NVDA read it. **Guess:** NVDA stays in focus mode when focus moves from a field to the dialog element. The two pages that differ also differ in the kind of dialog. With the new order NVDA read both (the check of protocol 47, below), so the order is enough for these pages; why NVDA went silent is still a guess.

## The check of protocol 47

By [the ticket's decision](https://linear.app/a11ign/issue/A11-819/screenreader-worker-enter-a-modal-that-seals-the-page-before-reading) of 2026-12-22 this ran after the merge and before the ticket closed. `a11y-worker-8`, release 0.28.0 (trial, worker code `b44b119c7d7a2f36`), NVDA 2026.3.2, Edge 156.0.4314.42, job `fj-20261222T231231Z-2d27cd`, one pass, `--probe typing,dialog`. **All four pages passed.**

| # | page | result |
|---|---|---|
| 1 | `field.html` (native, `autofocus` e-mail field) | **pass**: NVDA spoke; entered, focus on the link "Read the privacy notice"; the dialog's heading, link and button; no typing step ran and the field reads blank; no `dialogClosed` |
| 2 | `field-aria.html` (the same, `aria-modal`) | **pass**: entered on the link; the dialog's heading, link and button, nothing from behind |
| 3 | 18605's saved copy | **pass**: entered on the button "Kun nødvendige"; its heading and two buttons, and **its link is listed**; every sweep `insideModal` and `complete: false` |
| 4 | `link-end.html` (no dialog) | **pass**: not sealed; **the link "Cookie settings" is listed**; no `insideModal` |

In pages 3 and 4 the link sweep's forward walk took 11 trips, where the tail check on pages 1 and 2 took 3. The saved copy of 18605 was made again from the production exam's snapshot.

The box was put back to the manifest's release (worker code `5936b67530156a24`) by 23:27Z, 19 minutes after the deploy started; `fleet status` then listed it on the manifest. The first put-back stopped at the step that moves the box's checkout; the same command run again succeeded. The cause was not read.

The fleet's pin was not moved.

## Limits

- A dialog in a shadow root is not found.
- An `aria-modal` dialog with no link outside it is not counted as sealing.
- An `aria-modal` dialog that cannot take focus and has no button or link inside is not entered.
- A dialog that has a text field and no button or link is still focused itself, the case that went silent.
- The new order is the entry's alone. When a sweep's own check blurs a field in an open dialog, A11-820's restore still focuses the dialog first (not measured under NVDA since).
- Before the entry, A11-820's rule alone holds Escape.
- What the page itself does on `focus` still happens, as it does for a visitor.
