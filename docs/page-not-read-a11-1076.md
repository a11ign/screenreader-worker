# A capture that read nothing of its page (A11-1076, A11-1073)

The worker answered 200 for two kinds of capture that are not of the page, and a comparison counted them as the page.

## The captures that showed it

Counts and ports only, read from the fleet jobs' records.

| capture | `readyState` after the timeout | first census (headings / links) | transcript |
|---|---|---|---|
| 18663 pass 1, `fj-20261225T051137Z-0d6530` | `loading` | 0 / 0 | 2 lines, both the page's address |
| 18125 pass 2, `fj-20261225T051136Z-16b5a3` | `loading` | 0 / 0 | 2 lines, both the page's address |
| 18606, `fj-20261225T061156Z-350f93` | `loading` | 0 / 6 | 18 lines |
| 18663 pass 2 (the good one) | `interactive` | 21 / 42 | 43 lines |
| 18114, both passes (good) | `interactive` | 113 / 235 | 439 and 361 lines |

The `readyState` column is the ticket plan's reading of the records. The page's title in the window does not tell an
undrawn page (18663 pass 1 has its real title); the ready state does.

## What fails

A line is **not** a line of the page when it is `blank`, the page's title, or its address as NVDA speaks it. One line of the
page, and the browser is not asked. Otherwise (`src/page-not-read.ts`):

| the browser says | no line at all | only title, address or `blank` lines |
|---|---|---|
| nothing is drawn | `page-never-drew` | `page-never-drew` |
| content NVDA could reach, beyond what was heard | `page-not-read` | `page-not-read` |
| drawn, but nothing NVDA could reach (all `aria-hidden`, a bare picture) | `page-not-read` | stands |
| the page's only text is its title | `page-not-read` | stands |
| no answer | `page-not-read` | stands, marked `unchecked` |

When the load event does not come in time (`navigateExisting`), `readyState` `loading` or a page that shows nothing is
`page-never-drew`; a drawn page, such as one with a late picture, is captured as before. A reload inside a capture that ends
so is recorded `stayedEmpty`, and the probes after it do not read the page.

The older gates (`screen-reader-mute`, the wrong-window check, `read-only-blank`) run first and keep their names, so a read of
nothing but `blank` is still `read-only-blank`: `blank` lines reach this table only beside a title or an address.

## Not checked on a box

A silent NVDA cannot be ordered up, so no fleet capture was run. A local server that stops in the middle and a real Chromium
hold the browser's half (`src/page-content-chromium.test.ts`); the words NVDA speaks for an address are the records' above.
