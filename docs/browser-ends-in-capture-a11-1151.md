# A11-1151: Edge's browser ends in the middle of a capture

A browser is **lost** when it ends or stops answering and this worker did not ask it to. It **crashed** when it ended with an
exception code.

## When it ends

A11-1183 added the reading of Edge's own dump and a mark for each step of the return; what it tried is in
[`edge-crash-after-walk-a11-1183.md`](edge-crash-after-walk-a11-1183.md).

Not while the capture closes it. In the six crashes the browser process ends during the page load that follows a Tab walk which
left the page:

1. `focusOrder` ends with `stop: "left-page"`: the walk went from the page into Edge's own controls.
2. The worker brings the page to the front and reads the tab-stop count. Both work, so the browser is alive.
3. It loads the page again. `keyboardReturn` says `by: null`, `reload.error: "CDP: the browser closed the connection"`.
4. Every later question fails (`CDP /json/list did not answer in 3 attempts`) and `rendererMemory` counts 0 Edge processes.
5. The capture went on, and was answered `200` / `done`.

The times are the box's clock (box 8's is about 13 s ahead of the control plane's). `keyboardReturn` and `end` are
milliseconds into the capture.

| Crash | Box, page | Job | Reader | Worker | `keyboardReturn` / end (ms) |
| -- | -- | -- | -- | -- | -- |
| 28 Dec 17:07:23 | 14, 18506 | `fj-20261228T165142Z-369c6f` | guidepup | 0.36.4 | 283671 / 295966 |
| 28 Dec 17:12:23 | 14, 18506 | `fj-20261228T165154Z-3af17a` | guidepup | 0.36.4 | 275928 / 288444 |
| 29 Dec 12:01:41 | 8, 18608 | `fj-20261229T085814Z-1418e9` p1 | guidepup | 0.38.3 | 176170 / 184262 |
| 29 Dec 14:32:01 | 9, 18511 | `fj-20261229T132613Z-32606a` | own | 0.38.3 | 182734 / 195711 |
| 29 Dec 14:49:22 | 9, 18511 | `fj-20261229T132944Z-273e4f` | guidepup | 0.38.3 | 359201 / 371834 |
| 30 Dec 03:14:26 | 11, 18506 | `fj-20261229T235533Z-109916` p1 | guidepup | 0.39.12 | 282571 / 296676 |
| none: a hang (29 Dec) | 9, 18170 | `fj-20261229T203045Z-16b86e` p1 | own | 0.39.10 | 206901 / 581607 |

**The seventh record is a hang, not a crash.** It starts the same way and ends with the same `/json/list` text, but the load
failed with `no Page.loadEventFired within 30000ms`, 8 Edge processes are counted to the end, and the window's title as NVDA
spoke it ended with `(Not Responding)`. All 12 controls were left unpressed and it was answered `200` / `done`.

## What each record lost

**All seven lost words.** The read-through, the structure and the Tab walk came before the loss and are whole. What comes after
it is missing. Each is compared with a whole capture of the same page:

| Record | Compared with | Missing |
| -- | -- | -- |
| 18506, `369c6f` | `109916` p2 (worker 0.39.12) | 2 state changes, 1 form change, `routeChange`, `focusContext`, `focusReveal`; the request did not ask for the dialog or typing probes |
| 18506, `3af17a` | `109916` p2 (worker 0.39.12) | the same as `369c6f` |
| 18506, `109916` p1 | `109916` p2 and p3 | 2 state changes, 1 form change and the five fields (`routeChange`, `dialogEscape`, `typedFeedback`, `focusContext`, `focusReveal`); transcript (142 lines) and structure are the same |
| 18608, `1418e9` p1 | `1418e9` p2 | 1 form change and the five fields |
| 18511, `32606a` (own) | `fj-20261229T132757Z-17e6bf` (own, 0.38.3) | 2 state changes, 1 form change and the five fields |
| 18511, `273e4f` (guidepup) | `17e6bf` (own reader: no whole guidepup capture of the same request was found) | it has no state change, no form change and none of the five fields; `fj-20261229T200435Z-073526` (guidepup, 0.39.10) holds 2 state changes |
| 18170, `16b86e` | `fj-20261229T203033Z-048ceb` (own, 0.39.10, same request) | 7 state changes; the request asked for none of the five fields |

