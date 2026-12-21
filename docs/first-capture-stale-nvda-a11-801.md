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

Any reader of the first mark of a recovered capture. The same script over fetched jobs (records with more than one `browserSelected` mark, whose first `documentReady` is a shell or other window):

| job | label | records | recovered | first title a shell window |
|---|---|---|---|---|
| `fj-20261221T163448Z-2f909f` | A11-798 | 96 | 8 | 8 |
| `fj-20261220T171106Z-1fb46e` | A11-765 | 54 | 10 | 10 (`Taskbar`) |
| `fj-20261219T140052Z-2de9c3` | A11-669 | 130 | 10 | 9 |
| `fj-20261219T152618Z-0af1a2` | A11-669 | 48 | 11 | 9 (`Program Manager`) |
| `fj-20261221T112039Z-0aaef9` | A11-793 gate | 130 | 0 | 0 |
| five other jobs of 54 to 130 records (A11-767, 769, 760, 758, 739, 763) | | | 0 to 2 | 0 |

Not checked: which of these jobs are exams 3 and 4, and `table-pages-a11-574`, because the job list does not name them by that label. No result was changed. Whether to make the scorer read the last `documentReady` for old records is a separate ticket for announcement-emulator.

Whether the box reproduces and the fix holds is step 3 of the plan (two boxes, after A11-799), and is not claimed here.
