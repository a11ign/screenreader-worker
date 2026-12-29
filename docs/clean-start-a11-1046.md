# Every capture starts clean, and is no slower than today (A11-1046)

The plan has four steps: time each part and remove the worker's own waits (this one), measure and build the clean
start, try the modes and keep the fastest proved clean, then the proof, the time and the gate. A box runs only a
published release, so step 2 measured on step 1's (0.31.0); its own build was measured in step 3. Each section below
is the state when it was written, and the last one holds the latest figures.

Step 1 changes nothing a capture reads, so `CAPTURE_PROTOCOL_VERSION` stays. Step 2 raises it.

## Marks for each part

Every mark is in the capture's `diagnostics` with `atMs`, on success and on failure.

| Part | Mark |
|---|---|
| ask NVDA to quit | `nvdaQuitAsked` |
| NVDA gone | `nvdaGone` (`ok: false` when the quit failed) |
| NVDA start asked | `nvdaStartAsked` |
| NVDA started | `nvdaSpawned`, our NVDA only: guidepup spawns its NVDA itself and does not say when |
| NVDA answering | `nvdaStart` |
| first speech | `speechChannel` with `alive: true` |
| old browser gone | `browserCloseAsked`, then `browserClosed`; `profileProcessesEnded` |
| stores cleared | `browserStateCleared` |
| browser started | `browserLaunched`, then `browserAnswering` (its DevTools port) |
| page loaded | `pageLoaded` |
| document ready | `documentReady` |
| between an answer and the next request | `sinceLastAnswer`, from a worker's second capture |

A browser kept for reuse, and frozen-page mode, mark no `browserAnswering`.

## NVDA's own stages: `timeStart`

A request with `"timeStart": true`, for measuring only, starts a new NVDA (a kept one is not used) with its log at
`DEBUG`, and marks `nvdaStartStages`: each "Initializing ..." line of NVDA's `core.py`, with "Starting NVDA version"
(`nvda.pyw`) and "NVDA initialized", timed from the first. The log is read after NVDA's first speech. guidepup takes
the level through `start({ settings })` and writes `%TEMP%\nvda.log`; ours takes `--log-level` and `--log-file`.

The capture says so with a `timeStart` mark. **Its total is not a speed figure**, because the logging takes time. Its
NVDA is stopped afterwards.

For guidepup the level comes from its configuration, which NVDA reads part-way through its start (NVDA 2026.3.2,
`source/core.py`, `setLogLevelFromConfig` after `config.initialize`), so the lines before that are absent. Ours takes
it on the command line and logs them all.

## What became of each wait that was the worker's own

| Wait before | Now |
|---|---|
| Edge closed through `cscript` and a WMI search (`windowsQuit`) | `Browser.close` over DevTools, then the owned process's `exit`. `windowsQuit` when it cannot be asked or does not leave in 8 s (`browserCloseRequestFailed`), and on a worker's first close and after guidepup's activate, either of which may have another browser open |
| PowerShell listed the profile's processes before each launch | nothing, when the worker saw its browser exit and has launched none since (`ownedBrowserExited: true`). PowerShell at boot, after any other end, and when a store will not delete |
| 8 s pause before a second NVDA start | until `tasklist` shows no `nvda.exe`, 8 s at most (`nvdaGoneWait`) |
| our NVDA asked for its `hello` every 200 ms | every 50 ms while the port refuses |

A browser that had already exited when it came to be closed is not waited for (it was, 8 s, for an `exit` that could
not come again): the profile's processes are ended and waited for instead.

Two things the set waits did by the way are gone, and step 2's runs on boxes are where they would show. A second NVDA
start follows as soon as the failed one has gone, so it no longer gives Windows 8 s more after a boot (guidepup's own
failed start has waited 60 s by then). A process that outlived a browser which did exit, and holds no store, is no
longer ended by the next clean start.

The PowerShell poll every 250 ms stays in `releaseProfile`, which now runs only when the exit was not seen.

## Not ours: timed, not changed

guidepup looks every 500 ms for its NVDA, starts `nvda.exe` once more to ask whether one runs, and blocks the worker
while NVDA quits (`spawnSync`). Step 2 moves these out of the capture.

## Measured before step 2's code, on 0.31.0

One box (`a11y-worker-15`, on trial `@a11ign/screenreader-worker@0.31.0`, 2026-12-27), pages 18101, 18158 and 18160 once
each per job, `maxMs: 15000` with every optional probe off. Per backend: as today, `reuseScreenReader: false`, and
`timeStart: true`. All 18 captures answered 200. Milliseconds, the median of three, then each of the three.
The pages 18506, 18514 and 18662 were not served that day, so they were not used.

