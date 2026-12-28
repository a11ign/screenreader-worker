# A key typed into a field the page focused (A11-913)

Two pages of exam 7 failed with `page-typed-into` on worker 0.30.0. Three separate defects were found.

## 1. The page takes focus between the worker's focus read and its key (`:19027`)

The page focuses its search field each time it is scrolled to the top, from its `scroll` listener. A backward
quick-navigation key scrolls to the top; the worker read focus before the page had answered, said `clear`, and pressed
the next key into the field. The `browseModeCheck` that reported `keyBlocked` came one key late.

**Reproduced** on NVDA 2026.3.2, released worker 0.30.0 (`workerCode` `8f13ea1a2968b657`), job
`fj-20261223T120917Z-06c17e`, fixture [`src/fixtures/focus-on-scroll/`](../src/fixtures/focus-on-scroll/index.html):
`page-typed-into`, the capture typed `H`, `D`, `K`, `F`, `G`, each a sweep's own key with a `sweep:<type>:keyBlocked`
mark (`focusWas` the `input[text]`).

**Fixed, second attempt:** when the scroll position is not the one seen at the last read, the read before a key waits
until the scroll is at rest (the same position for six frames), then two animation frames more, at most 1.5 s
(`src/settled-focus.ts`). Each sweep's mark carries `settleWaits` (how many reads waited, in all and the longest). The key that lands the typing and arrow probes on their control goes
through the same read, and is not pressed when focus cannot be cleared. The probe's channel in
`observed` then says it was not asked. The start dialog's Escape hold still reads focus at once (A11-820).

**The first attempt did not hold.** It waited two frames, at most 150 ms. Worker 0.30.3 on a11y-worker-9, job
`fj-20261223T131305Z-30c979`, still typed `D` and `G` into `:19027`. That page has `scroll-behavior: smooth` and focuses
its field when the scroll REACHES the top, measured on a snapshot of it in Chromium:

| scroll to top from | field focused after |
| -- | -- |
| 120 px | 179 ms |
| 474 px | 368 ms |
| 2677 px | 842 ms |

The fixture now scrolls smoothly, and the first attempt's read fails on it.

A page that focuses a field later than two frames after the scroll came to rest, a smooth scroll that has not moved yet
at the read, or a scroll of an inner container, is still caught only by the input watch, which fails the capture.

## 2. The probe's last digit was counted as a stray key (`:19002`)

`fj-20261223T112714Z-3692b9`, pass 1: one entry, `"6"` into `input[email] npe`, `window: null`. `6` is the last character
the typing probe sends. The typing window closed when `nvda.type` returned, and the page's report can arrive after that.

**Fixed:** the window stays open until the page has reported one `input` per character, or 1 s has passed (a `maxlength`
or `number` field takes fewer).

## 3. After the typing probe NVDA is still in focus mode

`anchorToTop`'s Escape does not leave a focus mode turned on with NVDA+Space, and `via: "anchorToTop"` was written while
it was on.

**Fixed** (`src/browse-mode-proof.ts`), after the dialog, arrow and typing probes: the probe's own toggle is undone, and
NVDA is asked. Our NVDA says its mode. guidepup's is proven by "Refreshed" in the speech that is new since NVDA+F5, which
NVDA says in browse mode only. At most three asks; between them the page is brought to the front if it lost the keyboard,
else focus mode is left. With no proof the capture fails `browse-mode-not-proven` before any further key, unless another
cause explains the silence (another window in front, a mute NVDA), which fails as itself and is retried.
`<probe>BrowseRestored` carries `via`, `asks`, `mode` and `provenBy`.

guidepup logs only what is said during one of its own actions, and by default only the first phrase within 500 ms. The
NVDA+F5 action therefore logs every phrase and waits 3 s for the first; a load that is announced is listened to with an
action that presses no key.

Under `probeOrder: "focus-first"` the page is loaded again after the typing probe, so no sweep reads its digits.

## 4. A page focuses its field after the read, however long the read waited (A11-915)

