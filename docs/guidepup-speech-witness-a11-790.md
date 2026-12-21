# Does guidepup lose or split NVDA speech? A witness check on eight pages (A11-790)

**Verdict: guidepup matches NVDA within 99.9% of the utterances the record stores on these pages**
(1585 of 1587 read-through utterances, 10 captures). Another 129 NVDA utterances (7.5% of all) are not in the transcript because the worker deliberately skips them. **None of the remaining Foresay misses on the eight pages is explained by a capture loss** (0 of 48, table below). guidepup paths 1, 2 and 5 left no trace here. Path 4 (first utterance only) cannot show in the read-through, because NVDA spoke once per step there. The record cannot show it for the Tab walk either (see the limits). Nothing here changes a pin.

## What was done

NVDA's own log, at DEBUG, was the witness: it records every utterance as `Speaking [...]` and every key as `Input:`. Two ready boxes (a11y-worker-15 and a11y-worker-16) were held through the lease ledger for 41 minutes. Each ran four jobs, one capture per page, with the body of the newest normal job (`fj-20261220T201008Z-362e5a`) and the same worker code. 18118 and 18181 were captured on both boxes. Every capture finished (10 of 10). Both boxes were then put back to their original `nvda.ini` (SHA-256 matched), rebooted, and read back `ready` with no `IO` lines in the log. No lease is held.

Setup finding: the worker's `A11Y_NVDA_LOG_LEVEL` writes `[general] logLevel`, which NVDA 2026.1.1 ignores. NVDA reads `loggingLevel`, and the boxes' original value was `OFF`. A throwaway play set `loggingLevel = DEBUG`, and the worker was rebooted to make NVDA read it. `src/nvda-logging.ts` also lacks `IO` in its list of levels (follow-up 1).

## Method

Each capture's window of the log (the log is UTC) was cut by the job's start and finish times. A step is an `Input:` line and the speech after it. The read-through steps (`downArrow`) were aligned in order with the record's `transcript`, after normalising the worker's spoken forms ("&" to "and", "." to "dot", case). Every NVDA utterance was then put in one class.

## Read-through, per page (one NVDA utterance per step in every case)

| page | box | NVDA utterances | matched | worker did not keep | dropped | split | late | extra in record | silent steps |
|---|---|---|---|---|---|---|---|---|---|
| 18135 | 15 | 263 | 204 | 59 | 0 | 0 | 0 | 1 | 0 |
| 18103 | 15 | 115 | 112 | 3 | 0 | 0 | 0 | 1 | 0 |
| 18117 | 15 | 324 | 317 | 7 | 0 | 0 | 0 | 1 | 0 |
| 18118 | 15 | 4 | 1 | 3 | 0 | 0 | 0 | 1 | 0 |
| 18118 | 16 | 4 | 1 | 3 | 0 | 0 | 0 | 1 | 0 |
| 18182 | 16 | 299 | 278 | 21 | 0 | 0 | 0 | 2 | 9 |
| 18174 | 16 | 487 | 466 | 21 | 0 | 0 | 0 | 1 | 0 |
| 18501 | 16 | 124 | 120 | 4 | 0 | 0 | 0 | 1 | 0 |
| 18181 | 15 | 48 | 43 | 4 | 1 (see 3) | 0 | 0 | 4 | 5 |
| 18181 | 16 | 48 | 43 | 4 | 1 (see 3) | 0 | 0 | 4 | 5 |
| **total** | | **1716** | **1585** | **129** | **2** | **0** | **0** | **17** | **19** |

"Extra in record" is a transcript entry with no NVDA step: one per capture (the anchoring line), and 3 more on 18181, 1 more on 18182. "Worker did not keep" is `phraseAction` in `src/capture-pure.ts`: it skips a phrase equal to the previous one, and a long phrase it has already kept. 18135 has 59 because of its repeated "check box, not checked" rows. 18118 is almost silent in the read-through (4 steps, one phrase said four times).

