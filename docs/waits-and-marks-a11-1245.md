# The worker's waits and marks (A11-1245)

Six small parts about capture speed and diagnosis, each as it stood on 2 January 2027. One section a part.

## 1. The wait after an Escape: partly gone (A11-1243), the rest left

`STEP_BOUNDS.escapeMs` stays 400. A11-1243 stopped pressing the housekeeping Escapes that did nothing. Our reader, the
Escapes that wait, and the time from each to the next key (each counted at most 500 ms), two captures a page:

| Page | Before A11-1243 | After |
|---|---|---|
| 18100 | 27, 27 (12.5 s, 11.7 s) | 15, 15 (6.9 s, 7.3 s) |
| 18114 | 4, 4 (1.9 s, 2.0 s) | 1, 1 (0.5 s, 0.5 s) |
| 18140 | 25, 25 (12.1 s, 12.0 s) | 18, 18 (8.6 s, 8.6 s) |
| 18164 | 30, 30 (14.7 s, 14.8 s) | 23, 23 (11.4 s, 11.4 s) |
| 18511 | not in that set | 17, 17 (8.2 s, 8.1 s) |
| 18662 | not in that set | 3, 3 (1.5 s, 1.4 s) |

"Before" is the plan's reading of the scored captures. "After" was counted again from `ownNvdaRecord` (steps of key and
kind `escape`) in jobs `fj-20270102T013034Z-37860c`, `013959Z-009853`, `014005Z-12ce7d`, `014018Z-2703ff`,
`014032Z-0a04da` and `041421Z-181e13`.

Left, for two reasons. The Escapes that remain are those A11-1243 never holds: the probes' own and their restores. Holding
them would change what the page hears. And the wait after one cannot simply be cut: focuses came up to about 370 ms after
the key, and 18104's comes from a page timer, so no signal foretells it. 18167 and 18170 have no capture since, so there is
no figure for them here. The 40% saving once asked of them was against guidepup, which the fleet no longer runs.

## 2. A held page's clock in the scroll pass: left

A11-985 decided 2,000 ms before the pass and 1,000 ms after it. A scroll handler that waits for a timer or a frame runs
only in the second, when the page is back at the top. This was found by reading the code; no page was shown to lose
content, and held pages are for experiments only. A11-1264 has since made the clock wait for loads and kept both moves.
What would reopen it: a held capture that lacks content its unheld one has.

## 3. `blob:` and `data:` requests in the idle wait: mended

A request of either scheme, or an `about:` one, needs no network, and one can stay reported sent for ever: on 18139,
`new Worker(blobUrl).terminate()` leaves a `blob:` script that is never ended (`held-loads-a11-1264.md`). They are still
known, so their later events are matched, but never in flight. Only the idle waits of frozen-page mode change, and only by
being shorter. That such a request also held this wait is inferred from the same browser events, not measured. The held
clock's own load gate goes on counting `blob:` loads: it is another rule (A11-1264).

## 4. The memory of the worker's node process: a reading added, the cause not yet known

Each `rendererMemory` mark now also says `worker: { rssMb, heapUsedMb, heapTotalMb, externalMb, arrayBuffersMb }`, from
`process.memoryUsage()`. As known before that reading, from the `tracked` figures of the jobs above: on a box just started
(18100) node goes from about 50 MB to 230 MB by 20 s, to about 550 to 640 MB by 110 s, and then to about 1.3 GB between
110 s and 130 s, where the focus-context and focus-reveal probes and their reloads run. 18114 gives back about 290 to
400 MB over its long sweeps and takes it again at the end. So it rises in steps, and is not one thing held from the start.
Reading the new figures from a box is step 2 of the ticket's plan.

## 5. The page timeline ends before a long capture does: mended

`pageTimeline` may name a window of capture marks: see [A window](page-timeline-a11-1138.md#a-window).

## 6. The `browseBufferFresh` mark claimed a new window: mended

The mark is made whenever no already-open window was navigated, so also after each reload of the walk and the probes. It
now says that: "no already-open window was navigated, so NVDA was not asked to rebuild its buffer". The event name is
unchanged.