Do not use these seven records for state changes, form changes, the route change, or the dialog, typing and focus probes. None
of them was taken again for this ticket.

The captures Foresay is scored against (the development rounds and exams 4 to 8) were searched by the ticket's owner for that
text and none was found, but older workers may not write it, so the search does not show that none of them lost words.

## The exit code and the cause

**The exit code is missing, and no cause is stated as known.** What was tried:

- **The records.** The six error lines in Grafana carry no code, and the capture records carry none. Their `reader=none` says
  the entry came from the exit watcher, so the code was an exception code, and no close by this worker had been asked for.
- **What Windows kept**, read on 30 December at 07:13Z from boxes 8, 9, 11 and 14 (`pnpm run fleet:logs`): the `Application`
  log's events 1000 and 1001 of the last 14 days that name `msedge.exe`, and the `msedge.exe` folders under `ReportArchive` and
  `ReportQueue`. There is nothing for any of the six, and nothing for the hang of 18170. Boxes 8 and 9 hold no such event.
  Box 11 holds one of 20 December and box 14 one of 17 December, both before the first of the six and both with no exception
  code and no module. No box holds a report folder. Edge has its own crash handler, which can end it before Windows records
  anything; whether it did here is not known.
- **The worker's log** on those four boxes holds no line that names a crash, a closed connection or `/json/list`.
- **A crash on purpose.** Nothing known forces it, so the pages were captured again and none crashed (below).

Whether the hang of 18170 and the crashes share a cause is not known.

## The captures made for it

12 captures on box 11 on 30 December, 07:22Z to 08:52Z, with worker 0.41.0, Edge 156.0.4314.42 and NVDA 2026.3.2, all answered
`200` / `done` with no earlier attempt:

| Pages | Captures | Jobs |
| -- | -- | -- |
| 18100, 18114 (smoke, frozen mode) | 1 each | `fj-20261230T072244Z-34c782` |
| 18511, 18506 (guidepup) | 5 each | `fj-20261230T073716Z-1b9427`, `fj-20261230T073721Z-23ec95`, `fj-20261230T080722Z-37a5b5`, `fj-20261230T080728Z-20778f`, `fj-20261230T083718Z-2baf45` |

All 10 captures of 18511 and 18506 passed the step where the six lost the browser: the Tab walk left the page
(`stop: "left-page"`) and the load after it succeeded. Grafana got no `browser-crashed` line from 06:53Z to 08:53Z. So the retake
has not been seen after a real Edge crash on a box: only the tests hold it.

The next `browser-crashed` line from a box on worker 0.41.0 or later says `exit=` and `during=`. A follow-up ticket reads it.

## How often

It is rare. Of 550 captures that took the keyboard back on 28 December in A11-1050's local records none lost the browser there;
in 45 later jobs 2 of 323 did, both page 18511 on 0.38.3. Those jobs were not picked at random. Both figures are the plan's.

## The rule

**A capture whose browser is lost is never answered as a capture.** It fails as `browser-lost`, which the worker takes again
once, on a new browser, when the retry fits in the time left (and at most 3 recoveries in a row). It holds for every page and
for any exit code, 0 included.

- Before the answer, the worker asks whether this capture's browser process has ended and, if not, whether `/json/list` still
  answers (3 tries of 15 s). Probes catch their own errors, so only this check guarantees it.
- A load that loses the browser stops the capture there, so no more keys are pressed.
- A browser the worker itself ended (the memory guard) is not judged.

A `browser-crashed` entry says `exitCode` (8 hex digits, or `null` where the process had not ended by itself, as for a hang)
and `during` (`waiting`, `capture` or `closing`). Which exits count as a crash did not change: nothing shows one of ours read as
a crash.
