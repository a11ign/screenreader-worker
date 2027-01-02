# The only item under the caret, a hidden modal, and eight parts that needed no code (A11-1250)

A11-1250 lists ten requests that earlier workers made outside their own tickets. Two needed code. "The 128" below are the
captures by our own reader in `announcement-emulator`,
`middleware/results/frozen-pages-1920x1080-nvda-2026-3-2/fleet-records.tar.gz` (worker 0.45.0, 30 December). They predate this
change.

## The ten parts

| # | Part | State | Evidence |
|---|---|---|---|
| 1 | `keyBlocked` sweep misses items; `placeLost` has no words | Gone before this change | `src/sweep-place.test.ts` (A11-918, A11-980); words in `a11ign` `packages/evidence/src/conformance.ts` |
| 2 | Focus moved to a button or link in mid-sweep | Gone before this change | `src/focus-moved-mid-sweep.test.ts` (A11-1080). Not seen on a real NVDA |
| 3 | Every sweep finds nothing on a page with one link in main | Mended here, and wider than the title | below |
| 4 | Form-field sweep overruns the clock on 18141 and 18144 | Gone before this change | in the 128 its form-field sweep takes 6.3 to 7.7 s (it was 109 s), and no sweep of the 128 overran or ended on `deadline` |
| 5 | `dialogEvents` null after a route-change link; `focusReveal` past its deadline | Gone before this change | `src/dialog-watch-route-change-chromium.test.ts` (A11-903); `dialogEvents` is a list in all 128; `probeFocusReveal` marks `skipped: "deadline"` |
| 6 | An emoji becomes two U+FFFD | Gone on our reader | 16 of the 128 hold characters outside the Basic Multilingual Plane; none holds U+FFFD or a lone surrogate. guidepup's reader was not checked |
| 7 | The capture's Escape closes a non-modal banner; a hidden drawer counts as an open modal | Escape: gone (A11-1243, #310). Visibility rule: mended here | below |
| 8 | What the Escape probe holds of a page that talks by itself | Decided, our reader already does it | below |
| 9 | What NVDA said between the Tab and NVDA+Tab | Already recorded | below |
| 10 | One-box look at `page-never-answered` | Done by A11-1121 | `docs/page-never-answered-a11-1120.md`, "The look on one box" |

## Part 3: quick navigation cannot reach the element the caret is in

NVDA 2026.3.2, `nvdaHelper/vbufBase/storage.cpp`, `findNodeByAttributes`: a search back skips a match that contains the caret
or starts at it, and a search forward starts at the next node. A walk that found nothing where the census says the page may
hold the type is therefore asked again from the top (`forwardWalkAfter`). A11-819 did this for headings, links and graphics.
Now also:

- the form-field sweep, when the census counts a form field or anything tabbable (quick-nav `F` reaches buttons too). Seen on
  18171: the page ends in its only field and the list was empty and complete.
- the landmark sweep, which starts where the heading sweep left the caret.

A page that is ONE element holds the caret at the top and at the end, so no walk reaches it. For a heading, link or graphic
that the census counts, and only when every walk ran out, the worker reads the top line (NVDA+Up). A comma-separated part that
is the type's own word makes the line the row, and the `sweep` mark says `head: "line"`. Its words stand in another order
than quick navigation's: "same page, link, Privacy". A line that cannot be read ends the list incomplete.

**Cost.** A page with no such element that NVDA can step to, where the census counts one, now takes one more walk from the top:
for example a page with links but no form field or button, or a page whose only landmark is a `<main>` around all of it. Its time is
given under "Shown on a box". Its anchors go through the sweep's own Escape hold (A11-1243), so with our reader in browse
mode and no probe modal open they send no Escape; guidepup cannot say its mode and sends it, as on every walk from the top.

**Left.** A `<main>` that wraps the whole page is still not listed: its line does not name it. A page that is nothing but one
form field, or one list or frame holding the caret at the top, is not read either: no record shows such a page, and the census
has no count to trust for them.

## Part 7: a hidden modal is not an open one

