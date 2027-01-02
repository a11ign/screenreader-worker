# The worker's own tests and diagnostics (A11-1258)

Nine small faults noted by other tickets. One section a part, as each stood on 2 January 2027.

## 1. The fatal-error handler in any importer: mended

`src/server.ts` installs the `uncaughtException` / `unhandledRejection` handler only as the entry point, as it does the
signal handlers. `src/server-entry.test.ts` imports the server in a child process, throws, and reads the child's own error.

## 2. js-dialog-watch tests time out on a loaded host: left, not reproduced

`src/js-dialog-watch-cold-launch.test.ts` and `src/js-dialog-watch-run-capture.test.ts` ran 10 times on the agents host,
pinned to one core shared with five busy loops: 10 of 10 passed, 4 tests each, 28 to 33 s a run. With no failure there is
no cause to mend, and a longer limit would hide one nobody has seen. The one failure on record is A11-1021's, of
27 December 2026.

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