**Each part of a new start** (`timeStart` jobs; NVDA logs at `DEBUG` there, so its own start is slower than usual):

| Part | Marks | guidepup | our NVDA |
|---|---|---|---|
| Edge answers | `browserLaunched` to `browserAnswering` | 1006 (1006, 511, 2797) | 1303 (846, 1303, 1479) |
| page loaded | `browserAnswering` to `pageLoaded` | 1191 (1191, 1298, 658) | 777 (759, 777, 1468) |
| NVDA start | `nvdaStartAsked` to `nvdaStart` | 4579 (5892, 4579, 4512) | 4210 (4418, 4210, 4010) |
| first speech | `nvdaStart` to `speechChannel` | 1862 (1866, 1862, 899) | 639 (639, 680, 638) |
| document ready | `speechChannel` to `documentReady` | 602 (602, 610, 590) | 336 (361, 336, 331) |
| NVDA+F5 | `documentReady` to `browseBufferRefreshed` | 833 (833, 845, 718) | 1075 (1049, 1075, 1119) |
| NVDA stop, after | `nvdaQuitAsked` to `nvdaGone` | 1103 (995, 1262, 1103) | 837 (1144, 837, 755) |
| Edge close, after | `browserCloseAsked` to `browserClosed` | 362 (327, 366, 362) | 370 (333, 439, 370) |

**NVDA kept against new**, from the request to `documentReady`:

| | guidepup | our NVDA |
|---|---|---|
| kept (the second and third capture of the as-today job) | 7371, 7879 | 4967, 6903 |
| new (`reuseScreenReader: false`, all three) | 15457, 16460, 16954 | 10597, 13794, 13607 |
| difference of the medians | about 8.8 s | about 7.7 s |

The first capture of each as-today job started NVDA (16641 and 14644 ms), so it counts as new. Two captures are a small
sample of a kept NVDA.

**Not measured:** step 2's own build, and whether Edge starts slower on a copy of the seed than on today's profile. The plan
copies Edge's component folders into the seed only if it does; nothing copies them now, and step 3 measures it.

## What a reset of a kept NVDA would have to clear

Keeping NVDA and clearing it between documents is the other way to a clean start. What NVDA 2026.3.2 keeps from one
document to the next, read from its source (`source/buildVersion.py` = 2026.3.2):

| Where | What is kept |
|---|---|
| `speech/speech.py` | `_speechState`: speech mode, `beenCanceled`, `isPaused`, the typed-character suppression, the last tree level, table, row, column and spans, `lastReportedLanguage`; `_lastSpeech`; `_curWordChars` |
| `speech/speech.py`, `speech/manager.py` | the one `SpeechManager` (`_manager`): its queues and the indexes being spoken |
| `eventHandler.py` | `_pendingEventCountsByName`, `ByObj`, `ByNameAndObj`; `lastQueuedFocusObject`; `_virtualDesktopName`; `_acceptEvents`, `_acceptEventsByProcess` |
| `api.py` (in `globalVars`) | focus object and ancestors, foreground, desktop, mouse and navigator objects, the review position |
| `treeInterceptorHandler.py` | `runningTable`: a buffer stays until it is found dead |
| `browseMode.py`, `virtualBuffers` | each app module's `_browseModeRememberedCaretPositions`, by URL (`http`, `https`, `file`): the same address is read again from where the caret was left; `rootIdentifiers` |
| `appModuleHandler.py` | `runningTable`: an app module stays, with what it holds, until its process is found dead |

A reset that cleared this list would save at most the difference between a capture with a kept NVDA and one with a new
one (above), and a new release of NVDA can add to the list without saying so.

## What step 2 built

Each capture takes an NVDA, an Edge and a profile copy that no capture has used. After a successful capture answers, the
worker ends its NVDA and Edge and makes the next pair, so the parts above are spent between captures when a request leaves
time for them. `cleanStartMode` (`in-capture`, or `both-ahead`, the default; step 3 dropped `browser-ahead`) says how much is made ahead, for
step 3's trial. Each result's `cleanStart` says whether its start was prepared and how long each part took.

## Step 3, first part: the three modes on trial boxes (2026-12-27)

Boxes `a11y-worker-15` (guidepup) and `a11y-worker-13` (our NVDA), frozen pages, probes on. "Today" is 0.30.28, the last
release before step 1; the modes are 0.32.0. Each cell is request to answer in seconds, which in these back-to-back jobs is
also start to start: the mean of the timed captures (the first of each job is not timed), one or two a cell. Release 0.30.7,
the one pinned, was not measured here.

