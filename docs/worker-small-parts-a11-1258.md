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
capture's last, or one followed by a silent key or a key NVDA runs no script for) says so under `wentTo`.

### On a box (step 4, 2 January 2027): the extra last line of 18120 and 18124 has its node

Worker 0.55.0 (trial, trial core `001316af`) on `a11y-worker-15`, Edge 156.0.4314.42, NVDA 2026.3.2, with the installed
add-on of run 52845626691 (commit `ccba0b1c`).

- Smoke, 18100 and 18114, `frozenPage: {}`: `fj-20270102T153744Z-0eec3a`, `a11ign-gate-report` (screenreader-fleet 0.18.3)
  against `fj-20261231T072124Z-2cdeb7`: 2 captures, 0 failed, `withStructure` 2, `CORRECTNESS: ok`.
- 18120 and 18124, one capture each, `ownTreeRecording: true`, 600 steps, probes typing and dialog:
  `fj-20270102T153751Z-02a39b`. Both transcripts end with the copyright line and then `blank`.
- The captures hold the pages' text and stay on the agents host, in `~/.local/share/a11ign/a11-1258/`.

**Where the extra line is, the same on both pages:** a text leaf that is a direct child of the document itself, after the
last element.

| | 18120 | 18124 |
|---|---|---|
| role | the document's (`15`): the text belongs to no element, so it has no tag, ID or ancestors of its own | same |
| place | child 4 of 4 of the document, after three `div`s; the third holds the `footer` (`contentinfo`) | same |
| content | one whitespace character, at offset 2514, the buffer's last | one whitespace character, at offset 2851, the buffer's last |

The copyright line is the last `p` inside that `footer`. A script that names elements cannot reach the leaf, which fits
what A11-937 found. What makes Edge expose it, and the rule by which NVDA makes a line of it, were not read from source.
A ticket for Foresay is asked for through `writer-request.json`.

**Reading the script's output for this.** A read-through ends by saying `blank` again at the end of the document, so the
last 3 lines of the `downarrow` run are those repeats, not the first `blank`. Their `node` and `wentTo.node` are the leaf
above, at the same offset.

**The 64-buffer bound was reached** late in both captures (`cut.documentFull` 2 on 18120 and 3 on 18124, of 103 and 105
buffers sent), so some lines after the typing probe say `a bound left the buffer out`. The lines above are from early in
the capture. An add-on of run 53285203757 or later keeps 512 (see part 8).

## 8. The add-on's 64-buffer bound: gone (A11-1296)

`a11ign/nvda-speech-stream` keeps 512 buffers of one document, not the planned 256. Step 2 adds only a test of that bound.

## 9. Edge 0xc0000005 with no faulting module: left

`atomaut monitoring logs --match=browser-crashed --since=96h`, read 2 January 2027, 08:23 UTC: seven `exit=0xc0000005`
lines from 30 December 10:39 to 31 December 10:07 UTC, none with a module. The one line with a module
(31 December 12:19, `exit=0x80000003`, `msedge.dll`) is the crash asked for on box 9. There is nothing to decide a cause
from until a real line carries a module.

## The browser tests' port and poll test (added by the ticket's Decision of 2 January 2027)

Several test files made a DevTools port from their process id, so two test processes could ask for the same one, and
`browser-tests` failed by chance. `src/test-port.ts` is now the one rule: a process holds a listener 10000 above its
port for as long as it lives, and `rstest.config.ts` gives each test file its port. `src/test-port.test.ts` starts two
processes that ask from the same port and compares what they got. Two Windows tests name a fixed port each and are not
changed.

The poll test of `src/held-timers-cdp-loads.test.ts` runs the opening move alone.

**The four `held-timers-cdp-hidden` failures of #319's review are not mended by the port rule.** A Chromium whose port is
taken does not exit: on Linux it logged `bind() failed: Address already in use` and was still running 6 s later. The same
four tests do fail with "Chromium exited with code null before opening its debugging port" when the headless shell can
start and full Chromium cannot: reproduced with `HOME` not writable and `A11Y_TEST_CHROMIUM` naming the shell. They are the
file's only users of full Chromium. That the reviewer's host was like that is inferred, not observed. With a writable
`HOME` the four pass.
