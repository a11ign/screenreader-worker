# A box's first capture of a job read the taskbar (A11-801)

Exam 5 (job `fj-20261221T163448Z-2f909f`, worker 0.23.11, code `d27e9c0806f878a2`) lost 8 pages because pass 2 recorded the window title `Taskbar`. **Read** means seen in the saved files or the code. **Guess** means not proved. Addresses are left out: the page host is `capture-host`.

## The three whys

1. *Why is the title `Taskbar`?* **Read:** each of the 8 records holds two attempts in one `diagnostics` list. The first has `documentReady` `Taskbar` with one phrase and a `screenReaderMute` mark, then the worker started a fresh NVDA and the second attempt has the page's own title. The result's evidence is the second attempt's. `captureWithLocalRecovery` ran both into one marks array, and the exam reads the **first** `documentReady`.
2. *Why did the first attempt read the taskbar?* **Read:** Edge was reported in front (`windowsActivate` ok), yet a kept NVDA (`nvdaStart.reused: true`, 8 of 8) answered from the taskbar or the desktop. The ticket's guess, that the browser did not have focus, is not supported: NVDA's own position was stale. **Guess:** NVDA misses the focus change after idling between jobs; nothing saved proves why.
3. *Why was `Taskbar` accepted?* **Read:** `retakeFromForeignWindow` asked only whether *another* window holds the foreground. The page's window was in front, so it found none and marked the title `ok`.

The job driver sends the same request for every capture, so it is not the cause and no control ticket is needed.

## Re-derived from the saved job

Run on the fetched job with a script that sorts captures by start time and takes each box's first one:

| | first captures of a box | `browserSelected` marks | first `documentReady` |
|---|---|---|---|
| NVDA kept (`reused: true`) | 8, all pass 2 | 2 each | `Taskbar` (8) |
| NVDA fresh (`reused: false`) | 2 (workers 12 and 13, page 18600) | 1 each | the page |

All 86 other captures of the job have one attempt.

## What the 8 captures got wrong

**Read:** only the title in `diagnostics`, and about 30 s each. The evidence comes from the second attempt, on a fresh NVDA. Comparing pass 1 with pass 2, the pages differ in the same small ways as pages with no first-capture fault (18600, 18660, 18678, 18686, 18708), so those differences are not evidence of harm. Nothing about speech, Tab stops or focus is shown to be wrong. The one harm: a reader that takes the first mark read `Taskbar`.

## The fix

- A shell window's name (`Taskbar`, `Program Manager`), a page title that can be trusted and differs, and no foreign window in front mean a stale NVDA. The worker marks `staleScreenReader` (with what the foreground probe answered), starts a fresh NVDA once, returns to the page and asks again. A fresh NVDA that is still stale leaves today's failure path. It never restarts on idle time (`warmUpOnceIfNeeded` says why).
- When a recoverable fault makes `captureWithLocalRecovery` retry, the failed attempt's marks move to `earlierAttempts: [{ fault, error, diagnostics }]` on success and failure responses; `diagnostics` holds the retry only (marks made before the first attempt, and `authApplied`, stay).

## Earlier figures it could touch

Any reader of the first mark of a recovered capture. The same script ran over every job of the exams and their recaptures (the job ids come from each exam's `fleet-job.json` in announcement-emulator's `middleware/results`), the A11-793 gate job and the `table-pages-a11-574` jobs. All were fetchable. "Recovered" is a record with more than one `browserSelected` mark; the last column counts those whose first `documentReady` is a shell window or another window's title.

