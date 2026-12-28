# Every capture starts clean, and is no slower than today (A11-1046)

The plan has four steps: time each part and remove the worker's own waits (this one), measure and build the clean
start, try the modes and keep the fastest proved clean, then the proof, the time and the gate. A box runs only a
published release, so step 2 measured on step 1's (0.31.0) and its own build is not measured yet: that is step 3.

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

### Still to do in step 3

Time each page again, on the release that holds this change, with that add-on build on the box of our NVDA. That run
is also the first time either the build's `documentApi` or the failed UIA read is seen on a box.
