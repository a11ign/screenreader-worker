# Every capture starts clean, and is no slower than today (A11-1046)

The plan has four steps: time each part and remove the worker's own waits (this one), measure and build the clean
start, try the modes and keep the fastest proved clean, then the proof, the time and the gate. **No figure here has
been measured on a box yet:** a box runs only a published release, so step 2 measures on step 1's.

Step 1 changes nothing a capture reads, so `CAPTURE_PROTOCOL_VERSION` stays.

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
