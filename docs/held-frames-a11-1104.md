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

## Step 2: the seven pages on the boxes (2026-12-29)

Worker 0.38.0 (code `5f31903d26f3fc15`), on trial on `a11y-worker-6` to `-9` with our NVDA from run 52333225670, which
that release needs. A11-1005's request bodies, 50 steps, `holdTimers` on. One-box smoke first
(`fj-20261229T044113Z-103c96`, pages 18100 and 18114: both `done`, `a11ign-gate-report` `CORRECTNESS: ok`).

Each cell: the mark's `void`, then the seconds from the capture's start to its `done` mark. Every capture was `done`, had
a transcript and a Tab walk.

| page | guidepup | our NVDA |
|---|---|---|
| 18109 | not void, 332 s | **void `keptChanging`**, then not void, 206 s |
| 18112 | not void, 381 s | not void, 256 s |
| 18116 | not void, 419 s | not void, 272 s |
| 18121 | **void `ceiling`, twice** | **void `ceiling`, twice** |
| 18139 `/home.html` | not void, 398 s | not void, 278 s |
| 18166 | not void, 479 s | not void, 318 s |
| 18173 | not void, 317 s | not void, 187 s |

**12 of 14 page and reader pairs are read; 18121 is not, with either.** 18166 with guidepup fits the 720 s hard timeout.
Jobs: `fj-20261229T050048Z-125e6e` (guidepup), `fj-20261229T050052Z-32ac57` (ours), second tries
`fj-20261229T052842Z-116276` and `fj-20261229T052854Z-2c1295`. The boxes were put back on the manifest
(06:15:43Z drift record) and our NVDA taken off.

### 18109 with our NVDA

The first load had 1,442 unprompted changes (a carousel's `inert` and `aria-hidden`), over the limit of 1,000. The second
try had 231 and was not void. The count is not always the same there; nothing was changed for it.

### 18121

The Tab walk is read; the moves after a button has been pressed are not paid. Two things, found in headless Chromium on
Linux with no NVDA by clicking the page's buttons under the hold:

1. **The zero-delay run never ended.** The page spins on `performance.now()`, so the standing clock crept forward, new
   frame callbacks fell due inside that run, and every later move waited behind it (`why: "silent"`, no page time moved).
   **Fixed:** the run takes only what is due when it starts
   (`src/held-timers-cdp-frames.test.ts`, "a timer that is due again each time the clock creeps"). This fix is **not**
   in 0.38.0 and has not run on a box.
2. **Frame callbacks pile up while the clock stands. Not fixed.** After one click the page asks for about 380 animation
   frames per frame (1 before), from tasks of its own that the hold does not control (a profiler's `onRender`, then
   `requestAnimationFrame`, then `scheduler.postTask`). A browser runs them at every frame. The held clock runs them
   only in a move, so they wait: over 200,000 within 20 s, and the next move cannot run them inside its ceiling. With
   fix 1 the zero-delay run ends, but it is as long as the pile it finds, so the same page's moves are `slow` in one run
   and `silent` in another. So 18121 stays void. Holding such a page needs another rule for
   frame callbacks asked for while the clock stands, which changes what A11-985 holds still.

The ticket's Decision of 2026-12-29 closes A11-1104 with 18121 void, leaves that rule to a ticket of its own, and
until then has such a capture void as `framesPiledUp`, not `ceiling`: a move that reaches its ceiling in a document
with over 1,000 frame callbacks waiting when it starts or during it. It says where the pile was, not that nothing else
slowed the move. Locally 18121 then voids as `framesPiledUp` only
(headless Chromium, no NVDA). The boxes ran 0.38.0, which says `ceiling`.
