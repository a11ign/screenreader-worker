# The page is read as a person opens it (A11-1243)

The ticket names four faults of the capture. Checked on 1 January 2027 against main at 56cb6a8, 5,130 kept captures on the
agents host (3,021 by our own reader, 28 to 31 December) and the fetched jobs of the reports. The figures below are that
check's, made when the work was planned.

| Part | State | Change |
|---|---|---|
| 1. Settled while still being drawn | Open | Mended: the settle rule |
| 2. Escape before the read-through | Open | Mended: the Escape rule |
| 3. Quiet wait with no browse buffer | Gone (A11-973) | None |
| 4. Nothing typed on 18164 | Gone (A11-1122, in 0.39.6) | None |

## 1. The settle rule

`waitForPageToSettle` returned on the first two equal census reads 400 ms apart. It runs after `load`, and pages draw later
than that. One instrumented load of each page in a local Chromium:

| Page | `load` at | Elements added after it | Longest gap with no new element after `load` |
|---|---|---|---|
| 18140 | 1,463 ms | 281 to 822 at 1,894 ms, from a timer | 431 ms before the content (24 more came 2.1 s later) |
| 18662 | 2,736 ms | 1,357 to 1,463 at 2,842 ms, to 3,343 at 3,315 ms | 473 ms |
| 18112 | 1,721 ms | 2,224 to 3,707 to 9,722 (at 3,363 ms) to 9,873 | 1,009 ms |

In the kept captures 18140 settled with no heading in 118 settle marks and finished in 42 (18 tab stops at load against
115 at the walk); 18662 settled early in 7 of 74; 18112 in 88 of 149. The reloads use the same function.

