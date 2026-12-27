# The Enter on a held page gets the time its page clock takes (A11-1038)

A guidepup capture of page 18114 with held timers recorded `route ERROR route timed out after 5000ms` and
`announced: ""`, though the link was followed. The empty string reads as "the page said nothing". It is a measurement
that did not finish. This also goes for A11-1035's 8 guidepup readings of 18114: they are time-outs, not silences.

## The saved captures

Every saved guidepup capture of 18114 on `agents` (`~/.local/share/a11ign/a11-*`) whose route probe pressed the link,
each counted once by `capturedAt`, read on 2026-12-27. No box was used. "Held" means the capture has a `timersHeld`
mark. "ms" is from the `routeChange` mark with `activating` to the next `titleSource` mark. "Release" is the tag whose
worker files hash to the capture's `workerCode`. `announced` is empty on every timed-out row.

| capturedAt (UTC) | box | release | page | `announced` | route line in `sweepLog` | ms |
| -- | -- | -- | -- | -- | -- | -- |
| 12-24 21:14:47 | 7 | 0.30.12 | free | Loading page | `-> "Loading page"` | 9231 |
| 12-24 21:58:47 | 7 | 0.30.7 | free | Loading page | `-> "Loading page"` | 7054 |
| 12-26 04:56:56 | 10 | 0.30.19 | free | Loading page | `-> "Loading page"` | 7443 |
| 12-26 05:14:44 | 10 | 0.30.19 | held | Loading page | `-> "Loading page"` | 7584 |
| 12-26 07:04:46 | 10 | 0.30.20 | free | Loading page | `-> "Loading page"` | 7150 |
| 12-26 07:22:28 | 10 | 0.30.20 | held | Loading page | `-> "Loading page"` | 7171 |
| 12-26 09:22:49 | 10 | 0.30.20 | free | Loading page | `-> "Loading page"` | 7358 |
| 12-26 09:40:32 | 10 | 0.30.20 | held | (empty) | `route ERROR route timed out after 5000ms` | 7293 |
| 12-26 13:04:04 | 6 | 0.30.7 | free | Loading page | `-> "Loading page"` | 6225 |
| 12-26 15:32:34 | 10 | 0.30.21 | free | Loading page | `-> "Loading page"` | 7741 |
| 12-26 15:50:21 | 10 | 0.30.21 | held | (empty) | `route ERROR route timed out after 5000ms` | 7272 |
| 12-26 18:30:01 | 12 | 0.30.21 | held | (empty) | `route ERROR route timed out after 5000ms` | 8698 |
| 12-26 19:13:32 | 12 | 0.30.21 | held | (empty) | `route ERROR route timed out after 5000ms` | 7744 |
| 12-27 04:21:32 | 6 | 0.30.25 | held | (empty) | `route ERROR route timed out after 5000ms` | 7710 |
| 12-27 04:22:00 | 12 | 0.30.25 | held | (empty) | `route ERROR route timed out after 5000ms` | 7622 |
| 12-27 04:38:46 | 10 | 0.30.25 | held | (empty) | `route ERROR route timed out after 5000ms` | 7656 |
| 12-27 04:39:05 | 11 | 0.30.25 | held | (empty) | `route ERROR route timed out after 5000ms` | 7945 |
| 12-27 04:45:19 | 9 | 0.30.25 | held | (empty) | `route ERROR route timed out after 5000ms` | 7573 |
| 12-27 04:52:45 | 13 | 0.30.25 | held | (empty) | `route ERROR route timed out after 5000ms` | 7400 |
| 12-27 04:53:37 | 8 | 0.30.25 | held | (empty) | `route ERROR route timed out after 5000ms` | 7811 |
| 12-27 04:57:22 | 14 | 0.30.25 | held | (empty) | `route ERROR route timed out after 5000ms` | 7535 |

