# What our NVDA says after a link is pressed (A11-1012)

Five of A11-1005's held pages differed between our NVDA (`own`) and guidepup in `interaction.routeChange.announced`.
The ticket inferred that our step ended at another moment. The code and the raw captures
(`~/.local/share/a11ign/a11-1005/judged/<job>/` on agents) show another cause: **both readers log only the first phrase**,
so what matters is which phrase NVDA speaks first.

## The two rules

guidepup 0.41.1 is `lib/windows/NVDA/NVDAClient.js` (`#stopReading`, `#processQueue`). Ours is `src/own-nvda/session.ts`.

| | guidepup | ours, before | ours, now (`act()` only) |
| --- | --- | --- | --- |
| Before the key | Control, `cancel` (at most 1000 ms), 250 ms; again while anything was spoken, with no limit | nothing | the same, pressing the key after 10 s |
| End of the reading | the first phrase, or 500 ms after the key (`CAPTURE_OPTIONS`) | an ending event and an empty queue, then up to 500 ms for a first phrase; 1000 ms with no event | the step ends as before, but a loading page may be waited for less (Cost) |
| Logged | the first phrase | the step's first utterance | the step's first utterance if it came within 500 ms of the key, else `""` |

## What the captures held (two per reader, ms after the key)

| Page | guidepup | ours |
| --- | --- | --- |
| 18114 | `""` twice, but not silence: both sweep logs say `route ERROR route timed out after 5000ms` | "Loading page" 275 / 285, then the link's focus |
| 18122 | "Where apps come to life Netlify", twice | no speech in the step and none late, twice |
| 18123 | heard the link's own name, which `pageSpeechAfter` leaves out: `""` twice | link name 304 then "Loading page" 325 (`""`); "Loading page" 198 then link name 311 |
| 18157 | "visited", twice | the target's text 307; "visited" 203 then the target's text 323 |
| 18176 | run 1 "link, same page", left out: `""`. Run 2 "Loading page" | "Loading page" 209 / 217; run 2 also "link, same page" 355 |

"Loading page" is an Edge notification that NVDA speaks; the link name and "visited" come from `gainFocus`. The two race,
and on 18123 the order changes between our own two runs.

**18122.** The page's client router adds an empty `<div aria-live="assertive">` after a route change and writes
`document.title` into it from a 60 ms timer. The missing words are that title. The add-on reports every utterance and none
is recorded, so our collection did not lose it: NVDA never spoke it. NVDA ignores the "show" of a live region's root
(`nvdaHelper/remote/ia2LiveRegions.cpp`) and speaks a later text change, so nothing is said if element and text arrive as
one update. Why that happens with our reader and not with guidepup is **not proven**. The missing Control press and wait is
the one difference found in code before the Enter. This explanation comes from the unattended plan of A11-1012, which read
the page and NVDA's source; the change did not test it.

## A rule that was tried and dropped

"Speech from focus is logged before Edge's notification" reorders what NVDA said. Replayed on A11-1005's captures it breaks
five pages where both readers already say "Loading page": 18108, 18120, 18124, 18125 and 18132 each have `gainFocus` speech
later in at least one of our Enter steps. guidepup has no such rule.

## What is proven, and what is not

`src/own-nvda/activation-replay.test.ts` replays the pages: our key sequence and our reading are guidepup's. That NVDA
answers in the replayed order after a Control press is an assumption. Two of its answers are **modelled**, because no
capture of ours holds them (18122's words, and 18114 going on talking). Two captures of each reader on the five pages, on a
trial of the release, are the test of it.

A page that still differs: its record now says what was done. `preparation` has the Control rounds, how many got NVDA's
`cancel`, the ms and whether the 10 s ran out; `endingEvent` names the browser event that could end the step and when it ran.

## Cost

A round is 250 ms after NVDA's `cancel`, and 1250 ms when none comes, which is when speech was already cancelled. Only `act()`
pays it. A page
load after the Enter is waited for up to 3 s, less whatever the preparation took beyond what the worker's 5 s for an Enter
leaves over (`loadBudget`).

Every `act()` is collected this way, not only a followed link: a form's submit, a task button and a disclosure too. So a
first phrase later than 500 ms is `""` there as well, as under guidepup.

On a page that keeps talking the preparation outlasts the worker's 5 s (10 s on a held page, A11-1038). The call is not withdrawn: Enter is still pressed
afterwards, and later keys wait behind it. guidepup's queue does the same.

## Not fixed here

`probeRouteChange` writes a timed-out activation as `announced: ""`, for both readers. On 18114 that is what guidepup did, and
the same rule may give the same timeout.

Fixed since, in A11-1105: a timed-out activation is `announced: null` with the reason.
