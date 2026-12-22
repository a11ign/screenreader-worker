# A dialog open as the capture begins stays open while the page is read (A11-820)

Checked on one box, `a11y-worker-8`, on 2026-12-22. **Measured** means seen in the saved records of the jobs named below.

Since 2026-12-22 a modal that seals the page is entered, the `body` case included: [A11-819](sealed-modal-a11-819.md), whose box check of the `field` page failed on 0.27.0 and passed on 0.28.0.

## The check

Six hand-written pages. Each dialog page is a native `showModal()` dialog over a page with two headings and three links. Each job ran with `--probe dialog`, so the dialog probe presses Escape on purpose near the end.

| page | the dialog |
|---|---|
| `button` | heading, link, two buttons; focus on a button (`autofocus`) |
| `body` | the same, then `document.activeElement.blur()`, so focus is on `body` |
| `field` | heading, an `autofocus` e-mail field, link, button |
| `short` | one sentence, nothing else |
| `ordinary` | no dialog |
| `self` (added during the check) | the `button` dialog with no `autofocus`, then `dialog.focus()` |

| run | release | NVDA | capture protocol | job |
|---|---|---|---|---|
| before | 0.23.11 (the manifest's) | 2026.1.1 | 38 | `fj-20261222T021241Z-1220b6` |
| after | 0.26.3 (trial) | 2026.3.2 | 43 | `fj-20261222T023733Z-17d718`, then `fj-20261222T024637Z-3b418b` |

The two runs differ in NVDA as well as in the worker, because 0.26.3 brings guidepup 0.41.1 (A11-813).

## Results

**Before, the defect (Measured):** every dialog page lost its dialog to a `key` and read the page behind. `dialogClosed` at 5.3 s (`button`), 5.5 s (`body`), 5.6 s (`short`) and 14.2 s (`field`, where NVDA consumed the first Escape and a later one closed it).

**After, on 0.26.3 (Measured):**

| page | dialog open through the sweeps and the walk | what was read | result |
|---|---|---|---|
| `button` | yes; closed only by the dialog probe | the dialog: its heading, link and two buttons | **pass** |
| `short` | yes | the transcript reached the sentence; no sweep found anything; the capture failed "the structure is empty" | dialog stays open: **pass** |
| `field` | yes | the transcript reached the dialog's heading; **every sweep found 0**; the capture failed "the structure is empty" | stays open, but **not read** |
| `body` | yes | nothing by any sweep; "the structure is empty" | observation |
| `self` | yes | the dialog: its heading, link and two buttons | |
| `ordinary` | (none) | transcript, every list and the Tab walk identical to before | **pass** |

No Escape closed a dialog before the dialog probe, so the text-field remedy the plan held ready (blur, then hold) was not needed: the guard already did that.

**`body`.** A native modal with focus outside it is not entered by quick navigation, as A11-801 measured for `aria-modal`. The failure is truthful. Entering a modal is separate work.

## The text-field page, and the fix

The guard got focus out of the field with `blur()`, which left it on `body`: outside the modal, from where nothing in it is reached. `FOCUS_RESTORE_EXPRESSION` now moves focus to the open modal itself (or, where the modal cannot take focus, to its first button or link). `self` is the measurement that NVDA reads a `showModal()` dialog from focus on the dialog element. `CAPTURE_PROTOCOL_VERSION` is 44.

**Not checked on a box:** the fixed worker on the `field` page. A trial installs a published release, so it can run only after this change is released. Also unmeasured under NVDA: the fallback to a button or link for an `aria-modal` element that cannot take focus.

## What a job does with these pages

The `body`, `field` and `short` pages failed one after another, and the job service takes a box off a job after three failures in a row. `ordinary` was therefore not captured by the first "after" job; the second one captured it.