| Backend, mode | 18100 | 18101 | 18114 | 18122 | 18158 | 18160 |
|---|---|---|---|---|---|---|
| guidepup, today | 291 | 317 | 464 | 324 | 274 | 436 |
| guidepup, `in-capture` | 306 | 330 | 489 | 412 | 276 | 453 |
| guidepup, `browser-ahead` | 309 | 333 | 485 | 410 | 282 | 465 |
| guidepup, `both-ahead` | 303 | 326 | 484 | 402 | 273 | 449 |
| our NVDA, today | 145 | 158 | 231 | 188 | 141 | 211 |
| our NVDA, `in-capture` | 159 | 174 | 259 | 268 | 146 | 225 |
| our NVDA, `browser-ahead` | 159 | 170 | 262 | 276 | 145 | 221 |
| our NVDA, `both-ahead` | 156 | 168 | 257 | 266 | 140 | 221 |

18506, 18514 and 18662 are not on the standing page server, so 18114, 18122 and 18100 stand in for them (the ticket's
Decisions). All 72 captures answered 200, with no `desktopDialogsDismissed` mark and no failed start.

Jobs, all `fj-20261227T…`, guidepup then ours: today `150514Z-13e4cf`, `150516Z-0c4033`, `150517Z-2e9640`, `150519Z-191b32`;
`in-capture` `161932Z-210239`, `161934Z-11b712`, `161935Z-347517`, `161937Z-1a20cf`; `browser-ahead` `161939Z-011d88`,
`161940Z-2ca6e2`, `161942Z-288b12`, `161944Z-0a4067`; `both-ahead` `161945Z-34abd8`, `161947Z-182839`, `161948Z-3a87ec`,
`161950Z-1fa3d0`.

### Four captures read differently

4 of the 54 clean captures had other lines and lists than the rest, with NVDA's "Not supported in this document" as their
only frame and, in the transcript, lines cut short and object replacement characters:

| Mode | Backend | Page | Job | Transcript lines, others | Its start |
|---|---|---|---|---|---|
| `browser-ahead` | guidepup | 18158 | `161939Z-011d88` | 111, 83 | made inside the capture |
| `browser-ahead` | guidepup | 18160, after 18101 | `161940Z-2ca6e2` | 377, 267 | prepared |
| `browser-ahead` | our NVDA | 18160, after 18101 | `161944Z-0a4067` | 377, 267 | prepared |
| `both-ahead` | our NVDA | 18158 | `161948Z-3a87ec` | 111, 83 | prepared |

None of the 18 `in-capture` captures and none of the 18 of today's did. The likely cause, from the output and NVDA's source
and not yet proved: NVDA reads a Chromium window through UIA while `appModule.helperLocalBindingHandle` is not there
(`UIAHandler._isUIAWindowHelper`), and every clean mode launched Edge before NVDA. NVDA now starts first (the ticket's
Decisions), in the capture and in the pair made ahead, and `browser-ahead` is gone because it cannot do that.

### Where the time went, and what is changed

- **The page's idle wait.** A frozen capture waits for network idle on every load, at most 10 s before its scroll and 10 s
  after. On 18122 and 18114 it ran out every time. A dedicated worker's own script is reported sent on the page's DevTools
  session and finished on the worker's, so the guard held it in flight for ever. The guard now ends it, ignores
  `EventSource`, and does not wait again for a request that outlasted a whole wait. Run against the page server with a
  headless Chromium: 18122 goes from 20.1 s to 1.0 s a load; 18114, which also fetches responses it never reads, from
  20.1 s to 10.5 s on its first load. Today's captures pay this wait too: 40 s of it on 18122 (two loads) and 20 s on 18114.
- **`windowsActivate`,** 6.0 s on a start that was not prepared and 1.2 s on one that was. It waits for NVDA's speech to go
  quiet, and with no NVDA yet every read failed until the 5 s budget ran out. NVDA is now running by then. Not yet
  measured on a box.
- **The probes' reloads.** `focusContext` and `focusReveal` each load the page again, and so does the press step after
  them: three loads more than today on 18122. One reload for both probes is not yet tried.
