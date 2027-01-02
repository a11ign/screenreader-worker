# The worker's waits and marks (A11-1245)

Six small parts about capture speed and diagnosis, each as it stood on 2 January 2027. One section a part.

The box figures are of worker 0.56.0, which holds the mends. Its smoke on one box (job `fj-20270102T155836Z-247b4a`, 18100
and 18114, frozen) was judged against the last good gate (`fj-20261231T072124Z-2cdeb7`) and ended `CORRECTNESS: ok`.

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
| 18170 | not in that set | 15 (7.3 s), one capture on worker 0.56.0 |

"Before" is the plan's reading of the scored captures. "After" was counted again from `ownNvdaRecord` (steps of key and
kind `escape`) in jobs `fj-20270102T013034Z-37860c`, `013959Z-009853`, `014005Z-12ce7d`, `014018Z-2703ff`,
`014032Z-0a04da` and `041421Z-181e13`. 18170's row is counted the same way from job `fj-20270102T160739Z-1f73c0`.

Left, for two reasons. The Escapes that remain are those A11-1243 never holds: the probes' own and their restores. Holding
them would change what the page hears. And the wait after one cannot simply be cut: focuses came up to about 370 ms after
the key, and 18104's comes from a page timer, so no signal foretells it. 18167 has no capture since, so there is no figure
for it here. The 40% saving once asked of them was against guidepup, which the fleet no longer runs.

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

## 4. The memory of the worker's node process: read on a box, left

Each `rendererMemory` mark now also says `worker: { rssMb, heapUsedMb, heapTotalMb, externalMb, arrayBuffersMb }`, from
`process.memoryUsage()`. As known before that reading, from the `tracked` figures of the jobs above: on a box just started
(18100) node goes from about 50 MB to 230 MB by 20 s, to about 550 to 640 MB by 110 s, and then to about 1.3 GB between
110 s and 130 s, where the focus-context and focus-reveal probes and their reloads run. 18114 gives back about 290 to
400 MB over its long sweeps and takes it again at the end. So it rises in steps, and is not one thing held from the start.

### Read from the box (2 January 2027)

Worker 0.56.0 on `a11y-worker-6`, four captures. The largest of each figure in a capture's marks, in MB. The marks are
about 10 s apart, so a higher moment can fall between two.

| Page (in the order read) | `rssMb`, first to largest | `heapUsedMb` | `heapTotalMb` | `externalMb` | `arrayBuffersMb` |
|---|---|---|---|---|---|
| 18100, just after the deploy | 71 to 1381 | 1229 | 1321 | 11 | 7 |
| 18114, straight after | 1431 to 1873 | 1696 | 1785 | 17 | 10 |
| 18685, some minutes later | 155 to 1538 | 924 | 1056 | 12 | 8 |
| 18170, straight after | 1526 to 1531 | 922 | 1005 | 7 | 3 |

18100 and 18114 were captured frozen (the smoke), the other two not. `rssMb` is the same number as `node.exe` under
`tracked`, and there is one such process, so the reading is of the right one.

- **What holds the 1.3 to 1.5 GB: none of the other four.** On 18114, 81 s in, node holds 1421 MB with `heapTotalMb` 34,
  `heapUsedMb` 21, `externalMb` 5 and `arrayBuffersMb` 1. So about 1.4 GB stays resident outside what V8 and its buffers
  count, after the heap has been large.
- **What rises at the focus probes: the heap.** On 18100 `heapUsedMb` goes from 69 to 1110 between the marks at 101 s and
  111 s, where the focus-context probe ran. On 18114 `heapUsedMb` is 34 at 241 s, before that probe, and reaches
  1696 during it. On 18685 it goes from 156 to 924 MB at the same probe, and on 18170 from 116 to 922 MB as the
  focus-context probe ends and focus-reveal reloads. Smaller rises (400 to 620 MB) come during the sweeps and the walk too.
  `heapUsedMb` counts garbage not yet collected, so a rise is allocation, not proof that so much is held at once.
- **Looked for on the agents host, not found.** The capture path needs NVDA, which this Linux host has not, so only its page
  reads could be run: `documentTitle`, `focusedElementIdentity`, `resetFocusToDocumentStart`, `domCensus`,
  `readPageContent`, `formInputCensus`, `mediaCensus`, `collectFocusEventLog` (with no log installed) and
  `structuralCensus`, once each against 18100 and 18685 in a headless Chromium. The heap stayed at 9 to 12 MB, so no heap
  snapshot was taken: there was nothing large in it. Not run there: everything that talks to NVDA, and the dialog watch,
  the page timeline and the held page.

Left: no cause is named. The memory does not grow from capture to capture (A11-1095) and it was given back after a pause
there; here too a capture that started some minutes after the last began at 155 MB.

## 5. The page timeline ends before a long capture does: mended

`pageTimeline` may name a window of capture marks: see [A window](page-timeline-a11-1138.md#a-window).

On a box (job `fj-20270102T160733Z-0019a9`, 18685, `from: "pageState=sweep:formField"`, `to: "sweep=formField"`): the trace
was on for 7.9 s. The sweep's first key was sent 102 ms after it opened and its last 25 ms before it closed, by the
`sentAtEpochMs` of `ownNvdaRecord`. The record has 1,506 entries, `dropped` is empty (`entries` `{}`, `bytes` `{}`,
`lostFromEpochMs` `null`, `elementsNotWatched` `null` as for any window), `traceBufferPercent` is 1 and `error` is `null`.
The sweep that ran from 119 to 139 s in the worker 0.40.0 capture ran from 65 to 73 s in this one.

## 6. The `browseBufferFresh` mark claimed a new window: mended

The mark is made whenever no already-open window was navigated, so also after each reload of the walk and the probes. It
now says that: "no already-open window was navigated, so NVDA was not asked to rebuild its buffer". The event name is
unchanged.
