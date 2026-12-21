# An infinite feed under a sweep (A11-782)

18135 (a search feed: 10 results at load, 10 more on each scroll near the bottom) cost Foresay 11 Tab units a reading: the fleet's records said `N of 30`, Foresay's walk `N of 20`. The ticket put it down to sweeps that ran to their deadline and scrolled the feed on. That was true of the records Foresay is scored on (worker code `2d23761c`, 2026-12-19). Two changes have merged since, and what is left is smaller.

| | records Foresay is scored on (2026-12-19) | protocol 37 (0.23.8, `fj-20261220T151906Z-19be76`, frozen-page captures) |
|---|---|---|
| tab stops at load | not recorded | 244 (20 results) |
| links before / after the `link` sweep | 167 / 244 | 167 / 244 |
| why the `link` and `formField` sweeps ended | `deadline` | `budget` (A11-763's step plan) |
| tab stops when the walk starts | 321 by the page census, 331 by the walk's own count (30 results) | reloaded by A11-762: `atLoad` 244, `atWalk` 331, `afterReload` **157** (10 results) |
| what the walk says | `1..11 of 30` | `1..9 of 10`, then `10..11 of 20` |

* The 30 is gone since A11-762 (reload before the walk) and A11-763 (sweeps end on steps, not the clock).
* **The reload did not prepare the page.** On a frozen-page capture the load includes the guard's `prepare()` (network idle, a scroll pass, idle). That pass takes this feed from 10 to 20 results. `reloadAndCalm` loaded, settled and calmed but never prepared, so the walk began at 10 results where the load had 20. 18120 went 106 -> 73 and 18124 105 -> 72 across the reload in the same job. **Fixed here:** the reload runs `prepare` after `settle` and before `calm`, the order `captureWithNvda` uses. Without `frozenPage` it is a no-op.
* **A sweep still grows the feed**, by the same amount in every capture read (167 -> 244 links, during the `link` sweep). **Recorded here:** a `sweepGrowth` mark, `{ sweeps: [{ sweep, link: [before, after], tabbable: [before, after] }] }`, one entry per sweep whose count differs (or could not be read on one side: `null`). `[]` means checked, nothing changed. It holds counts only and does not set `complete: false`: what growth means is the measure's decision (`src/sweep-page-extent.ts`, A11-661).

`CAPTURE_PROTOCOL_VERSION` 37 -> 38. A reload that prepares the page appends a second `frozenPage` mark of the same shape; nothing in this repository reads that mark.

## What a reader should expect of a feed

* Frozen-page capture: the walk starts from the prepared page, so 18135 reads `1..11 of 20` in both passes, and `walkStartReload.afterReload` equals `atLoad`.
* Plain capture (no `frozenPage`): no preparation, so the walk says `of 10`, then `of 20` as the Tab moves scroll the page. That is what a person tabbing down the live page hears.
* A sweep that grew the page is named by `sweepGrowth`; expect `link` on 18135.
* These prove the page's state, not NVDA's speech. `N of 20` in real NVDA evidence cannot be read before a release runs on a box.

## Pages whose sweeps end on `deadline`

From the `observed.*.stop` fields of the captures; ports only.

* **Protocol 37** (jobs `fj-20261220T135136Z-060504`, 34 pages, and `fj-20261220T151906Z-19be76`, 65 pages): **18141** (form fields, lists, frames, graphics), **18149** (lists in one pass, frames, graphics) and **18144** (graphics, one pass of the first job only). Every other limited sweep ends on `budget`, which is the same in both passes.
* **The development records Foresay is scored on** (2026-12-19, before A11-762 and A11-763), 22 pages: 18101, 18107, 18112, 18114, 18116, 18117, 18123, 18128, 18132, 18133, 18135, 18141, 18144, 18146, 18148, 18149, 18156, 18166, 18171, 18173, 18174, 18176.
* **The exam-4 recapture** (2026-12-20, the same older worker code), 10 pages: 18503, 18504, 18511, 18513, 18514, 18518, 18519, 18522, 18527 (one pass), 18536.
* **Pages that grew by a feed under a sweep: 18135 alone.** 18128 gains 5 links in its form-field sweep on both passes. The other changes seen are a few tab stops, or a menu that opened (18521).

18141, 18144 and 18149 still reaching the clock is a matter of A11-763's step costs, not of a growing page, and is out of scope here.