- **A lighter NVDA start is not tried** (the ticket's Decisions): it could save 5 s at most.

Edge on the seed profile loaded pages no slower than today's profile (2.2 s against 2.7 to 3.3 s to `pageLoaded`), so no
component folder is copied into the seed.

### A finding for A11-1050

Every clean capture of 18160 and 18101 says "level 1" first in one focus announcement, and today's say it last. NVDA does
that for a new start (`speech.py`, `oldTreeLevel`), so today's records of those pages carry state from an earlier one.
18160 also says one word more in the transcript when clean, the same in every mode.

### The boxes

Our NVDA on 13 and 15 is build run `51856297007`. The deploy does not carry the add-on, and the first run of
`ansible/own-nvda.yml` from the control plane put its older pin on box 15, which failed the first pair of our NVDA jobs.
The newer build was installed again and left there. Both boxes were put back on the manifest at 19:24Z and read back.

## Step 3, second part: the start order, the per-page figures and the mode (2026-12-27, 0.33.1)

0.33.1 starts NVDA before Edge and carries the frozen-page idle change. It was smoked on one box first (A11-707):
`fj-20261227T213320Z-1a983e`, 18100 and 18114, both done, transcripts 90 and 361 lines, structure found, no
`reportFocus timed out`, no empty read.

### A capture read through UIA now fails and is made again

A capture fails with `read-through-uia`, and the worker's one retry makes it again, when NVDA answered the frame key with
"Not supported in this document" (either backend: browse mode through UIA has no frame key), or when our add-on says the
document is read through `uia` (`documentApi`, which needs an add-on build that has it; none is installed yet). Both
leave a `documentReadThrough` mark. A guidepup capture whose frames were not swept cannot be told either way.

### The start order: 62 or more short captures in each order, on each backend

Frozen pages, `maxMs: 15000`, probes off, 18158 and 18160 alternately. "UIA" is a capture with that frame answer or an
object replacement character in its transcript.

| Order | Backend | Captures | Read through UIA | Jobs (`fj-20261227T…`) |
|---|---|---|---|---|
| Edge first (0.32.0) | guidepup | 63 | 0 | `214103Z-1fc89b` (6, then cancelled), `215837Z-011661` |
| Edge first (0.32.0) | our NVDA | 62 | 0 | `214107Z-3d6724` |
| NVDA first (0.33.1) | guidepup | 62 | 0 | `215135Z-27a4a6` |
| NVDA first (0.33.1) | our NVDA | 62 | 0 | `215140Z-2ed944` |

**None read through UIA in the new order. None did in the old order either,** so these runs do not show that the order is
what stops it. The 4 above came from captures with every probe on, and what makes them was not reproduced. The order
follows NVDA's own rule (`_isUIAWindowHelper`), and the check above is what holds if the rule is not the whole cause.
(One Edge-first guidepup capture of 18160 had 266 lines, not 267, with no sign of UIA; it was not looked into.)

### Each page beside today

Box `a11y-worker-15` (guidepup) and `a11y-worker-13` (our NVDA), as in the first part; request to answer in seconds; the
first capture of each job is not timed, so a cell is one or two captures. Today is 0.30.28.

| Backend, mode | 18100 | 18101 | 18114 | 18122 | 18158 | 18160 |
|---|---|---|---|---|---|---|
| guidepup, today | 291 | 317 | 464 | 324 | 274 | 436 |
| guidepup, `in-capture` | 303 | 327 | 460 | 309 | 273 | 446 |
| guidepup, `both-ahead` | 298 | 327 | 461 | 305 | 275 | 447 |
| our NVDA, today | 145 | 158 | 231 | 188 | 141 | 211 |
| our NVDA, `in-capture` | 156 | 168 | 236 | 162 | 140 | 221 |
| our NVDA, `both-ahead` | 153 | 170 | 234 | 162 | 140 | 222 |

Jobs: `in-capture` `215145Z-1f80ff`, `215149Z-36f61d`, `215202Z-2595c1`, `215207Z-11bf9f`; `both-ahead`
`215219Z-09634a`, `215230Z-2f989e`, `215242Z-2ca8d0`, `215254Z-1f20be`.

**The goal, no page slower than today, is missed** on 18100 (+7 and +8 s, `both-ahead`), 18101 (+10 and +12) and 18160
(+11 on each). 18114 and 18158 are within 3 s either way; 18122 is 19 and 26 s faster.

**What costs what:**

- **Three page loads more.** `focusContext`, `focusReveal` and the press step after them each load the page again, which
  today's captures do not. A load costs about 4 to 5 s (medians of the `both-ahead` captures: 4.1, 5.3 and 4.5 s with
  guidepup, 4.1, 4.4 and 3.9 s with our NVDA).
- **The next start does not fit between back-to-back captures.** A `both-ahead` request waited about 6 s for it (median
  6.4 s guidepup, 5.6 s our NVDA). A request after a pause does not wait.
