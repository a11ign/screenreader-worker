# Page 18164 hidden under our NVDA on a held page (A11-990)

**The cause is not known, and the fault was not reproduced.** The ticket closes on the recording alone, by its decision of
2026-12-26: no fix is guessed. This note holds what was seen.

## The failure

2026-12-26, a11y-worker-10, worker 0.30.20, our NVDA, `frozenPage.holdTimers`: 4 of 4 attempts on 18164 failed with
`own-nvda-no-document` (`fj-20261226T073626Z-3202ff`, `fj-20261226T074904Z-26a034`, each with one retry inside). The page
reported itself hidden each time, before and after it was brought to the front.

## It did not come back

Box 10, 2026-12-26, our NVDA on 18164. 11 captures, all read on the first attempt with a document.

| Captures | Worker | Clock | Jobs (`fj-20261226T…`) |
| --- | --- | --- | --- |
| 1 | 0.30.19 | on | `081415Z-3d2384` |
| 1 | 0.30.20 | off | `082419Z-03d20e` |
| 5 in a row | 0.30.20 | on | `082420Z-274ac2`, `083144Z-3db06d`, `083641Z-17fb4b`, `083642Z-38c97f`, `083646Z-0aa3a7` |
| 3, each just after 18114, no deploy between | 0.30.20 | on | `084814Z-0e8c16`, `085717Z-1a65b4`, `085720Z-2c7c02` (18114: `084812Z-22be95`, `085715Z-39782a`, `085718Z-38ceaa`) |
| 1, after four jobs over 18100 and 18114 (guidepup and ours, clock off then on) | 0.30.20 | on | `091222Z-11e16d` (before it: `091215Z-3a5cbc`, `091217Z-1d7da0`, `091219Z-024ced`, `091220Z-309764`) |

The last two rows follow the ticket's decision to repeat the order of captures, not only the page. With no failure on
0.30.20, the same order was not run on 0.30.19. Neither 0.30.20 nor A11-988's change is cleared by this.

## A lead, not a cause: the browser's process count

The first `rendererMemory` mark of each capture, about 10 s in:

- the two failed captures: 8 Edge processes, the largest a browser process of about 146 MB;
- all 11 captures above: 10 processes, the largest a GPU process of 186 to 195 MB;
- guidepup's capture of 18164 between the two failed jobs (`073628Z-1f6016`): 8 processes, and it read the page.

The captures of 18114 above had 9. The 8-process state did not recur on 18164, so whether it hides the page is not tested.

## What the worker records now

- `timersHeld.documents[].visibility`: each change of the page's visibility with the time, and `markedAtEpochMs`.
- `noDocument`, at the failure: what the page says then, the number of browser processes and the largest, the foreground
  window and every visible top-level window.

A capture by our NVDA that ends in `own-nvda-no-document`, or whose page is hidden, counts against our reader in A11-986's
comparison. The first such capture is kept with its recording and opens a ticket naming A11-990.

The window script runs only on Windows and no box has run it yet: a box runs only published releases.

## Box 10

Trials of 0.30.19 and then 0.30.20 with our NVDA. Put back afterwards: deployed with no trial, our NVDA removed, drift
recorded. A guidepup capture of 18106 then read (`fj-20261226T100007Z-01726f`), and `fleet:status` showed the fleet on the
manifest with no lease on box 10.