The rule (`src/page-settle.ts`): the census and the page's tab-stop count have not changed for 1,500 ms, polled every
400 ms, at most 12 s. A failed read does not count as still. Text is not part of it: 18164 types for ever. The network is
not part of it: 18112 kept 27 requests in flight for as long as it was watched. No signal foretells a page's own timer
(18140's content comes from one, with no request in flight), so a time stands here. 1,500 ms is the longest measured gap,
1,009 ms, with half as much again for a box slower than this host.

18112 is a witness, not a promise: more of it may arrive as it is scrolled, and no rule is added for it. 18657 and 18135
also have more tab stops at the walk than at load, but not from this cause: the count right after the walk's reload is the
load's count again, so something later in the capture adds them.

Cost: a still page takes about 1.6 s to settle where it took 0.4 s, and most captures settle 3 to 6 times.

## 2. The Escape rule

NVDA 2026.3.2, `source/browseMode.py`, `script_disablePassThrough`: in browse mode Escape is sent on to the page
(`gesture.send()`); in a focus mode NVDA entered by itself, NVDA leaves it and the page hears nothing. So the worker's
housekeeping Escape was either needed and unheard, or not needed and heard. 18511 pauses every `<video>` on its `keyup`.

A housekeeping Escape is now held while our NVDA says it is in browse mode, marked `escapeHeld` with
`escapeHeldInBrowseMode: true`. `focus`, no mode, a mode that cannot be read and guidepup, which cannot say, press it.

| Where | Held in browse mode |
|---|---|
| The first anchor, and the recovery anchors | always |
| The sweeps, the check between probes and the Tab walk's start | unless a modal is open that the capture did not begin with: a probe's, closed as before |
| The probes' own Escapes and restores, and the configured pass | never |

A focus mode switched on by hand, and a focus on a role that takes Escape itself (ARIA menus), send the key on in focus
mode too. Nothing changes for them.

## 3. The quiet wait with no buffer: gone

In `fj-20261225T202923Z-0eba1c` (18164) and `fj-20261225T202845Z-146158` (18107) the wait began with
`browseBufferRefreshSkipped`, "NVDA is in no browse-mode or focus-mode document": NVDA's focus was outside the page, so
there was no buffer. A11-973 (7f4ef09, a4df5df, 25 December) asks for the document before the wait, makes NVDA take its
focus again, and fails the capture as `own-nvda-no-document` otherwise. Since then 3,021 waits had none with
`buffer: "none"`. Held by `src/document-focus.test.ts`.

## 4. Nothing typed on 18164: gone

Our reader took the page's typed-out text, heard 13 to 14 ms after NVDA+Tab, for NVDA's answer, which came at 25 to 26 ms
(`docs/live-text-a11-1122.md`). On the releases since, 14 of 14 kept captures of 18164 that ran the typing probe typed
(30 to 31 December), and 6 of 6 in A11-1122's own proof. Held by the page-speech and session tests.

## Shown on a box (2 January 2027)

Box `a11y-worker-8`, on a trial of `@a11ign/screenreader-worker` 0.50.0 (code `23f6b235a714a2eb`, capture protocol 72, core
`a087b1b7`, NVDA 2026.3.2, Edge 156.0.4314.42), our own reader. Put back on the manifest and read back at 02:14Z. 49 minutes
of box time from wake to read-back, 10 captures.

### Smoke

Job `fj-20270102T013034Z-37860c`, pages 18100 and 18114, frozen mode. Both `done`, no `reportFocus timed out` and no
`NVDA read ""`. `a11ign-gate-report` (screenreader-fleet 0.18.2) against the 0.46.0 gate, `fj-20261231T072124Z-2cdeb7`:

```text
captures                 2   baseline   129
failed                   0   baseline     1
withStructure            2   baseline   129
allSweepsSkipped         0   baseline     0
emptyWithStructure       0   baseline     0
dialogAtStart            1   baseline    14
walk endings         {"left-page":1,"cap":1}
baseline endings     {"left-page":72,"stalled":28,"cap":28,"none":1}
CORRECTNESS: ok
```

### The four pages

Pass 1: `fj-20270102T013959Z-009853` (18140, 18662, 18511) and `fj-20270102T014005Z-12ce7d` (18164). Pass 2:
`fj-20270102T014018Z-2703ff` and `fj-20270102T014032Z-0a04da`. All 8 are `done`. Each ran the focus, navigation, typing and
dialog probes; all but 18164 in frozen mode. Both passes of each page agree and pass, so no third was made.

| Page | Passes when | Read |
|---|---|---|
| 18140 | every settle is finished, and the walk has no more tab stops than the load | every `pageSettled` `34/101/67/4`; 115 at load and at the walk; no reload before the walk |
| 18662 | the same | every `pageSettled` `235/39/21/5`; 401 and 401; no reload before the walk |
| 18511 | `escapeHeld` at `firstAnchor`, and the video runs in the read-through | held in browse mode; the video's button says `Pause` (below) |
| 18164 | it types, and the quiet wait has a buffer | `typed: true` in both; `bufferQuiet.buffer` `ready` |

**18511's video now plays.** In each of the 22 kept captures by our reader of 30 and 31 December that read the video's
controls, the button said `Play`: the video was paused. In both captures here it says `Pause`, in the read-through and in the
Tab walk. **Its clock differs between two captures by about a second:** `Current Time` `0:08` and `0:09` in the read-through,
the progress bar `5 seconds of 24` in both, and `11 seconds` at its Tab stop in both. The dialog probe's own Escape, which
is never held, still pauses it afterwards.

18662's first anchor held its Escape under the older rule, for a dialog open at the start, so it is no reading of this one.

In one of 18511's two captures the first settle counted 336 tab stops and every later one 338 (the other capture: 338
throughout); two kept captures (28 and 30 December) also walked 336. Two stops arrive later than 1,500 ms of stillness or
not at all in some loads. The shape was the same, and the number was not raised.

18140 types nothing, as in all 14 earlier captures by our reader that ran the probe: the field it lands on is announced as
an `editable` combo box, and the probe looks for the word `edit`. That is no part of this change.

### What it costs

The settle waits of one capture, added up (median, our reader; before: the kept captures since 30 December):

| Page | Before | Now | Added |
|---|---|---|---|
| 18140 | 3.7 s | 13.8 s | 10.1 s |
| 18662 | 2.8 s | 6.8 s | 4.0 s |
| 18511 | 4.4 s | 11.0 s | 6.5 s |
| 18164 | 3.2 s | 11.1 s | 7.9 s |

The plan expected under 10 s; 18140 is 0.1 s over, with 5 settles of about 2.8 s each. The captures took 2.7 to 5.1 minutes.
