# The worker's own tests and diagnostics (A11-1258)

Nine small faults noted by other tickets. One section a part, as each stood on 2 January 2027.

## 1. The fatal-error handler in any importer: mended

`src/server.ts` installs the `uncaughtException` / `unhandledRejection` handler only as the entry point, as it does the
signal handlers. `src/server-entry.test.ts` imports the server in a child process, throws, and reads the child's own error.

## 2. js-dialog-watch tests time out on a loaded host: one mended, the one on record not reproduced

`src/js-dialog-watch-cold-launch.test.ts` and `src/js-dialog-watch-run-capture.test.ts` ran 10 times on the agents host,
pinned to one core shared with five busy loops: 10 of 10 passed, 4 tests each, 28 to 33 s a run.

CI then failed one of them on this ticket's pull request (run 53280086424, 2 January 2027): "not handed on before the
30 s are up". The load bound starts before the navigation, and the test counted its 29 s from the request for the
page's picture, so a host more than a second slow between the two found the page already handed on. A server that takes
1.5 s over the page makes the old test fail with the same words. The test now counts from `browserAnswering`, which is
before the bound starts, and keeps that delay. The bound itself is unchanged.

A11-1021's failure, of 27 December 2026, was another test of the same file and was not reproduced: left, since a longer
limit would hide a cause nobody has seen.

## 3. Held pages' key bound: gone (A11-1104)

`HELD_KEY_CALL_BOUND_MS` (`src/page-clock-session.ts`) is attached as `heldBoundMs` to every press of a held page, and
`withTimeout` (`src/capture-setup.ts`) takes the longer of the two bounds. `src/page-clock-session.test.ts` holds it.

## 4. 18170's network idle: mended

Chromium does not report the end of a second, identical fetch of `/orchestra/home/graphql/Location/…` (answered 412),
although all of its `Content-Length` has come. The guard now ends a request once that many bytes have come over the
wire. On Linux Chromium without NVDA, the `frozenPage` mark's `idle` on the lab page server's page 18170, two runs each:

| | `waitedMs` | `timedOut` |
|---|---|---|
| `main` (c4d5522) | 10532, 10521 | true |
| with the change | 2016, 2019 | false |

Both are the sum of the preparation's two idle waits. A request whose answer names no length still waits for its end.

## 5. `box-errors.json` not ignored: mended here

Both names are in `.gitignore`. The same for a11ign's is the ticket's step 3.

## 6 and 7. Which NVDA node a last line came from: the option and its reader

`ownTreeRecording: true` turns the add-on's `treeRecording` on, and `scripts/last-line-nodes.ts` names the nodes. NVDA
says a line before it moves the cursor there, so each line has two places: `node`, where the cursor stood as it was said,
and `wentTo`, where its key left it, read from what the NEXT key's script found. A line with no such key after it (the
capture's last, or one followed by a silent key or a key NVDA runs no script for) says so under `wentTo`. Not yet run on a box: that is the ticket's step 4, after a release.

## 8. The add-on's 64-buffer bound: the ticket's step 2

In `a11ign/nvda-speech-stream`.

## 9. Edge 0xc0000005 with no faulting module: left

`atomaut monitoring logs --match=browser-crashed --since=96h`, read 2 January 2027, 08:23 UTC: seven `exit=0xc0000005`
lines from 30 December 10:39 to 31 December 10:07 UTC, none with a module. The one line with a module
(31 December 12:19, `exit=0x80000003`, `msedge.dll`) is the crash asked for on box 9. There is nothing to decide a cause
from until a real line carries a module.