X = 1585 / (1716 - 129) = 99.9%. Counting the worker's own skips as misses it would be 92.4%, but that is the worker's rule, and the record is meant to hold it that way. For first utterances alone the figure is the same, because every read-through step has exactly one utterance.

Interrupted speech (path 3): no read-through utterance was cut by the next key within 100 ms (0 of 1716).

## Cause

- Path 1 (late speech discarded): 0 late utterances found in the read-through.
- Path 2 (1 s debounce): cannot occur in the worker's `initial` mode, and the data does not contradict that. No split utterance was found.
- Path 4 (`initial` stops at the first utterance): no read-through step had a second utterance, so it cost nothing there. It may matter elsewhere (below).
- Path 5 (two messages in one socket chunk): no read-through step lost its first utterance, so it was not seen.

## Examples

1. 18135, read-through steps 15 to 36: NVDA said "check box, not checked" on every third step. The transcript has it once. Class: worker did not keep (not guidepup).
2. 18135, Tab walk, key `tab`, NVDA spoke three utterances in one step: "main landmark", "search landmark", "Search OpenCourseWare, edit, ...". The record's focus order keeps only the control ("Search Open Course Ware, edit, focused, ..."). This repeats on 18117 ("list", "search landmark", "Search for:, edit, ..."). Class: cannot tell whether guidepup or the worker dropped the first two (path 4 is the candidate).
3. 18181 (both boxes), read-through step 27: NVDA said "column 2, ←". The record has no entry for it. Class: dropped, cause unknown, probably the glyph. 1 of 48 per capture.
4. 18182: the witness capture differs from the baseline in five lists. The difference is a calendar's "current" day marker (22 December against 17 December). It is the date, not the logging, and not a loss.
5. 18118, read-through: NVDA said one phrase four times. The transcript has two entries. Class: worker did not keep.

## What DEBUG moved

Each witness capture was compared, list by list, with the baseline's two passes of the page (`fleet job diff` only compares passes inside one job). Seven pages had no list that differed by more than the baseline's own pass-to-pass difference (which was 0). 18182 differed by the calendar date above. 18501 has no baseline of the same body and code, so nothing is concluded for it.

## Remaining Foresay misses (A11-781 reading, 160.0.8195.19, 48 distinct rows)

Foresay was scored on older records, so rows were matched by page and text. A miss counts as explained only if NVDA's log has the Foresay words and the fleet's text lacks them.

| page | misses | explained by a capture loss | not explained (NVDA said the fleet's words) | cannot tell |
|---|---|---|---|---|
| 18135 | 23 | 0 | 23 | 0 |
| 18117 | 6 | 0 | 6 | 0 |
| 18103 | 4 | 0 | 4 | 0 |
| 18118 | 4 | 0 | 4 | 0 |
| 18174 | 3 | 0 | 3 | 0 |
| 18181 | 3 | 0 | 3 | 0 |
| 18182 | 3 | 0 | 3 | 0 |
| 18501 | 2 | 0 | 1 | 1 |

## Limits

- The record has no raw `spokenPhraseLog` and no time per step. Only the read-through can be compared one to one. The sweeps, the Tab walk and the probes are stored as distilled lists, so for them 81 steps with more than one NVDA utterance (31 `NVDA+f5`, 28 `tab`, 12 `enter`) are "cannot tell". Some multi-utterance steps at a window edge belong to the browser's own announcements, not to the page.
- One capture for six pages, two for 18118 and 18181. No capture lost its NVDA witness (one NVDA process held each box's whole run).
- The check ran on `capture-host`'s frozen copies, with the frozen clock.

## Follow-ups

1. `src/nvda-logging.ts` should write `loggingLevel` and accept `IO`.
2. Record `spokenPhraseLog` per step in the capture's diagnostics, so the Tab walk can be judged (path 4).
