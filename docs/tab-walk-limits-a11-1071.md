# What ends a Tab walk by the clock (A11-1071)

## What the failed walks showed

Read on 2026-12-27 from job `fj-20261227T204431Z-26c08d` (guidepup, worker 0.30.7) while it ran, nine `focus-walk-deadline` captures:

- **The capture's deadline plus 45 s ended all nine, never the walk's own 200 s.** Each `focusWalkFault` mark is at 481 to 487 s of the
  capture, and the longest of these walks had run 151 s.
- **The walks were not slow**: 0.82 to 1.01 s a stop, against a median of 0.83 s (p90 about 0.89) for walks that succeeded.
- **They started late**, at 331 to 384 s, because the read-through alone ended at 191 to 278 s.

## Where the time of a stop goes

- Guidepup: about 0.83 s a stop. Our own NVDA: about 0.46 s (job `fj-20261227T161942Z-288b12`, five captures). The page's part is the same
  code on both, so most of the difference is guidepup's two key round trips (Tab, then report focus).
- The scroll wait is about 0.13 s: it asks for 100 ms without movement, which is a signal and not a fixed sleep, so it stays. On page
  20101, 28 of 66 waits ran to their 1 s cap and the pace was 1.35 s, the slowest read.
- The longest gap between two presses in the late walks read was 2.3 s.

## The limits

| What | Value |
| --- | --- |
| One Tab press (`STOP_LIMIT_MS`) | 30 s |
| A full walk, 150 stops at 1.5 s (`FULL_WALK_MS`) | 225 s |
| The walk's limit (`walkLimitAt`) | the earliest of: the later of its start and the capture's deadline, plus 225 s; the deadline plus 240 s; 10 s before the attempt is abandoned |
| The worker's hard timeout | 720 s = 50 start-up + 420 budget + 225 walk + 25 to close |
| The longest answer, with up to 60 s of desktop preparation before it | 780 s |

With the worst start-up the limit falls at 710 s, 10 s before the hard timeout; one press took at most 2.3 s. The latest start read was
384 s of the 420 s budget, so no walk read on 2026-12-27 is cut by it. The third bound matters for a local retry, which has only what the
first attempt left of the 720 s, and after a login wait, which moves the deadline.

A client of the worker has to wait longer than 780 s. These are ceilings: a capture that succeeded before ends at the same time.
The press step still stops at the capture's deadline plus 45 s, so a page whose walk ran past that has no presses, and says it ran out of
time.