- **Gained:** no NVDA+F5 on the first document and a shorter settle after the start, about 6 s on 18160.

**The two changes from the last figures, measured on a box:** `windowsActivate` now takes 1.2 s prepared or not (was
6.0 s). The idle wait: the first document of 18122 is ready in 12 to 13 s with NVDA started inside the capture, against
30 s today, so today's captures pay at least 17 s a load there.

**One reload for both probes is not done.** The first probe moves focus and may run the page's own focus handlers, and
nothing the worker reads can show that it left nothing the second would see. **A load that can go is another one:** after
a walk that left the page, `keyboardReturn` loads the page and `focusContext` then loads it again, with nothing between
them in these captures that focuses anything in the page. Removing that second load is about 4 s a page and is the next change to try; it
needs its own release to be measured.

### The mode: `both-ahead`, on both backends

Back to back the two are within 5 s on every page, both ways (medians 327 and 327 s guidepup, 170 and 168 s ours).
`both-ahead` also has the first document ready in about 6 s against 11 to 12 s once its wait is over, so it is the faster
one whenever a box has had a pause. The `cleanStartMode` field is removed.

**Clean:** all 285 captures of the 0.32.0 and 0.33.1 runs in this part say both parts were new; no page reads differently
between the two modes or between job orders, 18160 after 18101 included, in the transcript, the structure lists or
`focusOrder`; no `desktopDialogsDismissed` mark and no failed start.

All nine trial boxes were put back on the manifest at 00:39Z on 2026-12-28 and read back, and our NVDA taken off 13, 14, 15 and 16.

## Step 3, third part: one load fewer, and the add-on build

**The load after `keyboardReturn` is gone.** After a walk that left the page, `focusContext` starts on the load that gave
the keyboard back (`contextStartReload` says `loadedBy: "keyboardReturn"`, `reloaded: false`). It loads its own where
that load did not give the keyboard back by itself, or where the dialog, arrow or typing probe ran on it.
`focusReveal` and the press step load as before. `CAPTURE_PROTOCOL_VERSION` is 60. **Not measured:** the roughly 4 s a
page it should save is the load times above, not a timing of this change.

**Our NVDA needs `documentApi`.** A worker from this change refuses an add-on whose `hello` lacks it
(`own-nvda-build-outdated`). The build that says it is run `52179708849` (commit `7aa12806`), and it is not installed on
any box: a trial puts it on with `own-nvda.yml -e` (control, `docs/fleet-jobs.md`), and the pin in control's
`ansible/files/own-nvda.json` has to move with the worker's pin. A deploy also asks the release which builds it takes
(A11-1060), so it fails on a box that still holds an older one.

## Step 4: the proof and the time, on 0.35.2 (2026-12-28)

