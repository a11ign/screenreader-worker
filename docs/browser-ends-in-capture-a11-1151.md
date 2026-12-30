# A11-1151: Edge's browser ends in the middle of a capture

A browser is **lost** when it ends or stops answering and this worker did not ask it to. It **crashed** when it ended with an
exception code.

## When it ends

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

**The exit code is not known yet, and no cause is stated as known.** What was tried: the six error lines in Grafana carry no
code, and the capture records carry none. Their `reader=none` says the entry came from the exit watcher, so the code was an
exception code, and no close by this worker had been asked for. Windows' own records of `msedge.exe` have not been read yet,
and no crash has been made on purpose: both are step 3 of this ticket. Whether the hang of 18170 and the crashes share a cause
is not known.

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