- **The time-outs go with the hold.** Held: 12 of 14 timed out. Free: 0 of 7.
- **No release or box explains them.** Box 10 on 0.30.20 gave a phrase and a time-out in two held captures,
  2 h 18 min apart, so there is no last good and first bad release to name. Held captures before 0.30.21 passed 2 of 3
  and from 0.30.21 on 0 of 11: too few to say whether a release made the time-out more frequent.
- The later jobs were all held, so free and held cannot be compared after 12-26 15:32.

## Where the time goes

`ACT_TIMEOUT_MS` (5,000 ms, `src/capture-probes.ts`) bounds `nvda.act()`. On a held page that call is more than the
reader's key: `withPageClock` (`src/page-clock-session.ts`) first waits for a page move under way, then presses, then
waits for the move the input is owed. The bound was written for the key alone.

- **The hold's share:** on our NVDA, Enter to the next key took 1,096 to 1,180 ms in three free captures of 18114 and
  1,778 to 1,968 ms in held ones, about 0.65 s more.
- **guidepup's share is inferred, not measured:** the free captures reach the title read as late as the timed-out ones,
  so its Enter is probably near 5 s without the hold. No saved mark separates its parts.

## The bound

`actBoundMs` (`src/page-clock-session.ts`) adds two input moves at their longest (2 x 2,500 ms) while a page is held,
so a held Enter has 10,000 ms. That goes for every activation
(link, disclosure, submit, task button, toggle), and a configured fill's Enter and Space go from 6,000 to 11,000 ms. A free page keeps 5,000 ms, so production records what it recorded. A held Enter past
10 s is still a time-out: a new document's own opening may take up to 10.5 s, which the bound does not cover.

## For the user to decide: what a time-out records

`probeRouteChange` writes `announced: activation?.after ?? ""`, so a time-out and a silent page record the same value.
The same function's error path already records `announced: null` with an `error`, because a failed measurement is not
a silent page. **Recommended:** on a time-out record `announced: null` with the reason, and keep the title, the
headings and `nextFocusAfter`, which were read. That changes what production records, so nothing here does it. A free
page can time out too: one saved capture of the live www.cornell.edu did (2026-12-15).

## Four held captures with the longer bound (step 2)

Taken on 2026-12-27 with release 0.30.28 on trial on a11y-worker-8 and a11y-worker-9 (worker code
`c57f598fa06029ab`), with the capture body of A11-1035's `fj-20261227T041502Z-3da47c`. Jobs
`fj-20261227T061949Z-2ef2d7` and `fj-20261227T061951Z-19db35`, two passes each: one job cannot take four passes on two
boxes. All four have a `timersHeld` mark. Both boxes were put back on the manifest afterwards and read back.

| capturedAt (UTC) | box | release | page | `announced` | route line in `sweepLog` | ms |
| -- | -- | -- | -- | -- | -- | -- |
| 12-27 06:26:45 | 8 | 0.30.28 | held | (empty) | `-> "" heard="Announcement bar, Carousel"` | 8711 |
| 12-27 06:26:48 | 9 | 0.30.28 | held | (empty) | `-> "" heard="Announcement bar, Carousel"` | 8417 |
| 12-27 06:33:27 | 8 | 0.30.28 | held | Loading page | `-> "Loading page"` | 8382 |
| 12-27 06:33:31 | 9 | 0.30.28 | held | Loading page | `-> "Loading page"` | 7840 |

- **No time-out in four.** On 0.30.25, with the same body, guidepup timed out on 18114 in 8 of 8.
- **Two readings are empty without a time-out.** The activation returned, and all that was heard after the key was
  "Announcement bar, Carousel", words of the pressed control, which the probe drops. No saved guidepup capture of 18114
  before these has such a line. Nobody has read why "Loading page" was not heard: the captures hold no later speech of
  that step.
- The plan asked for four non-empty `announced`. The ticket's Decisions of 2026-12-27 pass step 2 on no route time-out
  and leave the two empty readings to a separate decision.
- Only held captures were taken. Nothing here says what a free page records on 0.30.28.
- The time `act()` itself took is not marked, so how much of the 10 s these used is not known.

