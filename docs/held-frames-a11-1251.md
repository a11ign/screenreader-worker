# One frame of a held page is one pass (A11-1251)

## The rule

For every held document (`frozenPage.holdTimers`):

> A frame callback asked for while the clock stands waits. The next frame of a move runs every frame callback that is
> due, in one real task, in the order asked, with one timestamp. What is asked for from then on waits for the next frame.

The same holds for the zero-delay run. Over 1,000 callbacks go on in a further real task, and the move's ceiling is
checked before each one.

A report to the worker for each callback is kept for a move's first 1,000; a pile past that reports once for each task.
On 18121 under a busy host (load 15), a report for each made moves of up to 18 s and the capture void, against about
0.3 s batched.

## Where Chromium does it

`third_party/blink/renderer/core`, on its main branch:

- `dom/frame_request_callback_collection.cc`, `FrameRequestCallbackCollection::ExecuteFrameCallbacks`: one frame swaps
  out the whole list and runs it in one pass, with one timestamp. A callback asked for from then on belongs to the next
  frame, and one cancelled by an earlier callback of the same frame is skipped.
- `page/page_animator.cc`, `PageAnimator::ServiceScriptedAnimations`, calls it once for each document and frame. While
  no frame is serviced, callbacks wait.

The held clock's difference from a browser: promises settle between two callbacks because each has a listener's turn of
one `MessagePort` message. The listeners are a fixed set of 1,000, as Chromium compares a new one with all before it.

## Which task keeps asking on 18121

Enter on the first button starts a React render loop that does not end. It runs in React's scheduler, in real
`MessageChannel` tasks, which the hold does not control, and each commit calls a profiler's `onRender` that calls
`requestAnimationFrame`. Until now each callback was a timer with a real task after it, so the page's tasks ran between
two callbacks and the pile grew faster than it was run.

## Measured

Headless Chromium on Linux, **no NVDA**: nothing here says what a reader reads. Base is main (`56cb6a8`).

18121, `node scripts/held-pages-check.ts http://192.168.1.108:18121/ --press <pause>` (Enter on the first button, then 7
Tabs):

| | pause 300 ms | pause 3 s |
|---|---|---|
| base | void `framesPiledUp`, 7 moves at their ceiling (about 5 s) | the same |
| this change | not void, moves of 320 to 858 ms | not void, moves of 392 to 2,740 ms |

The tree's hash is the same after every input in every run. This change's figures are two runs at each pause on a busy
host (load 15); the base's are one run each on a quieter one (load 9), and on that host this change's moves were 208 to
318 ms and 217 to 1,901 ms. The longer moves after longer pauses are React's own
tasks, which run in real time and ask for more frames.

18109, 18112, 18139 (`/home.html`) and 18173, the script without `--press`, 5 starts each: not void, one tree hash over
first loads and one over reloads. On 18109 the reload's hash differs from the first load's, the same at every start, as
in A11-1104.

## 18116: two trees over reloads, not mended

**Left as it is.** One node, `Video | Unable to play media.`, is in the accessibility tree or not. Headless Chromium on
Linux, **no NVDA**, 5 reloads in each complete run:

| code | reloads with the node / without, by run |
|---|---|
| main (`56cb6a8`) | 1 / 4, 1 / 4 |
| this change (frames only) | 1 / 4, 5 / 0 |
| with a wait for media loads added (tried, not kept) | 1 / 4, 5 / 0 |

(Which of the two hashes has the node is the same in every run: `4e9c9a286c55` has it.)

**The media wait does what it says, and is not enough.** With it, the clock did not move between `play()` and its
rejection. What still differs is the page time at which the page's player adds the `video`: 100 ms on a first load, 500
or 600 ms on three reloads. In the two reloads at 600 ms the page then hid the element (`display: none`); in the others it
did not. The player is made by loads that arrive in real time while the opening moves the clock, which waits for the
network only between slices of 100 ms.

**A scratch prototype, not kept,** also held the clock for loads under way, 8 loads of the page each:

| waited for | page time the `video` was added | loads with the node |
|---|---|---|
| scripts, fetch, XHR and media | 2 ms, every time | 8 of 8 |
| scripts and media | 3 to 300 ms | 8 of 8 |

So the cause is every load a page acts on, not media alone. A rule for it has to see the end of a response's body, which
wrapping `fetch` in the page does not, and changes when every held page runs its scripts. It is a design of its own.