| population | job | records | recovered | first title another window's |
|---|---|---|---|---|
| exam 1 | `fj-20261216T130117Z-298e9a` | 58 | 0 | 0 |
| exam 2 | `fj-20261216T174810Z-04a150` | 58 | 0 | 0 |
| exam 3 | `fj-20261217T111419Z-2d3e5b` | 48 | 0 | 0 |
| exam 3 recapture (`production-exam-3-steady`) | `fj-20261219T152618Z-0af1a2` | 48 | 11 | 9 (`Program Manager`) |
| exam 3 recapture, retry job | `fj-20261219T155923Z-3be676` | 4 | 2 | 2 (page 18312, both passes) |
| exam 4 | `fj-20261219T192326Z-1e08ae` | 54 | 2 | 0 |
| exam 4 first attempt | `fj-20261219T192233Z-254cb1` | 54 | 0 | 0 |
| exam 4 recapture (`production-exam-4-a11-765`) | `fj-20261220T171106Z-1fb46e` | 54 | 10 | 10 (`Taskbar`) |
| exam 5 | `fj-20261221T163448Z-2f909f` | 96 | 8 | 8 (`Taskbar`) |
| A11-793 gate | `fj-20261221T112039Z-0aaef9` | 130 | 0 | 0 |
| `table-pages-a11-574` | `fj-20261213T204339Z-0dd6df` | 8 | 2 | 2 (`Microsoft 365 Copilot`, one page, both passes) |
| `table-pages-a11-574` | `fj-20261213T211230Z-2f34d7` | 2 | 0 | 0 |

The `table-pages` stray title is the same kind of record: two attempts in one list, and the first `documentReady` is the discarded attempt's. (A second job of that README's, "Copilot on two other boxes", is the 0-recovered job above; its stray title is not in the first mark of those records, so that part of the README is not explained by this fault. Guess.)

**Pages dropped for a title.** Exam 3's recapture README lists drops for a provision mismatch and a JavaScript dialog, not for a title. Whether the 9 `Program Manager` pages of that job were scored with the first mark depends on the announcement-emulator rule and was not run here, so this write-up reports the records the fault touched and not their effect on a figure. Exam 5 lost 8 pages to it (A11-798). Exam 4's recapture README (`production-exam-4-a11-765`) records no page dropped for a title: its 54 records hold 52 in the archive, and the two left out are failed captures (18505, the browser showing another address; 18527, the calming style could not be applied), not titles. So the 10 records with a stray first title were kept, and whether the title entered one of that round's figures is not shown by the README (guess: it did not change a verdict, since none was dropped). Exam 4's first job README drops 17 pages at its gate, one of them for "a different title" before any fleet capture, which is unrelated. No result was changed.

## The box check (2026-12-21, step 3)

Boxes `a11y-worker-12` (stayed on worker 0.23.11) and `a11y-worker-13` (trial of 0.23.15, code `0d6652758a133dd0`), NVDA 2026.1.1, a small hand-written page. Each box took one capture, idled 15 minutes with its NVDA kept, and took one more.

| | worker 0.23.11 (box 12, job `fj-20261221T204724Z-34e925`) | worker 0.23.15 (box 13, job `fj-20261221T205144Z-0e6ed9`) |
|---|---|---|
| NVDA | kept (`reused: true`) | kept (`reused: true`) |
| speech channel | alive, answered `Recycle Bin` | mute (`alive: false`, three times) |
| what followed | `documentReady` `Program Manager`, one phrase, `screenReaderMute`, then a fresh NVDA | `speechChannelRestart` and a fresh NVDA before the title was asked |
| first `documentReady` | `Program Manager` | the page's |
| `staleScreenReader` | (not in this release) | **not written** |

- **The fault is reproduced on 0.23.11**, with exam 5's shape.
- **The fix was not exercised on a box.** Box 13's kept NVDA came back mute, not stale, and the existing speech-channel restart replaced it. The fix is proven by its tests only. It is not claimed as proven on a box.
- A first try on both boxes (job `fj-20261221T202221Z-1f1206`) did not count: both started a fresh NVDA (`reused: false`), so nothing was kept.
- From the first job to the put-back took 36 minutes (20:22 to 20:58 UTC), 6 over the ticket's 30. Box 13 was read back on the manifest; box 12 was never changed.

In a later capture, a `staleScreenReader` mark with the page's title as the first `documentReady` is what would show the fix working.
