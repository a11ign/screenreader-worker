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
time for them. `cleanStartMode` (`in-capture`, `browser-ahead`, `both-ahead`, the default) says how much is made ahead, for
step 3's trial. Each result's `cleanStart` says whether its start was prepared and how long each part took.
