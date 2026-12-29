# A held page's move no longer waits on a frame that cannot answer (A11-1104)

## Causes

With `frozenPage.holdTimers`, 18109, 18112, 18116, 18121, 18139 and 18173 were void or failed for both readers on every
attempt (A11-1005, worker 0.30.21). The fault was in the worker's page clock, not in a reader:

| cause | pages | rule now |
|---|---|---|
| A child frame Chromium does not render gets no animation frame, and its timers are slowed, so the 100 ms guard of a slice took up to about 0.9 s and a 1 s move did not end within its ceiling. | 18109, 18121, 18139, 18173 | No frame within the guard, counted through a `MessageChannel`: later slices wait for one real task, until the frame asked for arrives. |
| A sandboxed frame without `allow-scripts` can be evaluated in but never calls back. | 18116 | A listener on a new `EventTarget` that a dispatch does not reach: the clock is set forward and the move answers. |
| The change watch of a reloaded document started at its `load`, so what its preparation caused was `unprompted`; and `keptChanging` was judged on the sum over documents. | 18112 | A preparation starts the watch again; each document is judged by itself. |
| One long task of the page's own took about as long as the 2 s input ceiling. | 18112 | The ceiling is 5 s. |

A held key call is given at least 17 s by `withTimeout`, because with a 5 s ceiling a move can outlast the 6 s such a
call is otherwise given.

## Step 1: the six pages locally (2026-12-29)

Headless Chromium on Linux, **no NVDA**: nothing here says what a reader reads. Base is `4ec49e8`.

One start each, an opening and 12 Tabs, each Tab's move paid:

| page | base | with the change | Tab, base | Tab, changed |
|---|---|---|---|---|
| 18109 | void, `ceiling` | not void | 2,505–2,515 ms | 166–188 ms |
| 18112 | not void | not void | 179–678 ms | 180–656 ms |
| 18116 | void, `ceiling` | not void | 2,505–2,518 ms | 176–186 ms |
| 18121 | void, `ceiling` (opening) | not void | 179–226 ms | 181–186 ms |
| 18139 `/home.html` | void, `ceiling` | not void | 2,521–2,557 ms | 182–234 ms |
| 18173 | void, `ceiling` | not void | 2,504–2,515 ms | 164–186 ms |

18112 was not void on the base here: its faults showed on the boxes, and step 2 is its check.

`node scripts/held-pages-check.ts` with the change, five starts of each page, each loaded and reloaded: **`void false` on
all 30 starts.** One tree hash over all first loads and one over all reloads on 18109, 18112, 18121, 18139 and 18173
(on 18109 the reload's hash differs from the first load's, the same at every start). **18116 gave two hashes over its
reloads** (starts 1–2 and 3–5), so the script exits 1 there. That is reported, not fixed here.

18166 was not slow locally, so whether guidepup now reads it within the hard timeout is step 2's to show.