Worker 0.30.4 on a11y-worker-9, job `fj-20261223T140647Z-0a5159`, typed `D`, `F` and `G` into `input[text] keyword` on
`:19027`: one letter in the landmark, form-field and graphic sweeps, each followed by one `keyBlocked` mark with
`before: "types"`. The page took the focus after the read and before the key.

**Reproduced** in Chromium with the worker of 0.30.4:
[`src/fixtures/focus-after-read/`](../src/fixtures/focus-after-read/index.html) focuses its field 600 ms after the
scroll reaches the top, and the key lands in it.

**Fixed:** the key is stopped in the page. While a sweep runs, a capture-phase `keydown` listener, installed with the
input watch, cancels a trusted one-character key with no modifier but Shift (`src/browse-mode-guard.ts`). NVDA in browse
mode keeps such a key, so one the page receives would be typed. The worker then blurs, sends Escape (unless held),
and presses the same key again, at most three times (`src/quick-nav-press.ts`). Each sweep's mark carries
`keysCancelled` (`count`, `pressedAgain`, `late`, `gaveUp`), `null` when the input watch did not install.

The same work found that the input watch had only ever watched the document it was installed on: Chromium takes
`Page.addScriptToEvaluateOnNewDocument` without `Page.enable` and never runs it. `startInputWatch` now enables `Page`,
so input typed into a later document fails the capture as `page-typed-into`.

### The repeated key started from the field (A11-918)

**NVDA's browse cursor moves to the field the page focused**, and the blur and Escape of the re-check do not take it
back. The two records of `:19027` show it (worker 0.30.5), the backward form-field sweep:

| | rows, in order |
| -- | -- |
| job `fj-20261223T154252Z-0518ba`, no cancelled key | Resume snow; Shake; **game die; Search edit**; button; combo box; En English |
| job `fj-20261223T154249Z-39e80e`, one cancelled key | Resume snow; Shake; button; combo box; En English |

The key was cancelled while the search input had the focus. Had the cursor stayed on "Shake", the repeat would have read
"game die". It read "button", the item directly before the search edit, and quick navigation skips the element the cursor
is on. So a gap appears when the focused field lies ahead of the last item read, and the list still said `complete`.

**Fixed:** before the repeat the sweep goes back to its place (`src/sweep-place.ts`). It presses the opposite command,
recording nothing, until what it hears proves where it is: every item read back to the document's edge, a run long enough
to rule out a coincidence (`sweep-meeting.ts`), or, the second time at one item, the same names as the first. Then it reads
forward again to the last item and repeats the key. A walk that has read nothing is positioned again, once. A backward walk
that a whole forward walk follows is left as it was. A kind that loses its place is swept once more from its start; if that
loses it too, the list kept ends `placeLost` and is not complete. Each sweep that had a key cancelled says so on its mark
(`place`: `regained`, `steps`, `sweptAgain`, `lost`). A sweep in which only the focus read found the field (`keyBlocked`),
with no key cancelled, goes back to its place the same way, since the cursor went to the field either way. So does one
on a page where the key listener did not install, and one whose focus read finds the focus in a cross-origin frame (A11-980).
A focus read that fails moves nothing.

Not measured: this has not been run on a real NVDA. The tests model its cursor from the two records above. That the cursor
follows focus into a cross-origin frame is an inference no record shows; where it does not, going back costs some
unrecorded keys and still proves the place.

### The read back set off the next steal (A11-981)

With the fix above (worker 0.30.7) the backward graphic sweep of `:19027` listed 18 of 19 and ended
`browseModeNotEstablished`: the first graphic on the page, the navigation logo, was missing.

| source | items | `keysCancelled` | `place` |
| -- | -- | -- | -- |
| jobs `fj-20261224T101259Z-22935e` and `fj-20261224T101301Z-20d24b` | 18 | `count` 4, `pressedAgain` 3, `gaveUp` | `regained` 3, `steps` 57 |
| the model in `src/sweep-place.test.ts`, before the fix | 18 | the same | the same |
| the model, with the fix | 19, complete | `count` 2, `pressedAgain` 2 | `regained` 2, `steps` 20 |

