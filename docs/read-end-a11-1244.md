# The bottom of the page, read on a box (A11-1244, step 4)

Step 1 (pull request 307) made the line read ask NVDA whether there is a next line before it ends on equal lines. This is
the check that a box hears the answer. A box that did not would end every such read `repeatUnconfirmed`.

## Result

**Passed, no mend.** 8 of 8 captures with worker 0.50.0 ended `repeatBottom`, and all 4 of the page with ten equal lines
held its last line. Worker 0.46.0, which the fleet runs, ended all 2 reads of that page at `Sold out`.

## The pages

Both are in `src/fixtures/read-end/`, served from the agents host.

- `ten-equal-lines.html`: ten `Sold out` paragraphs, then `Box office opens at nine.`
- `ends-on-equal-lines.html`: ends on four `Sold out` paragraphs.

## The captures

Label A11-1244, 2027-01-02, NVDA 2026.3.2, Edge 156.0.4314.42, Windows 26300.9711. `count` is the lines kept in the
transcript (equal lines in a row are written once), `endAsked` the number of times NVDA was asked. Each row's values are
from the capture's `readThrough` mark.

| Job | Worker | Reader | Page | count | stopReason | endAsked |
|---|---|---|---|---|---|---|
| `fj-20270102T012604Z-37d76e` | 0.46.0 | own | ends on equal | 3 | repeatBottom | - |
| `fj-20270102T012604Z-37d76e` | 0.46.0 | own | ten equal | 3 | repeatBottom | - |
| `fj-20270102T012616Z-2b6248` | 0.46.0 | guidepup | ends on equal | 3 | repeatBottom | - |
| `fj-20270102T012616Z-2b6248` | 0.46.0 | guidepup | ten equal | 3 | repeatBottom | - |
| `fj-20270102T013039Z-30aea9` | 0.50.0 | own | ends on equal | 3 | repeatBottom | 1 |
| `fj-20270102T013039Z-30aea9` | 0.50.0 | own | ten equal | 4 | repeatBottom | 4 |
| `fj-20270102T013044Z-31f566` | 0.50.0 | guidepup | ends on equal | 3 | repeatBottom | 1 |
| `fj-20270102T013044Z-31f566` | 0.50.0 | guidepup | ten equal | 4 | repeatBottom | 4 |
| `fj-20270102T013057Z-2ba228` | 0.50.0 | own | ends on equal | 3 | repeatBottom | 1 |
| `fj-20270102T013057Z-2ba228` | 0.50.0 | own | ten equal | 4 | repeatBottom | 4 |
| `fj-20270102T013110Z-0a4d25` | 0.50.0 | guidepup | ends on equal | 3 | repeatBottom | 1 |
| `fj-20270102T013110Z-0a4d25` | 0.50.0 | guidepup | ten equal | 4 | repeatBottom | 4 |

- Ten equal lines, 0.50.0: the transcript is the heading, the introduction, `Sold out`, `Box office opens at nine.` NVDA was
  asked after the fourth, seventh and tenth `Sold out`, and at the real bottom.
- Four equal lines at the end, 0.50.0: asked once, answered "Bottom", and one more step repeated the line.
- The 0.46.0 rows are the base: its transcript of the ten-line page has no `Box office opens at nine.`

## The run

- Base: worker 0.46.0 (capture protocol 68, code `ee67af31d3dc3309`) on `a11y-worker-10`.
- Change: a trial of `@a11ign/screenreader-worker` 0.50.0 (code `23f6b235a714a2eb`, capture protocol 72, core
  `7be3993d`) on `a11y-worker-6` alone. Both passes of each reader ran on that one box, as one job each.
- `a11y-worker-6` was put back on the manifest and read back; the drift record was re-taken at 2027-01-02T01:47:25Z.
