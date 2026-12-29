# A focus left in a frame: the way back to browse mode (A11-1112)

After the dialog probe on 18182, NVDA's focus was the document of a frame, NVDA had no browse-mode buffer for it, and
the capture failed `browse-mode-not-proven`. Read on the boxes on 2026-12-29.

## Versions

- `@a11ign/screenreader-worker` 0.38.1, worker code `01bd33646d931c83` (trial core `a391f501606c`).
- NVDA 2026.3.2, Edge 156.0.4314.42, Windows build 26300.9711.
- Our add-on: `nvda-speech-stream` run 52333225670 (`ff2fd97a`), on `a11y-worker-11`. guidepup on `a11y-worker-12`.

## What each way did

Our reader, 18182, one capture each. The generated `frame.html` does not show the fault (see below).

| Way | Job | After the dialog probe |
|---|---|---|
| Leave the frame (`restoreTopDocumentFocus`, no key) | `fj-20261229T045845Z-3b095a` | NVDA in browse mode at the second ask. First line read: `graphic, U dot S. flag`, the page's |
| NVDA+Space on the frame's focus object | `fj-20261229T045850Z-26e5c5` | No speech for the key, no mode at three asks, `browse-mode-not-proven` |

The second way used a request field, `browseModeWayBack: "toggle"`, that 0.38.1 carried for this reading only. It is
removed again. So the order stays: the frame is left first.

## The proof

Every restore was proven and no capture failed.

| Page | Our reader | guidepup |
|---|---|---|
| `frame.html`, 3 captures | `fj-20261229T050831Z-19ec0e` | `fj-20261229T051310Z-2f33c7` |
| `tab-bar.html`, 3 captures | the same job | the same job |
| 18182, 3 captures | `-045845Z-3b095a`, `-050836Z-0f7747`, `-050848Z-144728` | `-051317Z-002cd7`, `-051329Z-2f0f93`, `-051342Z-228eb8` |

## The frozen-page smoke of 0.38.1

`fj-20261229T060721Z-00758e`, `a11y-worker-11`, 18100 and 18114 with `frozenPage`: both captures done, no
`reportFocus timed out`, no empty NVDA answer, and `a11ign-gate-report` against `fj-20261224T112912Z-1ac520` ends
`CORRECTNESS: ok` (`withStructure` 2 of 2). It ran after the captures above, not before the second box.

## Time where the walk reaches the browser's tab bar

A probe that leaves the keyboard outside the page is now brought back and proven before the capture goes on. The ticket's
Decision of 2026-12-29 accepts that time. It is read here from the traces of the captures above and of 0.37.4; no box was
run for it. `tab-bar.html`, three captures, from the end of `focusContext` to the end of its restore:

| Reader | 0.37.4 | 0.38.1 |
|---|---|---|
| guidepup | 2.2 to 2.8 s (`fj-20261229T035046Z-00a672`) | 6.5 to 7.6 s |
| ours | not captured | 7.2 s |

**Our reader, 7.2 s** (`ownNvdaRecord` has each key's time):

- About 5.0 s is a fixed wait. The first mode question is asked with the focus in the tab bar, where NVDA has no mode, and
  `settledMode` waits for one until `modeDocumentMs` (5000 ms) has passed: `src/own-nvda/session.ts:87`, waited at
  `:460-471`. Between the key before the restore (`nvda+t`) and its first key (`escape`) lie 6.4 s.
- About 1.4 s is the rest of that gap: bringing the page to the front, reading it, and the second question.
- About 0.8 s is the anchor: Escape, whose window is 400 ms, Ctrl+Home and the wait for quiet speech.

**The finding:** that 5 s wait should end on a signal, the focus event or the buffer's own state (filed through
`found-on-path.json`; this change does not touch it).
**Fixed** by A11-1116: that restore takes 1.9 to 2.0 s ([the figures](own-nvda-waits-a11-1116.md#the-boxes)).

**guidepup, 6.5 to 7.6 s:** the trace holds no time for each of its keys, so the restore cannot be split from it. Before,
the probe only anchored (Escape and Ctrl+Home, 2.2 to 2.8 s). The added 4 to 5 s are what the code adds there: bringing
the page to the front and NVDA+F5 with the wait for what NVDA says. That split is read from the code, not from a trace.

The dialog restore on the same page is the same as before: one ask, `anchorToTop`, about 3.9 s.

The bound that stands, our reader taking less than guidepup on the same page, holds on every page on 0.38.1:

| Page | Ours | guidepup |
|---|---|---|
| `tab-bar.html` | 71 to 74 s | 150 to 154 s |
| `frame.html` | 93 s | 177 to 185 s |
| 18182 | 238 to 243 s | 467 to 469 s |

Those are whole captures. In this one restore alone the fixed wait puts ours (7.2 s) level with guidepup (6.5 to 7.6 s).

## Why, in NVDA 2026.3.2's source

- `api.py` `setFocusObject` sets the focus object's `treeInterceptor` from what it finds at that moment, or to `None`.
- `NVDAObjects/__init__.py` `_get_treeInterceptor` keeps that answer for as long as the object is the focus, so a new
  focus event is what makes NVDA look again. Leaving the frame gives it one.
- `globalCommands.py` `script_toggleVirtualBufferPassThrough` acts on the focus or an ancestor that has a
  `treeInterceptorClass`. On the box it gave no mode here. Why was not traced.

The generated `frame.html`, with the frame focused before the page's `load` event, at it and 50 ms after it, was proven
in browse mode at the first ask on 0.37.4 with guidepup (`fj-20261229T035046Z-00a672`, `fj-20261229T040743Z-3748f0`).
The repository holds the `load` variant only; the other two were served for those runs.
18182 is the only box test of the fault.