Reading the second graphic brings the page to its top, and the page focuses its search field, between the first graphic
and the second. To prove its place the sweep read 10 items away and 9 back, 19 steps, which left the top and came back to
it, so the page took the focus again, until the key had used its four sends. That arriving at the top is what makes the
page take the focus is the reading that fits these records, not a measured fact: no record holds the scroll position.

**Fixed:** a path of one name is proof the second time when **the same element** took the focus both times. The first
read back proved, with a long run, that one step from that field is the last item read. So the same field and the same
announcement after one step is the same place, and the sweep never leaves the top. The focus read names the element
(`identity`, in `src/browse-mode-guard.ts`); tag and type are not enough, since two text inputs read the same. The name
covers the element's place in the document, so a field the page moved elsewhere is another one, and only a native or
editable field has one. With no identity, or another one, the whole read back is made as before. The first loss at an item is unchanged.

Not measured: it has not run on a real NVDA or on the real page.

## 5. A page moves the focus to a button or a link (A11-1080)

The read before a key answers `clear` for a button, so the sweep pressed on from wherever the page had put NVDA's cursor,
skipped what lay between, and said `complete: true` (5 of 7 form fields on the model in `src/sweep-place.test.ts`).

**The rule is NVDA's** (2026.3.2, `source/browseMode.py`, `event_gainFocus`): in browse mode a focus event on any element of
the document other than its root moves the browse cursor to it (`_set_selection(focusInfo, reason=FOCUS)`) and speaks it.
Whether it is a text field only decides focus mode. Quick navigation does not set the page's focus (`_set_selection` calls
`setFocus` only under `passThrough`), so the sweep's own keys are not mistaken for the page's.

**Fixed:**

- The focus read names the element wherever it stands (`element`), counts the document's `focusin` events (`focusEvents`)
  and says when the last one was (`focusedAt`). The guard compares each read with the one before: a higher count, or another
  element, is a move. The first read compared with is the check made before the sweep's first key.
- A move found by a `clear` read sends the sweep back to its place, as a field does. No blur, no Escape, no `keyBlocked` mark.
- **The last row is taken back**, since such a key is not cancelled: it may have read the neighbour of the button, or NVDA's
  words for the button may be the last said. It is kept when the same row was taken back once, is heard again, and the focus
  moved after its key was sent. A row is taken back at most three times, then the walk ends `placeLost`.
- A walk's last step has no next key to ask, so the focus is read for it at once: a "no next" or a last row heard after a
  move is not accepted.
- The press walk (`onItem`) takes no row back: its presses move the focus by our own hand.

Fields and cross-origin frames keep the path of sections 1 and 4.

**Known limits:**

- Focus moved and moved back inside a same-origin frame, or within one shadow root, between two reads is not seen.
- A row is wrongly kept if the page moves the focus twice running at the same item and the same wrong thing is heard: the
  page's time and the key's can be milliseconds apart in NVDA.

**Not measured:** the cursor rule is read from NVDA's source. No record of a real NVDA shows a button taking the cursor
mid-sweep, and this has not run on one. The tests drive a model (`src/focus-moved-mid-sweep.test.ts`) and, for the page-side
read and one sweep, a real Chromium.

## Not measured

No released worker holds the second attempt or the proof, so neither has run on a real NVDA. Unmeasured: how long
"Refreshed" takes on a large page; what a key with no key code does in guidepup on a box (read from its source only);
whether NVDA+F5 reaching a page in focus mode reloads Edge; how much a sweep waits on a real page, and so how much of
its time budget a smoothly scrolling page costs (`settleWaits` will say).

## After merge

**The Owner (Claude) runs the After-merge check** (the ticket's Decisions, "Owner (Claude, delegated by the chairman)",
2026-12-23): after the worker release that holds pull request #208, the Owner captures `:19027` and `:19002` twice each
on one test box by control's trial route and writes the result on A11-913. The worker does not run it.