`checkVisibility()` without options does not look at `visibility: hidden`, so a closed drawer
(`role="dialog" aria-modal="true"`) counted as the open modal. `findOpenModal` now asks with `visibilityProperty`. A native
`:modal` dialog counts as before. The dialog watch (`dialogEvents`) now asks the same way, so a drawer shown later is
recorded as `opened`. A consent modal that is still `visibility: hidden` at the first read is likewise not counted as open at
the start, so only the browse-mode rule below holds its Escape. The banner that drawer used to protect by accident is covered by A11-1243: no housekeeping
Escape while NVDA is in browse mode.

## Part 8: the Escape probe holds what answers the Escape

`announced` is read as the effect of the key, so what a page says by itself on a timer is not part of it. `answerOf`
(`src/page-speech.ts`, A11-1122) is that rule, and A11-1133 reads the log again while an answer is unsettled. guidepup logs
everything that is said and is off the fleet: do not compare this field across the two readers.

## Part 9: where the speech at a Tab stop is

The `ownNvdaRecord` mark's `steps` has one step for the `tab` key and one for `nvda+tab`, each with its `utterances`. In the
128: 13,250 Tab steps, 13,182 with speech at the Tab itself. No new field.

## Shown on a box (2 January 2027)

Box `a11y-worker-8`, on a trial of `@a11ign/screenreader-worker` 0.52.0 (code `d4cbdef8be3f994e`, capture protocol 74, core
`e4e7b401`), our own reader. 5 captures. Woken and deployed from 08:42Z, put back on the manifest and read back at 09:05Z
(about 24 minutes of the 45 allowed).

### Smoke

Job `fj-20270102T084630Z-1267a5`, pages 18100 and 18114, frozen mode. Both `done`, no `reportFocus timed out` and no
`NVDA read ""`. `a11ign-gate-report` (screenreader-fleet 0.18.2) against the 0.46.0 gate, `fj-20261231T072124Z-2cdeb7`:

```text
captures                 2   baseline   129
failed                   0   baseline     1
withStructure            2   baseline   129
allSweepsSkipped         0   baseline     0
emptyWithStructure       0   baseline     0
dialogAtStart            0   baseline    14
walk endings         {"left-page":1,"cap":1}
baseline endings     {"left-page":72,"stalled":28,"cap":28,"none":1}
CORRECTNESS: ok
```

**18114 no longer reports a dialog at the start.** The 0.46.0 gate and A11-1243's smoke on 0.50.0 both said `open: true`,
"Item added to your cart". Loaded in a Chromium on the agents host, that element is `visibility: hidden` and above the top of
the window (y -66): the closed drawer of part 7, on a scored page. Its 361 transcript lines are as many as on 0.50.0.

### The three pages

| Page | Job | Passes when | Read |
|---|---|---|---|
| 18171 (frozen) | `fj-20270102T085559Z-1d0dc8` | `structure.formFields` holds the search field | `["section, edit"]`, the page's only field; `forward: "fromTop"` |
| `one-link.html` | `fj-20270102T085605Z-16d18e` | the capture is done, and `structure.links` has one row | done; `["same page, link, Privacy"]`, `head: "line"` |
| `banner-hidden-drawer.html` | `fj-20270102T085605Z-16d18e` | `dialogAtStart.open` is `false`, the banner is in the read-through, `focusReveal` was asked | `false`; `We use cookies.`, `button, Accept cookies`; `asked: true` |

The two generated pages were served from the agents host on port 8835, not in frozen mode.

**What each row was held against.** 18171's list was empty in both scored captures on 0.45.0, and 18114 said a dialog was open
at the start on 0.46.0 and 0.50.0. The one-link and banner pages were not captured on the code before the change, so their
rows show what 0.52.0 reads, not a difference measured on a box.

**What the banner page also shows, and this change does not mend.** Its heading and link are in no list: the read-through is
the banner's two lines, `headings`, `links` and `landmarks` are empty with `complete: true`, and the census counts one of
each. The page focuses a button inside a `role="dialog"` on load, and NVDA 2026.3.2 makes a dialog a browse-mode document of
its own (`NVDAObjects/IAccessible/ia2Web.py`, the `ROLE_SYSTEM_DIALOG` overlay classes; `browseMode.py`,
`APPLICATION_ROLES`), so quick navigation stays inside the banner while the focus is there. Open: what such a list should
say is filed on its own.

**The extra walk's cost**, from these captures' `sweep` marks: each walk from the top that found nothing took 2.7 to 4.5 s
(both directions).

18171's scored capture lacks its search field until the scored pages are captured again.