Trial `@a11ign/screenreader-worker@0.35.2`, our NVDA from add-on run `52179708849`, frozen pages, probes on. All jobs are
`fj-20261228T…` and are named by the rest of their id. This section is the state on 0.35.2: what it left open was taken
later on 0.36.4, under [the figures for the production decision](#the-proof-and-the-figures-for-the-production-decision-2026-12-28-and-29-0364).

### One box smoke, and two things first seen on a box

- Smoke on box 7 (A11-707): `043158Z-32e496` (guidepup), `043205Z-0af1e6` (ours). 4 captures done, structure found, no
  `reportFocus timed out`, no empty read; the gate report on each says `CORRECTNESS: ok`.
- `documentApi`: our captures report `virtualBuffer`, no unsupported frames.
- The failed UIA read: with `[UIA] allowInChromium = 2` in our NVDA's configuration, `045855Z-05dde7` failed
  `read-through-uia`, was made again and failed again. With the configuration restored, `050404Z-01e7ee` passed.

### A page after the page that used to change it

Five boxes (6, 11, 12, 14, 16), one pair a box: the page alone, and the page after 18101. Compared: transcript, structure
lists, `focusOrder` (`scripts/clean-start-table.ts`).

| Backend | 18158 | 18160 | 18506 | 18514 | 18662 |
|---|---|---|---|---|---|
| guidepup | 5 of 5 | 5 of 5 | 5 of 5 | 5 of 5 | 5 of 5 |
| our NVDA | 5 of 5 | 5 of 5 | 5 of 5 | **4 of 5** | 5 of 5 |

Today's release (0.30.28), 18160 only: 0 of 5 on both backends (`focusOrder`, transcript). Jobs: today `042449Z-118292`,
`042454Z-37a057`, `042508Z-0ab49d`, `042521Z-10789f`; 0.35.2, 20 jobs `051428Z-13d310` to `051811Z-0ad5d3`.

**The one differing capture** (`051747Z-0e497e`, box 6, ours, 18514): the transcript has 172 lines, not 167; a link and
three graphics of the page's scrolling hero, and the link and heading before them again. Structure lists and `focusOrder`
are the same. No focus event and no dialog is recorded then, and none of these lines is in 18101. The likely cause, from
the page's own script and not recorded by the capture: the page shows its hero panels by scroll position, NVDA's cursor
scrolls the page, and the panels enter the buffer above the cursor mid-read. The pair was then repeated 5 times on box 16
(`093353Z-285212`, `093358Z-24122a`, `093411Z-2a5b67`, `093424Z-106d10`, `093436Z-3d4eae`): all 5 the same. So it is 1
in 20 of our 0.35.2 captures of 18514, and 0 in 14 of guidepup's. A11-1050 was told to count it on both readers.

### Time per page

Request to answer, seconds, the median of the timed captures (two, or four for 18160); the first capture of each job is
not timed. Start to start equals it in these back-to-back jobs, but for three samples 27 to 127 s longer.

guidepup: today is 0.30.7, the pinned release, on box 15.

| Page | 0.30.7 | 0.35.2 | Change | Again, on box 16: 0.30.7, 0.35.2 |
|---|---|---|---|---|
| 18101 | 326 | not timed | | |
| 18158 | 271 | 275 | +1.6% | |
| 18160 | 468 | 447 | -4.4% | |
| 18506 | 416 | 377 | -9.5% | 419, 382 (-8.8%) |
| 18514 | 329 | 348 | +5.8% | 329, 340 (+3.3%) |
| 18662 | 244 | 226 | -7.3% | 246, 238 (-3.5%) |

our NVDA: today is 0.30.28 (our reader is not in production), on box 13.

| Page | 0.30.28 | 0.35.2 | Change | Again, on box 16: 0.30.28, 0.35.2 |
|---|---|---|---|---|
| 18101 | 157 | 169 | +7.5% | 159, 170 (+6.8%) |
| 18158 | 139 | 141 | +1.2% | |
| 18160 | 211 | 221 | +4.7% | |
| 18506 | 187 | 195 | +3.9% | |
| 18514 | 152 | 169 | +11% | 153, 169 (+11%) |
| 18662 | 151 | 133 | -12% | 148, 130 (-12%) |

Jobs: 0.30.7 `041716Z-0a0ace`, `085057Z-14de33`; 0.35.2 guidepup `055500Z-35df7a`, `055504Z-20bc8a`, `071228Z-18b4f8`,
`071241Z-1a52d9`; ours 0.30.28 `042631Z-2b6a35`, `042636Z-37d740`, `042648Z-2edab8`, `042700Z-3dda4c`; 0.35.2
`052752Z-141e98`, `052757Z-161123`, `052809Z-14258d`, `052821Z-34eba1`, `071253Z-314524`, `071306Z-0f7f64`; again 0.30.28 on box 16 `113949Z-16e247`,
`113952Z-02de57`.

**Not taken, and why:** 0.30.28 on box 15 (the ticket's Decision: step 3 measured the same cost with both readers); 18101
with 0.35.2 guidepup; 18100.

**The goal, no page slower than today, is missed**: guidepup 18514, and ours on 18101, 18160, 18506 and 18514. No
production change is asked for.

### The seconds saved, the `focusContext` reading and the probes

- **The load step 3 removed saved nothing on these pages.** It is skipped only when the reload after a walk gives the
  keyboard back by itself. On 0.35.2 `keyboardReturn` says `bringToFront` in all 84 cases seen, and on 0.30.x `reload` in all
  42. Why a new profile's reload does not give it back was not looked into. Times beside step 3's 0.33.1 agree: 18158 and
  18160 are within 2 s on both readers.
- **`focusContext`** reads the same on 0.35.2 as on 0.30.x on every page compared, but 18662: 0.30.x always names one
  control there, and 0.35.2 names one of several from capture to capture. It is not one of the compared lists.
- No probe was reported as not observed in any 0.35.2 capture.

### The notice in a new profile

Edge says "Send feedback button removed from toolbar" in new profiles, and it was taken for a page's title or for proof of
speech.

**No setting that stops it was found.** Once Edge has done that cleanup, a capture profile holds
`toolbar_declutter.new_user_cleanup_triggered` and `toolbar_declutter.undo.last_time`. The seed on box 16 was given the
first, then both, and Edge did it again:

| Seed on box 16 | Our captures whose record holds the notice | Jobs |
|---|---|---|
| as made | 3 of 3 | `095145Z-03e5a6` |
| the first setting | 10 of 10 | `101117Z-35afda` |
| both settings | 3 of 3 | `112706Z-1cbfb2` |

A capture profile copied from the seed with the first setting held a new `undo.last_time` afterwards. The 10 guidepup
captures with the first setting (`101120Z-1e0caf`) record no notice; guidepup keeps no speech from between keys, so that
says nothing. All 16 captures of ours had the right title. The worker makes its seed as before, and the box's seed was
restored.

What is left to try is Edge's `UserFeedbackAllowed` policy (`SOFTWARE\Policies\Microsoft\Edge`), which turns Edge's
feedback feature off. Its page does not mention the toolbar button, and it was not tried on 0.35.2: it changes a box's setup.
It was tried later and stops the notice (below).

Our NVDA attributes the notice to the title key, with the same cause and source as the title. The add-on now says whether a
key's script made each utterance (`inScript`, add-on run `52270420110`), and the worker takes the title and the current
line only from those. guidepup gives no such signal, so **with guidepup nothing stops the notice being taken for the
title**. Neither the add-on build nor this worker change had run on a box then; both ran later with 0.36.4.

It does not explain the long 18514 capture: all ten captures of that job pair record the notice before the first key.

### The self-agreement gate on 0.35.2 was cancelled

The gate was run on 0.35.2 (`071318Z-0ce39e`) and cancelled when the notice fix was asked for: the gate that counts runs
on the release with the fix. It has since run on 0.36.4 and passed, under [the figures for the production decision](#the-proof-and-the-figures-for-the-production-decision-2026-12-28-and-29-0364).

### The boxes

Boxes 7, 13 and 15 went back to 0.30.7 (read back) as each one's work ended. Boxes 6, 11, 12 and 14 were given to A11-1050
on 0.35.2 with the add-on, which puts them back. Box 16 was last: our add-on removed, the seed restored, and
back on 0.30.7 (read back, ready).

## Step 4: where the slower pages' seconds go

From the same captures as the times above (no new job). A "load" is one reload of the page inside a capture: settle,
prepare, calm. "Start and wait" is the time to the first read plus the time outside the capture's own marks.

| Page, backend | Slower by | Page loads | Start and wait | Everything else | The change below removes |
|---|---|---|---|---|---|
| 18101, ours | +12.3 s | +10.4 | +3.6 | -1.7 | nothing |
| 18160, ours | +10.0 s | +11.7 | +2.5 | -4.2 | about 4.0 |
| 18506, ours | +7.4 s | +7.6 | +3.5 | -3.7 | about 4.3 |
| 18514, ours | +16.6 s | +15.4 | +2.7 | -1.5 | nothing |
| 18514, guidepup | +16.7 s | +17.2 | +0.3 | -0.8 | nothing |

The last column is the `focusContext` load of the 0.35.2 captures, which the change was expected not to make. Measured
since on 0.36.4: that saving did not happen. The load was made on 18160 (the watch saw `dom` and `frames` change) and on 18506 (`tab-count`).

### Why a new profile's reload did not give the keyboard back

No reload did. In 0.30.x the reload ended with NVDA+F5 on a reused window, and the guard before that key brings the page
to the front when it does not hold the keyboard (`pressRefreshKey`). `keyboardReturn` then said `reload`. A capture's own
window never presses the key, so the same page stayed without the keyboard until the `bringToFront` after the load.
That load was then not used by `focusContext`, which loaded the page again: 3.1 to 4.5 s.

**The change:** the window is brought to the front first and the page loaded after it, so the load is one nothing has
focused and `focusContext` starts on it (`takeKeyboardBack`). Where the page does not hold the keyboard at the load's end,
it is brought forward again and `focusContext` loads its own, as before. `CAPTURE_PROTOCOL_VERSION` is 64.
**Seen on a box since (0.36.4):** on 18100, 18106 and 18108 the page held the keyboard after `Page.bringToFront` and the
load, and `focusContext` started on that load. Where it does not, `keyboardReturn` followed by a reloading
`contextStartReload` shows it.

### What stays, with its cause and its seconds

- **Three loads more on a page whose walk stays in it** (18101, 18514): before `focusContext`, before `focusReveal` and
  before the presses, 3.2 to 6.3 s each. Each probe is owed a page nothing has focused. Since protocol 65 a load is left
  out where the page is as loaded (below); on 18101 and 18514 none of these was left out.
- **The wait for the next start** (2.5 to 3.6 s more than before on our NVDA, with the shorter start taken off): a capture
  that follows another at once waits 5 to 8 s for the last NVDA and Edge to end and the next to start (NVDA 3.4 to 4.4 s,
  Edge 1.4 to 1.5 s, one after the other, as NVDA starts before Edge). A capture after a pause does not wait.

## Step 4: a load is made only where the page is not as loaded (protocol 65)

The ticket's Decision of 2026-12-28 on the three loads. Every load is followed by a watch (`src/page-state-watch.ts`).
Before `focusContext`, `focusReveal` and the presses, focus and scroll are put back and the watch is asked what changed.
One function decides for all three, `reloadUnlessAsLoaded` (`src/walk-start-reload.ts`). It leaves a load out only where
the watch answers that nothing changed. No watch, a question that failed or no answer: load. This replaces step 3's own
rule for `focusContext` after `keyboardReturn` (`loadedBy: "keyboardReturn"`): the watch of that load is asked like any other.

- **Read:** DOM mutations (open shadow roots too), the address, window and inner scroll, the focused element, the selection,
  form and media state, style-sheet rule counts, open popovers and modals, and `input`, `change`, `submit` and `toggle` events.
- **Never skipped:** a page with a frame, or with a custom element that has no open shadow root (it may hold a closed one);
  a page whose tab-stop count changed; a capture that began in a dialog; a keyboard that left the page; a signal that could
  not be read. A load that failed is not watched.
- **In the record:** `contextStartReload`, `revealStartReload` and `pressStartReload` carry `changed`, the signals that
  differed, and `skipped: "pageAsLoaded"` where no load was made. A `pressStartReload` for which no load was owed (no focus
  probe ran) carries neither.
- **Not shown by any reading:** what a page's script keeps in variables, storage or timers, a closed shadow root on a
  plain element, a style rule rewritten in place, a running animation and a canvas. A change a handler makes later than the question is not seen either.

### The proof, and the figures for the production decision (2026-12-28 and 29, 0.36.4)

**The proof passed on both backends.** 18101, 18160, 18506 and 18514 have no pairs of 5: the capture leaves no load out on
them, so both settings run the same steps and a pair could only show how alike two captures are, which the self-agreement
gate measured on 65 pages (99.85%). On the pages where loads are left out (18100: 3 a capture, 18106: 2, 18108: 1), 5 captures with `loadBeforeEveryProbe: true` and 5
without gave the same `focusContext`, `focusReveal`, `formChanges`, `stateChanges` and `postSubmitFields`, unit for unit,
apart from `baselineWaitedMs`. The load is left out. With our reader it saves 10, 6 and 3 s a capture (median); under
guidepup the seconds were not timed.

**Seconds a capture on the same box**, median (lowest to highest), captures. 18101 and 18160 on one box, 18506 and 18514 on
another:

| Page | 0.30.7 (production), guidepup | 0.36.4, guidepup | 0.36.4, our reader |
|---|---|---|---|
| 18101 | 327 (327 to 327), 2 | 330 (330 to 330), 2, +1% | 168 (168 to 168), 2, -49% |
| 18160 | 469 (469 to 469), 2 | 448 (448 to 448), 2, -4% | 224 (223 to 225), 2, -52% |
| 18506 | 417 (416 to 418), 2 | 379 (379 to 379), 2, -9% | 197 (197 to 197), 2, -53% |
| 18514 | 329 (328 to 330), 2 | 343 (340 to 346), 2, +4% | 169 (169 to 172), 3, -49% |

The goal (no page slower than today) is missed under guidepup on 18514 (+14 s) and 18101 (+3 s). 18122 was not timed.
One capture with our reader on 18506 failed ("NVDA's main thread did not answer in 2000 ms") and was taken again.

**The self-agreement gate passed** (job `fj-20261228T204436Z-24d122`, guidepup, frozen pages): 99.85% overall (13583 of
13604), 99.91% on `focusOrder` (5721 of 5726), 65 pages, 130 of 130 captures, 0.01% incomplete, `CORRECTNESS: ok`. The gate
of 0.30.7 gave 99.91% and 99.91%. Our reader was not gated.

**Edge's "Send feedback button removed from toolbar"**, 10 captures of 10 pages a backend: without a policy our reader
recorded it in 10 and guidepup in 0 (guidepup records no speech between keys); with the Edge policy `UserFeedbackAllowed`=0,
0 and 0. The policy is in a11ign/control#260, to go live with the clean start and not before it.

Production stays on 0.30.7 until the owner has decided on these figures.
