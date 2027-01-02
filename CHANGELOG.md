# @a11ign/screenreader-worker

## 0.56.2

### Patch Changes

- 6a4fd14: The Tab walk follows the focus into every frame, so a walk after a reload whose first stop is in a cross-origin frame, or in
  a frame inside a closed shadow root, confirms its start instead of failing `focusOrder` (A11-1275). Capture protocol 77.

## 0.56.1

### Patch Changes

- 8e76e5f: The `focusReveal` probe's walk stops where focus leaves the page, so a browser control is no longer credited with a reveal (A11-1272).

## 0.56.0

### Minor Changes

- 8cc14e0: `pageTimeline` also takes a window of capture marks, `{ "from": "<mark>", "to": "<mark>" }`, so a long capture's record can hold
  the sweep or the route change asked about. Each `rendererMemory` mark says what the worker's own node process holds. A
  frozen page's idle wait no longer counts `blob:`, `data:` and `about:` requests, and the `browseBufferFresh` mark no longer claims a
  new window was launched (A11-1245).

## 0.55.0

### Minor Changes

- 675126d: A frozen capture's page is as high as an ordinary one: every capture's Edge is started with `--test-type`, which leaves out the warning
  bar that `--host-resolver-rules` brought. The window is sized on `about:blank?held`, so no renderer leaves while a page timeline is traced and
  its read no longer waits 5 s. Capture protocol 75 (A11-1302).

## 0.54.0

### Minor Changes

- 6065d34: A capture asked for the tree record (`ownTreeRecording: true`) now says whether the record is whole: a `treeRecording`
  summary in its answer and diagnostics, and the order of events in `ownNvdaRecord`. The add-on build of run 53285203757 is
  listed as taken (A11-1296).

## 0.53.0

### Minor Changes

- e463376: A capture request may carry `ownTreeRecording: true`: our NVDA's add-on records the buffer each key was read from, and
  `scripts/last-line-nodes.ts` names the node behind the last lines of each sweep. A frozen page's preparation no longer
  waits out its limit on a request whose whole body has come and whose end Chromium never reports (A11-1258).

### Patch Changes

- e463376: Importing the server no longer installs its fatal-error handler, so a test keeps its own error (A11-1258).

## 0.52.0

### Minor Changes

- d812ae9: A form-field or landmark list that found nothing where the page may hold one is asked again from the top, and a page that is
  one heading, link or graphic lists it from the line NVDA reads. A `visibility: hidden` `aria-modal` element is no longer an
  open modal. Capture protocol 74 (A11-1250).

## 0.51.0

### Minor Changes

- ab25ac8: The window has its last size before the page is opened, so no `resize` reaches the page from the worker. The record
  gains the `windowSized`, `viewportAtEnd` and `viewportChanged` marks, and the capture protocol is 73 (A11-1262).

## 0.50.1

### Patch Changes

- 0f8c345: A held page's clock (`frozenPage.holdTimers`, experimental) now stands while the page is loading something it can act on:
  for up to 10 s a load and 10 s in all for one preparation or input. A page therefore acts on a load at the same page time
  on every load. The `timersHeld` mark gains `loads` (`waitedMs`, `givenUp`, `endless`), and a key call of a held capture is
  given at least 37 s (was 17 s). **Held captures made before and after this change are not to be compared.** Nothing
  changes without `holdTimers`.

## 0.50.0

### Minor Changes

- 7435501: The worker reads a page once it is drawn, and does not press keys the page hears without need. A page is settled when its
  headings, links, graphics, landmarks and tab-stop count have not changed for 1,500 ms (at most 12 s); two equal reads
  400 ms apart let half-drawn pages be read. The housekeeping Escape is held while our NVDA is in browse mode, where NVDA
  sends it on to the page, which may pause its videos or close a notice. Capture protocol 72: records of protocol 71 and
  older may differ.

## 0.49.0

### Minor Changes

- a8e963c: The Tab walk goes on past media, date and time controls and closed components (A11-1257). Capture protocol 71.
  
  - A stop inside such a control is named by the part that has the focus, so its stops no longer look like one element that holds Tab.
  - A stop whose part cannot be named has no identity, and the walk decides by NVDA's words there.
  - A control that does keep Tab still ends the walk `stalled`.

## 0.48.0

### Minor Changes

- f0f217f: With `frozenPage.holdTimers` (experimental, off by default) the frame callbacks that are due run in one pass, as a browser's frame runs them, so a page whose own tasks keep asking for frames no longer voids as `framesPiledUp` for that alone (A11-1251). Do not compare held captures from before and after this release.

## 0.47.0

### Minor Changes

- 40853a0: A capture that went wrong says so (A11-1244). Capture protocol 70.
  
  - `focusContext` no longer records the browser's own control as the page's.
  - A renderer crash on the reload is named, not "the document did not hold the keyboard".
  - The structure self-check fails an empty capture of a page an `aria-modal` dialog seals, as it does a native modal's.
  - The line read asks NVDA whether repeated lines are the bottom, and ends `repeatUnconfirmed` where it gets no answer.
  - The `sealedModal` mark says whether the page was still sealed after the entry (`sealedAfter`).
  - Tab stops in open shadow roots are counted.

## 0.46.3

### Patch Changes

- ff19750: A Tab walk made after the page was loaded again now confirms its start before it records a stop, for both readers: NVDA puts its cursor back where it was before a load of the same address, and its Tab went on from there. A start that cannot be confirmed in three tries makes `focusOrder` a failed observation instead of a finished walk. The `focusOrder` mark gains `startConfirmed` and `loop` (the run a walk that goes round repeated). Capture protocol 69 (A11-1220).

## 0.46.2

### Patch Changes

- a616c6d: A press walk that ends `focusModeStuck`, `browseModeNotEstablished`, `placeLost` or `silent` with a field never offered, or after a field sweep that was itself cut short, now says `observed.stateChanges.failed` (and for the form channels, with `probeForms`), so it does not read as "no control changed" (A11-1219).

## 0.46.1

### Patch Changes

- 86fdd14: A crashed Edge now says which module ended it: before the profile is removed, the exception code, the faulting module, its version and the offset are read from Edge's own dump, into `earlierAttempts[].crash` and the box's `browser-crashed` entry. Every step of the keyboard's return after a Tab walk leaves a `keyboardReturnStep` mark, and a request field `walkReturnLoop`, for finding causes only, repeats the walk and that return alone (A11-1183).

## 0.46.0

### Minor Changes

- 7ab21d3: A capture that names no `screenReaderBackend` is read by our own NVDA, not guidepup (A11-933). A worker without our NVDA refuses it with `own-nvda-not-installed`. `"guidepup"` still picks guidepup, and `A11Y_SCREEN_READER_BACKEND=guidepup` in the worker's environment makes it the default there. A deploy takes our NVDA's build 52845626691, whose garbage collector runs on NVDA's main thread alone.

## 0.45.0

### Minor Changes

- 2a0e691: Our NVDA is started with its log at INFO, whatever the configuration it copies says, so that a freeze or an error of NVDA's leaves a line. The `edgeFrozen` mark says `log-off` for a log the configuration turned off, which it had told as `not-frozen`.

## 0.44.0

### Minor Changes

- 8ac7fc6: The `edgeFrozen` mark now says where NVDA's own threads were, when NVDA stood still as well: `nvda` holds the last stack listing NVDA's watchdog wrote, as module, line and function names only.

## 0.43.0

### Minor Changes

- 2ac2d8a: A frozen Edge (its process runs, its DevTools port is silent) now fails the capture as `edge-frozen` within a minute and is taken again on a fresh Edge, with an `edgeFrozen` mark saying whether its window is hung, what its thread waits for and which DevTools calls were open. `/health.recentErrors` tells it as `edge-frozen`.

## 0.42.0

### Minor Changes

- c04c9e7: The release says which fields a capture request may hold: `CAPTURE_REQUEST_FIELDS` of
  `@a11ign/screenreader-worker/request-fields`, with `FIELDS_WITHOUT_EFFECT` for the two that are accepted and change nothing.
  The worker still ignores a field it does not know; the fleet can now refuse one before a box is used (A11-1160).

## 0.41.0

### Minor Changes

- 4749021: A capture whose browser ended or stopped answering is no longer answered as a capture (A11-1151). It fails as `browser-lost`,
  which the worker takes again once on a new browser. A `browser-crashed` entry of `/health`'s `recentErrors` now also says
  `exitCode` (`"0xc0000005"`, or `null`) and `during` (`waiting`, `capture` or `closing`). What a capture records is unchanged.

## 0.40.1

### Patch Changes

- 036c0d5: A dialog in a frame is no longer dated late by however long its report takes to arrive: each frame document's clock offset is measured and the page's own time is used, so the event keeps the right `atMs`, `step` and order (A11-1140).

## 0.40.0

### Minor Changes

- 13ef12c: For finding causes only, a request can also record what the page did (`pageTimeline`, off unless sent): keys, focus, listeners, media, timers and changes, and pointer events, on the clock of the capture's keys (A11-1138).

## 0.39.12

### Patch Changes

- 5a9d4ae: Our NVDA counts speech that comes late for the key it answers: a key logged `""` takes what NVDA says before the next
  key, however long after (A11-1133). A press that cannot be settled is recorded as not measured, never `""`. Protocol 68.

## 0.39.11

### Patch Changes

- 2b2c9fa: On a page whose live region never stops, the second of the dialog probe's two Escapes no longer records the page's own text as what Escape announced, and the live-text log is marked before the route probe's link can replace the document (A11-1122).

## 0.39.10

### Patch Changes

- b414b53: A deploy knows our NVDA's add-on build 52580393905, whose keys carry their physical key, so a page reads `KeyboardEvent.code`
  (A11-1130). Build 52333225670 is still taken: what a release needs from the add-on has not changed.

## 0.39.9

### Patch Changes

- ff1b5f3: This changes what a capture records. When the press on the followed link, or a read after it, times out or throws, `routeChange` now holds `announced: null` with `error: "not measured: <message>"` and no `navigated`, in place of `announced: ""`, which is what a silent page gives. Titles, headings and `nextFocusAfter` are kept. `observed.routeChange.failed` is now set when the wait asked by `pressEnd: "signals"` reaches its guard too. Capture protocol 67. This release is for trial boxes until the fleet's pin is moved on purpose.

## 0.39.8

### Patch Changes

- 2c36fc0: For measuring only, a request read by our own NVDA can pace its keys to another capture's moments (`ownPace`, off unless sent) (A11-1126).

## 0.39.7

### Patch Changes

- df4b61e: Our own reader no longer waits 5 s where NVDA has no document: it asks where the focus is and ends on what NVDA says, and
  reaching the limit is an error with its reason. The page is brought to the front before NVDA is asked, and Control before
  an Enter no longer waits a second for a `cancel` that is not coming (A11-1116).

## 0.39.6

### Patch Changes

- c2f2c4b: `ownFocusPlace: "wait"` is taken out (it is now a 400); `"record"` stays, without the wait's fields (a step's `endedBy`, and the totals `waits`, `waitedMs` and `ceilings`). The missing "off screen" on 18633 was the page standing differently, not a late browser tree (A11-1124).

## 0.39.5

### Patch Changes

- 183a3e6: Our own NVDA reader can record, or wait for, the browser's tree agreeing with the page about "off screen" before NVDA+Tab (`ownFocusPlace`, off by default), and both readers record where the focus stood after each Tab (A11-1124).

## 0.39.4

### Patch Changes

- 70bed02: On a page whose live region never stops, our own NVDA reader no longer takes the page's speech as a key's answer or waits for silence before Enter, and every probe whose walk fails says so (`failed`, `notReached`) instead of reading as a page with nothing there (A11-1122).

## 0.39.3

### Patch Changes

- 2c1e7df: A page whose renderer crashes while it loads now fails at once with a new fault, `page-never-answered`, and is tried once more on a new browser and NVDA (A11-1120). So does a page that gives no reply after the 30 s load limit. Before, the capture went on for about 80 s and ended `page-not-calmed`, which was not retried.

## 0.39.2

### Patch Changes

- d7d9eef: guidepup's NVDA is not pressed for its mode when its last mode sound was browse mode, or it has played none since it
  started: a press from browse mode moves the page's focus. The restore mark then says `provenBy: "lastModeSound"`.

## 0.39.1

### Patch Changes

- 777fc7c: guidepup's NVDA is asked for its mode with NVDA+Space and answers with its mode sound, in place of NVDA+F5: the question
  never reaches the browser and does not wait for NVDA to stop speaking. A `browse-mode-not-proven` failure says why.

## 0.39.0

### Minor Changes

- a3d33a4: A held page's zero-delay run ends: it takes only what is due when it starts, so a page that spins on the clock can no
  longer keep every later move from starting.
  
  A move that reaches its ceiling in a document with over 1,000 frame callbacks waiting voids the capture as
  `framesPiledUp` instead of `ceiling`.

## 0.38.3

### Patch Changes

- 8f6a657: Removes the `browseModeWayBack` request field, which was there for one reading on a box (A11-1112).

## 0.38.2

### Patch Changes

- 2c6edfb: An `own` capture's key also waits while text is put in, taken out or changed in length before the line it reads: such a change
  moves NVDA's place in the page, and links were passed over (18180).

## 0.38.1

### Patch Changes

- 5c3a219: After any probe the worker brings NVDA back to browse mode in the page's own document, also when the focus was left in a
  frame or in the browser's own tab bar (A11-1112). It brings the page to the front, takes the focus out of the frame, and
  only then presses NVDA+Space, once, where NVDA has no mode. An NVDA+F5 that reloaded the page is no longer read as focus
  mode. Browse mode is not proven while a frame has the focus.

## 0.38.0

### Minor Changes

- 4d56cd6: With `frozenPage.holdTimers` (experimental, off by default) a page with a frame Chromium does not render, or one whose scripts cannot run, no longer ends its moves at their ceiling (A11-1104). `void` and `unprompted` in the `timersHeld` mark changed their meaning: `keptChanging` is judged for each document, a later preparation starts the change watch again, and an input's ceiling is 5 s instead of 2 s. Do not compare held captures from before and after this release.

## 0.37.4

### Patch Changes

- cb7864e: Our NVDA is no longer asked where the next key reads when only its buffer was updated (our own Tab moving the focus) and the
  page changed nothing and holds nothing drawn that could hide a change (A11-1091).

## 0.37.3

### Patch Changes

- 6992d80: Our reader: what the page puts in, or an image still loading, now holds a key when it is read between the current line and the next, in any column (A11-1091).

## 0.37.2

### Patch Changes

- 3cbba1c: `ownNvdaRecord` keeps what was asked before each key of our NVDA (`question`), and a scroll the page watch had already
  had the event of 50 ms or longer ago no longer holds the next answer for two more frames (A11-1091).

## 0.37.1

### Patch Changes

- f65350e: Each capture's diagnostics now say what held the box's memory (A11-1095): a `boxMemory` mark with `freeMb` when the capture starts, and on each `rendererMemory` mark `freeMb`, `programs` (the 6 largest by image name), `tracked` (Edge, NVDA and node, however small) and `programsMb` (all of them). `/health.browserMemory` gains `largestProgram`. The process list is the same one PowerShell call, now of every process; only the capture profile's browser processes can still be ended. No `CAPTURE_PROTOCOL_VERSION` change.

## 0.37.0

### Minor Changes

- c5cf168: With our NVDA, a key now waits until the page near what it reads, and NVDA's buffer, have caught up, and after a load until the whole page has. A still page is not waited for. The waits are recorded in `ownNvdaRecord` (`caughtUp` on a step, `catchUp` for the capture). `ownCatchUp: false` turns the rule off, for measuring only. It needs an add-on build whose `hello` says `nearLine` (run 52333225670); an older one is refused as `own-nvda-build-outdated`. Capture protocol 66.

## 0.36.4

### Patch Changes

- 938d53f: Before `focusContext`, `focusReveal` and the press step, the page is loaded again only where it is not as its last load left it: focus and scroll are put back, and DOM changes, address, scroll, selection, form values and input events are compared. Each load's mark says what differed, or `skipped: "pageAsLoaded"`. `loadBeforeEveryProbe: true` makes every load, to compare the two. Capture protocol 65 (A11-1046).

## 0.36.3

### Patch Changes

- 2b5f4c0: After a Tab walk that left the page, the window is brought to the front before the page is loaded again. Where the page then holds the keyboard and no key probe ran, `focusContext` starts on that load instead of loading the page a second time (A11-1046).

## 0.36.2

### Patch Changes

- f3f9148: A browser notice is not taken for the title or the current line: our add-on says whether a key's script made each utterance, and the worker takes those two from such speech only. It needs add-on build run 52270420110 or later.

## 0.36.1

### Patch Changes

- 33e1157: A sweep goes back to its place when the page moves the focus to any element, not only a field or a cross-origin frame
  (A11-1080), and reads again the row that move left in doubt. A walk that cannot settle it ends `placeLost` and says the list is
  incomplete. `CAPTURE_PROTOCOL_VERSION` 62 -> 63, so cached captures are taken again.

## 0.36.0

### Minor Changes

- b3e985f: A request may ask that the wait after a press end on the browser's and NVDA's own signals (`pressEnd: "signals"`, with our NVDA) and read every utterance of the press, and may measure what came after (`pressEndCheckMs`). Each press leaves a `pressWait` mark. Without the fields the waits and the recorded values are as before. Capture protocol 62.

## 0.35.3

### Patch Changes

- 8e7de25: A capture that read nothing of its page no longer answers 200 (A11-1076, A11-1073). Two new faults, both retried once: `page-never-drew` (the load event did not come and the HTML was still arriving, or the browser shows nothing) and `page-not-read` (no line, or only the title, the address and `blank`, while the browser has content). `CAPTURE_PROTOCOL_VERSION` 60 -> 61: an earlier capture may be of a page that never drew or was not read.

## 0.35.2

### Patch Changes

- 45684fa: After a Tab walk that left the page, `focusContext` no longer loads it a second time, and our NVDA now needs an add-on that says `documentApi` (run 52179708849). `CAPTURE_PROTOCOL_VERSION` 60.

## 0.35.1

### Patch Changes

- e084c77: The trial request field `cleanStartMode` is removed (A11-1046). The trial chose `both-ahead` for both screen readers, which was already
  the default, so a request without the field is unchanged; a request that sends it is accepted and the field does nothing.
- a8d1fcf: A capture NVDA read through UIA, not from a virtual buffer, now fails as `read-through-uia` and is made again (A11-1046). It is known from NVDA answering the frame key "Not supported in this document", on either backend, and from our NVDA's add-on, on a build that says which API it reads through.

## 0.35.0

### Minor Changes

- 053bb27: A Tab walk that still gives stops is no longer failed by the clock: a walk that has ended is recorded, a press that does not answer within 30 s fails the capture (`focus-walk-deadline`), and the hard timeout is 720 s (was 520 s), so a full walk of 150 stops fits after a late start. A client has to wait up to 780 s for an answer (A11-1071).

## 0.34.0

### Minor Changes

- 613d5aa: `/health` tells the errors only the box knows as `recentErrors`, the newest 50 of `[{ id, at, kind, reader }]`: a reader or
  browser that died or did not start, a crash of the server itself (read from the launcher's `server.log` at start) and a disk
  under 5 GB free. They are kept in `box-errors.json` beside the log, at most 200, and hold no message or page address
  (A11-1061). What a capture records is unchanged.

## 0.33.1

### Patch Changes

- b3828ea: NVDA now starts before Edge, in the capture and in the pair made ahead, as it does for a person (A11-1046): an Edge that NVDA
  found already running was read through UIA in 4 of 54 trial captures, with other lines and lists. The trial mode
  `browser-ahead` is gone. A frozen-page capture of a page with a worker or a stream no longer waits the whole idle limit on
  every load: the guard matches a worker script's end to its request, ignores `EventSource` streams, and does not wait again
  for a request that outlasted a whole wait. `CAPTURE_PROTOCOL_VERSION` 58 -> 59.

## 0.33.0

### Minor Changes

- 183db62: The release says which builds of our NVDA's add-on it takes. `node dist/own-nvda-build.mjs` answers for the install on a box, and with `--list` for a build's file list, so a deploy can fail on an add-on the worker would refuse instead of the first capture that asks for our NVDA. A build the release does not list is refused.

## 0.32.0

### Minor Changes

- 824c8fe: Every capture now starts from a clean state, on both screen-reader backends (A11-1046): its own NVDA, its own Edge and its own
  copy of a profile made once per Edge version. A successful capture answers first, then the worker ends both and prepares the next
  pair. NVDA+F5 is not pressed on the first document. `focusContext` and `focusReveal` run last in the focus pass, each on a freshly
  loaded page. The result carries a `cleanStart` record and `CAPTURE_PROTOCOL_VERSION` rises, so cached captures are taken again.
  
  `reuseScreenReader`, `reuseBrowser`, `A11Y_REUSE_NVDA` and `A11Y_REUSE_BROWSER` are still accepted and change nothing. A new
  request field, `cleanStartMode`, is for the trial only.

## 0.31.0

### Minor Changes

- c444369: A capture marks each part of its start (NVDA quit, gone, start asked, answering; browser close, answering; the gap
  since the last answer), and a request with `timeStart: true` adds NVDA's own start-up stages from its debug log, for
  measuring only. The worker's own waits are replaced by signals: the browser is closed with `Browser.close` and its
  process's exit, a clean start no longer asks PowerShell for processes it saw exit, and a second NVDA start waits only
  until the failed one has gone (A11-1046, step 1). What a capture reads is unchanged.

## 0.30.28

### Patch Changes

- 75d7262: On a page captured with `frozenPage.holdTimers`, every activation now has 5 s more: the Enter that follows a link, opens or closes a disclosure, submits, presses a task button or toggles has 10 s instead of 5 s, and a configured fill's Enter and Space have 11 s instead of 6 s. The call also carries the page clock's moves, and guidepup timed out on a link that was followed (A11-1038). Without a hold every bound stays as it was. No `CAPTURE_PROTOCOL_VERSION` bump.

## 0.30.27

### Patch Changes

- 60d2865: A dialog's time in `dialogEvents` no longer includes how long the page's reply took to reach the worker (A11-1021). The worker measures the offset between the page's clock and its own, so a slow reply no longer gives a top-document dialog a later `atMs` or the wrong `step`; where the clock cannot be sampled at all, the time is converted as before. `CAPTURE_PROTOCOL_VERSION` is unchanged.

## 0.30.26

### Patch Changes

- 368473d: The route-change probe no longer records a bare page as a page with no link. Where the page holds no tab stop and the load held some, it presses no link key and `observed.routeChange` says `asked: false` with both numbers.

## 0.30.25

### Patch Changes

- f26287a: Our own NVDA: where the buffer refresh before the 1.4.13 reveal walk is refused because NVDA is in no document, the page is loaded again before the walk, so a live region an earlier walk filled is heard appearing. A sweep's `Control+End` waits for the buffer to be quiet (100 ms, at most 500 ms), so an element the page has just shown at its end is there to land on (A11-1013). The guidepup backend is unchanged.

## 0.30.24

### Patch Changes

- 5d83b1d: A dialog in a frame that moves to another process is no longer lost when the old process reports the move last. A frame whose
  dialogs could not be watched is now counted in the `dialogWatch` mark's `frames.failed` (A11-1016).

## 0.30.23

### Patch Changes

- 0c43d94: Held timers: a document replaced before it answered a move of its clock kept none of it (`movedMs` 0 where 2000 ms of its callbacks had run). The page now reports the move as it goes, so the `timersHeld` mark keeps `movedMs` and `ranAfterInput` (A11-1012, A11-1014).
- d349070: Our own NVDA: before `act()` presses Enter it brings NVDA to silence as guidepup does (Control, `cancel`, 250 ms, again while anything is spoken), and logs the first phrase only if it came within 500 ms of the key. What is announced after any activation (a followed link, a submit, a button) is then collected as guidepup collects it (A11-1012). The guidepup backend is unchanged.

## 0.30.22

### Patch Changes

- 31badf3: A capture whose first NVDA+F5 was not confirmed presses it again before the first sweep, in browse mode, and marks how that went (`where: "beforeFirstSweep"`). Capture protocol 57.

## 0.30.21

### Patch Changes

- 53048c7: Diagnostics only (A11-990). The `timersHeld` mark keeps each report of a document's visibility with its time (`visibility`) and says when it was written (`markedAtEpochMs`). A capture with our own NVDA that is about to fail with `own-nvda-no-document` first writes a `noDocument` mark: the page's `visibilityState` and `hasFocus()` at that moment, the number of browser processes, the foreground window and every visible top-level window. No `CAPTURE_PROTOCOL_VERSION` change.

## 0.30.20

### Patch Changes

- 21a70ec: With `frozenPage.holdTimers` (experimental, off by default), a page hidden by a new tab (a `target="_blank"` link) has its clock moved without waiting for frames it no longer gets, so the capture is not marked void for it, and the `timersHeld` mark's new `ceilings` says why a move reached its ceiling (A11-988).

## 0.30.19

### Patch Changes

- 969c840: With `frozenPage.holdTimers` (experimental, off by default) a page's timers, animation frames, `Date` and `performance.now` now run on a clock of its own that moves a fixed amount before the reading and for each input, never with real time, and the `timersHeld` mark says how far it moved and whether the capture is void (A11-985).

## 0.30.18

### Patch Changes

- c89b854: A sweep whose focus read found the page's field, or a focused cross-origin frame, goes back to its place before it presses on, with or without the page's key listener, and is not complete when it cannot (capture protocol 56).

## 0.30.17

### Patch Changes

- c56ed94: A frozen-page capture can ask for `frozenPage.holdTimers` (A11-974, for experiments, off by default): the page's script timers get 2 s of page time and are then parked, and a `timersHeld` mark says what was held and what still changed.

## 0.30.16

### Patch Changes

- 10f1ade: A sweep that loses its place a second time at the same item, to the same field, confirms it in one step instead of reading away and back. A page that focuses its field each time it is scrolled to the top no longer uses up the sends of one key, so the items beyond the field are listed. The focus read now names the element (`identity`, seen in the `browseModeCheck` mark).

## 0.30.15

### Patch Changes

- 7f4ef09: A capture with our own NVDA (A11-973) checks that NVDA is in the page's document before reading: without one it asks NVDA to take its focus again, and fails with the new fault `own-nvda-no-document` (retried once) when the focus stays outside the page. Its route probe presses Tab only once the document a link reloaded has arrived, and an Escape in browse mode waits up to 400 ms for the page to move the focus. New marks `documentFocus` and `routeDocument`. It needs a build of our NVDA whose add-on says `focusCommand`; an older one fails with `own-nvda-build-outdated`. guidepup's captures are unchanged. No `CAPTURE_PROTOCOL_VERSION` change.

## 0.30.14

### Patch Changes

- 4d64d4a: An `own` capture waits until the page's buffer has been quiet for 6 s (at most 12 s) before it reads, and before a press waits for a scroll to end (at most 1 s; `ownPressAtOnce` leaves that out). For both backends the `dialogWatch` mark says what scrolled before a dialog opened (A11-969).

## 0.30.13

### Patch Changes

- 7043be9: A capture with `frozenPage` drops the blank page its launch opened on from the window's history, so a Back control no longer takes
  the capture off the page. `CAPTURE_PROTOCOL_VERSION` is 55, so captures are taken again.

## 0.30.12

### Patch Changes

- 108d721: The worker no longer presses NVDA+F5 where the browser would take it and reload the page (A11-943). A reload now succeeds only once the page holds tab stops that stand still; a page that stays empty is reported in `error` and `observed`, and the Tab walk and route-change probe are not run on it. The frozen-page guard forgets the requests of a replaced document. `CAPTURE_PROTOCOL_VERSION` is 54.

## 0.30.11

### Patch Changes

- f26a202: A navigation waits (up to 5 s) for `Page.enable` to be answered before it sends `Page.navigate`, so a page that loads quickly is no longer missed: no more 30 s `no Page.loadEventFired` with the wrong landing address when leaving a busy page. A browser that closes its DevTools connection fails at once with `CDP: the browser closed the connection` (`browser-lost` for a capture's own navigation, so it is retaken once), and the login's `Page.navigate` gets the navigation's 30 s rather than 15 s. No `CAPTURE_PROTOCOL_VERSION` change.

## 0.30.10

### Patch Changes

- 41e8905: With guidepup, the route-change probe recorded `headingBefore` and `headingAfter` as `""` in 0.30.9: it kept
  guidepup's live phrase log and read its length after `h` had added to it. It now reads a copy.

## 0.30.9

### Patch Changes

- 7b67a4a: Our own NVDA: a Tab, Enter or Space that saw its browser event and an empty speech queue but heard nothing now waits for a first phrase until 500 ms after NVDA ran the key, so speech that came late is no longer logged as silence. Both backends: the route-change probe marks `headingFromTop` with what Control+Home read, what `h` said and the page's own first link.

## 0.30.8

### Patch Changes

- bfb74b4: A sweep goes back to its place after a field took the focus with no key cancelled. `dialogEvents` is no longer `null` when the route-change link loads a new document. A probe that ran out of time or threw is recorded as not asked, and a focus reveal out of time no longer says nothing is focusable. `CAPTURE_PROTOCOL_VERSION` 52 to 53.

## 0.30.7

### Patch Changes

- 01d8a3a: After a cancelled quick-navigation key, a sweep reads its way back to the last item before it repeats the key, so items beside the field the page focused are no longer skipped. A kind whose place cannot be had is swept once more, and else ends `placeLost` and is not complete. `CAPTURE_PROTOCOL_VERSION` 51 to 52.

## 0.30.6

### Patch Changes

- ff12266: A login with a one-time code types only codes of the worker's own (odd) time windows, and never one window twice, so it no longer sends the code the CLI's login sent at the same moment. It can wait up to about 35 s for its window (about 60 s after a code it has just typed), which the 90 s login budget does not count; the wait comes out of the capture's own budget instead. With `A11Y_WORKER_AUTH_TRAIL_FILE` set, every login loop is written to that file, with no typed value (A11-61).

## 0.30.5

### Patch Changes

- 08f0661: A quick-navigation key that reaches the page is cancelled before the page sees it, browse mode is checked again and the key is pressed again. The input watch now also watches documents loaded after it was installed (A11-915).

## 0.30.4

### Patch Changes

- f6c0db2: After the dialog, arrow and typing probes, NVDA must prove it is back in browse mode, or the capture fails with
  `browse-mode-not-proven` before any further key (A11-913). The focus read before a quick-navigation key waits for a
  smooth scroll to come to rest, at most 1.5 s.

## 0.30.3

### Patch Changes

- c12066a: No quick-navigation key is pressed while the page is still reacting to the last one, and the typing probe keeps its window open until the page has reported what was typed (A11-913).

## 0.30.2

### Patch Changes

- 64c34ab: Edge opens no "Restore pages" window over a capture (A11-910): a clean start records a clean exit in the profile, and
  the launch passes `--hide-crash-restore-bubble` in place of a switch Edge no longer reads. A browser window that is not
  the page's, at the start of a capture, now refuses it at once as `foreign-window`, naming the window; the worker does
  not retake it. `CAPTURE_PROTOCOL_VERSION` moves from 50 to 51.

## 0.30.1

### Patch Changes

- 70915f8: A capture whose Tab walk left the page puts the keyboard back before anything is pressed (A11-882). The walk ended in the browser's own controls, every later key went there, and a page with 12 form fields reported none. When the keyboard does not come back, `observed` says so.

## 0.30.0

### Minor Changes

- 3cfe41e: A capture's `dialogEvents` now holds the dialogs inside the page's frames, same-site and cross-site, as well as the top document's (A11-867). A dialog in a frame counts as open only while the frame is shown, and a frame removed or navigated with a dialog open gives `dialogClosed`. The `DialogEvent` shape is unchanged; the `dialogWatch` mark gains `frames: { watched, failed, error }`. A frozen-page capture now places its dialog events: their times came from the page's fixed `Date`. `CAPTURE_PROTOCOL_VERSION` 49 -> 50.

## 0.29.3

### Patch Changes

- 6239f5e: A capture without `frozenPage` now fails at once, with `page-js-dialog`, when the page opens a JavaScript dialog on load. Every cold launch opens `about:blank`, attaches the dialog watch and only then navigates, and NVDA's buffer is refreshed afterwards. A load event that has not come after 30 s is marked `pageLoadTimedOut` and the capture goes on. The blank page is dropped from the window's history. A browser that cannot be navigated fails the capture and is closed. `CAPTURE_PROTOCOL_VERSION` is 49, so cold captures are taken again.

## 0.29.2

### Patch Changes

- 85f60d0: An `own` capture no longer leaves focus mode before NVDA's buffer refresh. The key is pressed in the mode NVDA is in, as with guidepup, so both start the read from the same place. The mode is still checked and corrected before each read-through.

## 0.29.1

### Patch Changes

- 66f0490: The page census counts the headings and links the browser's accessibility tree holds: a `display: contents` one (and one in `<canvas>` fallback content) is now counted, and a `visibility: hidden` or `collapse` one is not. Tab stops leave out both, and `opacity: 0` is still counted. Capture protocol 48.

## 0.29.0

### Minor Changes

- 57a2b3c: A read-through that heard only `blank` lines is no longer a success, with either backend: it is read once more and then fails with `read-only-blank`.
  
  With `screenReaderBackend: "own"`, the worker asks NVDA which mode it is in before each read-through and returns it to browse mode, failing with `own-nvda-focus-mode` when it cannot; a page that focuses an editor as it loads was read as two `blank` lines. It needs a build of our NVDA whose add-on sends `mode`; an older one fails with `own-nvda-build-outdated`. `ownStepPauseMs` (0 to 1000, `own` only) slows the session for experiments.

## 0.28.0

### Minor Changes

- d4de964: A sweep that records nothing on a page the census says holds that type now walks from the top, so a link that ends the page is recorded. In a modal that seals the page, focus leaving a text field goes to a button or link rather than the dialog, where NVDA went silent. Capture protocol 47.

## 0.27.1

### Patch Changes

- 92dd5f9: A capture by our own NVDA logs each phrase as NVDA queued it, after its symbol processing ("U dot S."), as guidepup does. It logged what NVDA was asked to say ("U.S."), so the two backends' lists differed wherever a symbol was spoken. It needs a build of our NVDA whose add-on sends `strings`; an older one fails the capture.

## 0.27.0

### Minor Changes

- 98bc95e: A page a modal dialog seals (native `showModal()`, or `aria-modal` with every link outside it inert) is now read from inside
  the dialog. Nothing in it is pressed: the probes that press a key or a control are not run and say why, and `observed` marks
  the evidence with `insideModal`, `complete: false` and `heldBy`. Capture protocol 46.

## 0.26.10

### Patch Changes

- 77c5aaa: A capture request can ask for `screenReaderBackend: "own"`: our own build of NVDA, driven through its add-on's protocol 2. A key's step ends on NVDA's marker or on the browser events behind it, not on a timer alone. guidepup stays the default, and a capture's environment says which ran (A11-814).

## 0.26.9

### Patch Changes

- a526904: An `aria-modal` element that is itself inert (a closed off-canvas drawer, say) is no longer read as the open modal dialog, so it does not hide the live one after it from `dialogAtStart`, the census's `openDialog` and `behindModal` (A11-819). Also in this release, not yet used by a capture: the entry that puts focus inside a modal that seals the page.

## 0.26.8

### Patch Changes

- 5c55ca4: The shared PowerShell helper asks Windows PowerShell for UTF-8 output, so a window title, a dialog's text or a path that is not ASCII is no longer returned with replacement characters (A11-860).

## 0.26.7

### Patch Changes

- 9771b19: A capture and its one local retry now share one hard timeout, so the worker answers before the fleet client stops waiting. A recoverable fault that comes after more than half the budget is no longer retried: the 500 answer carries that fault, its marks and a new `retrySkipped: { elapsedMs, remainingMs }` field.

## 0.26.6

### Patch Changes

- 5acb414: The configured pass leaves focus mode by the same NVDA+Space it entered it with, and sends Escape only when NVDA may be in focus mode: once per focus move, never on landing by quick navigation, and not in the re-read after the submit (A11-852).

## 0.26.5

### Patch Changes

- 8203c6e: The page census counts only the links a visitor can meet, as it counts headings: a link the browser does not render, or in an `[inert]` subtree, is left out of `link` and counted in the new `linkHidden`, so a page whose only links are hidden is no longer failed as `structure-sweeps-skipped`. `behindModal` gains `linkCounted`. Capture protocol 45.

## 0.26.4

### Patch Changes

- 3209191: A dialog that opens with a field focused is read (A11-820). Getting focus out of the field left it on `body`, from where NVDA's quick navigation does not go into a modal, so the capture failed with an empty structure. Focus now stays in the dialog: on the dialog element, or on its first button or link. `CAPTURE_PROTOCOL_VERSION` is 44.

## 0.26.3

### Patch Changes

- 5ea508f: A dialog open as the capture begins stays open through the recovery anchors too: the wait for the document, the return from a foreign window, and the re-read after a one-phrase transcript (a short dialog reads as one phrase, and the re-read used to close it and read the page behind). Capture protocol 43.

## 0.26.2

### Patch Changes

- 617568a: A modal dialog open as the capture begins is no longer closed by the worker's own Escape presses before the page is read (A11-820). The first anchor's Escape closed a `showModal()` dialog, so the transcript, sweeps and Tab walk described the page behind it. The anchors, the browse-mode check, the sweeps, the Tab walk and the probes now hold the press while that dialog is open and focus reads `clear`, and mark `escapeHeld` (`{ where, dialog, held }`). The recovery anchors of a one-phrase or slow-loading page are not yet held. `CAPTURE_PROTOCOL_VERSION` is 42.

## 0.26.1

### Patch Changes

- cc81043: The worker drives guidepup through its own `ScreenReaderSession` interface. The same calls reach guidepup, with the same arguments, in the same order (A11-814).

## 0.26.0

### Minor Changes

- 6633ea7: The worker drives NVDA through guidepup 0.41.1 (NVDA 2026.3.2), which fixes GHSA-pgj9-93hp-rgjq and GHSA-39p5-r5x9-2v8x and keeps the speech relay on loopback with a key for each session. Node 24 or later is now required. `/health.screenReader` reports the last start or spoken probe instead of an open port, and `/diagnostics` redacts the relay key and certificate fingerprint.

## 0.25.0

### Minor Changes

- bb1caa7: A sweep that walks from the top now records the page's first heading, graphic, link or form field, which quick navigation skipped because the caret starts on it. The `sweep` mark gains `head` and `headStop`. Capture protocol 41.

## 0.24.1

### Patch Changes

- c91665a: The census also reports the links behind an `aria-modal` dialog whose page made the rest `inert` (page 18605), so the empty-structure failure no longer reads them as reachable.

## 0.24.0

### Minor Changes

- ae5a220: A capture reads the whole page before it presses anything: every disclosure, submit, task control and toggle is pressed in a new `press` step, after all sweeps and the Tab walk. `diagnostics.probeOrder` reads `sweep,focus,press` (or `focus,sweep,press`), and `interaction.leftSite.phase` can be `press`. The contents of a panel only a press opens are no longer in the structure lists or the Tab walk; `stateChanges[].after` still says what the press exposed. `observed.postSubmitFields.leftOpen` names every control not shown closed when the fields were read again after a submit. A capture out of time loses presses, not readings, and `observed.routeChange` says when the route-change probe was not run. After a submit the page is loaded again before the route-change probe.
  
  `CAPTURE_PROTOCOL_VERSION` moves from 39 to 40. Captures cached at 39 are not reused. Needs the `@a11ign/evidence` release that knows the `press` step.

## 0.23.15

### Patch Changes

- 7b0d888: The DOM census (`pageState`) gains `behindModal` (`{ heading, link }`, or `null`): the headings and links outside an open native `showModal()` dialog, which the browser makes inert. A page held by one (page 18605: 1 heading and 82 links in the document, 1 and 1 in the tree) still fails `structure-sweeps-skipped`, but the message and the `structureSelfCheck` mark now say how many are behind the dialog. `aria-modal` dialogs, which leave the page whole, report `null`. No `CAPTURE_PROTOCOL_VERSION` change: nothing reads the field as evidence (A11-801).

## 0.23.14

### Patch Changes

- 1ea421d: After a `budget` stop, a heading, graphic or link sweep's forward walk now starts at the page's top, as after `cap`, instead of re-reading the rows the backward walk had just read (A11-804). A walk from the top stops where it meets the backward walk (`nextStop: "met"`), decided from a run of announcements in exact reverse order and the page's census count, never from one matching name; when unsure it keeps the rows and marks them. The `sweep` mark carries `meeting` (`met`, `run`, `rowsRemoved`, `maybeRepeated`) on a walk from the top. Form-field sweeps keep the walk from where they stopped. The most steps a sweep may take does not rise. `CAPTURE_PROTOCOL_VERSION` 38 to 39: a 38 record after `budget` is a walk from here and must not be read as a 39 one.

## 0.23.13

### Patch Changes

- e4038cb: A kept NVDA that names the taskbar or desktop while the page's own window is in front is replaced with a fresh one, once, before the title is accepted (mark `staleScreenReader`, with the foreground probe's answer). When a capture is retried after a recoverable fault, the failed attempt's marks move from `diagnostics` to a new additive `earlierAttempts` field, so a reader of the first `documentReady` no longer reads the discarded attempt. No `CAPTURE_PROTOCOL_VERSION` change: no evidence field changes.

## 0.23.12

### Patch Changes

- 6f3d2ad: `A11Y_NVDA_LOG_LEVEL` now writes `[general] loggingLevel`, the key NVDA 2026.1.1 reads; it wrote `logLevel`, which NVDA ignores, so the switch never worked. The accepted levels are NVDA's five: `DEBUG`, `IO`, `DEBUGWARNING`, `INFO` and `OFF` (`IO` is new; `WARNING` and `ERROR` are refused, because NVDA would replace them with `INFO`). NVDA reads the level when it starts, so one reboot with the variable set is needed, and clearing the variable does not restore the earlier level.

## 0.23.11

### Patch Changes

- d284c93: The Tab walk's reload prepares the page as the first load did, and a sweep that changed the page is named (A11-782). On a frozen-page capture the load runs the guard's preparation (network idle, a scroll pass, idle), which takes an infinite feed from 10 results to 20; the reload before the walk loaded and calmed but did not prepare, so 18135's walk began at 10 (`afterReload` 157 against `atLoad` 244) and read `of 10`, then `of 20`. The reload now prepares after it settles and before it calms; a failed preparation is recorded in `walkStartReload.error`, and a capture without `frozenPage` is unchanged. A new `sweepGrowth` mark lists each sweep whose `link` or `tabbable` count differs before and after it. `CAPTURE_PROTOCOL_VERSION` 37 -> 38.

## 0.23.10

### Patch Changes

- 278715b: The configured pass's quick-navigation walks (fill, `open:`, `submit:`) use one guarded advance (A11-773). When a press lands on the text field that holds DOM focus (matched by its computed accessible name, read through CDP's Accessibility domain), NVDA is passing keys through, and the advance sends NVDA's Escape to leave focus mode, marked `configuredWalkFocusExit`. A walk stops at the first typed key (`configuredWalkTyped`), so a regression costs one key, not 150. A11-748's job typed 152 `f` into `q` on the pages whose panel stays open.

## 0.23.9

### Patch Changes

- e58707b: `focusReset` on the `focusOrder`, `focusContext` and `focusReveal` marks carries `startMoved`, and its `why` says whether the sequential-focus starting point moved

## 0.23.8

### Patch Changes

- 67b583a: The structure sweeps end on a step plan fixed from the page's census before the first sweep, not on the clock (A11-763). Two passes of one page now read the same rows whatever their pace: a sweep that reaches its plan's cap stops `budget` (recorded incomplete), form-field activations are a count, and the clock stays as a backstop whose overruns the `sweepStepPlan` mark names. A page whose census cannot be read keeps A11-724's time shares. `CAPTURE_PROTOCOL_VERSION` 36 → 37.

## 0.23.7

### Patch Changes

- 2a69cfd: The Tab walk starts from the page as it loaded (A11-762). A capture marks `tabbableAtLoad` once the page has settled; when the page's tab-stop count at the walk's start differs, the page is loaded again, calmed, and given its focus-event listener and dialog watch back before the walk. `walkStartReload` (`atLoad`, `atWalk`, `afterReload`, `reloaded`, `error`) is marked and repeated on `focusOrder`. Captures whose counts match are unchanged. `CAPTURE_PROTOCOL_VERSION` 35 -> 36.

## 0.23.6

### Patch Changes

- 5a4e5ff: A capture is refused for an error page only if the probes read it (A11-760). The end check (`failIfEndedOnErrorPage`, A11-750) now runs right before the route probe, the point `refuseForeignWindow` already uses, instead of after every probe (a page script that moves the window after the route probe is no longer refused): the route probe leaves the page on purpose, and its 404 or blocked target refused 17 captures of 0.23.5 after every channel had read the served page. The `endDocument` mark gains `at: "beforeRouteChange"`. `focusReveal` is also held on a capture that began with a modal dialog open (`focusReveal: { skipped: "dialogAtStart", dialog }`), decided before its deadline, so two passes of one build walk the same page (18114's "Item added to your cart"). No change to the budgets or `CAPTURE_PROTOCOL_VERSION`.

## 0.23.5

### Patch Changes

- 3d637d1: The configured pass no longer presses Escape where focus is already in browse mode, so a panel that closes on Escape stays open between `open:` and the submit. Every anchor of the pass is marked `configuredEscape`.

## 0.23.4

### Patch Changes

- 25eecc7: The configured form's three walks (the fill, the `open:` control and the `submit:` control) end on NVDA's "no next form field", on silence, or on 25 identical announcements in a row, no longer on the first repeated announcement: two controls announced alike ("Add to basket, button" twice) no longer leave every later field `unbound` or the `open:` control not found, and a missing submit ends at the page's end instead of after 150 stops (A11-749). `formFill.stopped` can now be `silent` or `repeat` as well as `exhausted`. The `submit:` walk presses a button of the submit's name before any other control of it, so a form whose box and button are both named "Search" records `Search, button` in `formChanges[].control`, not the box; a form with no such button still submits on Enter in its box. The `configuredForm` mark of a submit carries `submitRole` (`button` or `not-a-button`). The capture protocol is now 35.

## 0.23.3

### Patch Changes

- 3851ad8: The `documentReady` mark gains `pageTitle`, the spoken title without the browser's window words (` and 1 more page`, ` - Profile 1`, ` - Microsoft Edge`); it is absent when the spoken title does not end in a browser's name. `title` stays as NVDA spoke it. A `pageTargets` mark follows with how many page tabs the browser listed and each one's `url` and `attached`, or `unreadable` with the reason (A11-752).

## 0.23.2

### Patch Changes

- 8296c08: The Elements List cross-check now sets browse mode before it opens the list (A11-747), so a focus-order walk that ended on an editable no longer leaves NVDA+F7 to run in focus mode when the dialog, arrow and typing probes are off. No `CAPTURE_PROTOCOL_VERSION` change.

## 0.23.1

### Patch Changes

- c8673b0: A capture whose page leaves for the browser's error page during the capture now fails as `ended-on-error-page`, instead of being saved as a success (A11-750).

## 0.23.0

### Minor Changes

- c68b66b: A capture records a page dialog that opens or closes while it runs (A11-743). Every capture carries `dialogEvents`: `dialogOpened` / `dialogClosed` with `step` (Tab presses sent so far, `null` outside the walk), `atMs`, `role`, `name`, `modal`, `focusMovedIn` and a `trigger` guess, from a page-side MutationObserver log. The shape is defined once in the new `@a11ign/screenreader-worker/capture-events` subpath (`DialogEvent`, `isDialogEvent`, `DIALOG_EVENT_SCHEMA`), the one Foresay (A11-742) emits too. `CAPTURE_PROTOCOL_VERSION` 33 -> 34. A native alert/confirm still fails the capture as before (A11-737).

## 0.22.15

### Patch Changes

- d94e350: A page that opens a JavaScript dialog (`alert`, `confirm`, `prompt`, `beforeunload`) during a capture now fails the capture at once with the new `page-js-dialog` fault, naming the dialog, and records a `jsDialog` diagnostic (A11-737). The dialog is never answered. `CAPTURE_PROTOCOL_VERSION` is 33.

## 0.22.14

### Patch Changes

- 8c1573e: A Tab-walk stop NVDA does not answer within the read's 6 s is recorded as unread, with its reason, and the walk goes on, instead of failing the whole capture with `reportFocus timed out after 6000ms` (A11-726, dev page 18116). `focusOrder` always carries `unread` (each `{ after, identity, reason }`) and `unreadCount`; an unread stop is never a phrase, and three in a row end the walk with the new stop `unanswered` (a walk with stops that ends so is `truncated`). `startedFrom` is read the same way (`startedFromUnread`). A page whose own blocked navigation cancelled its load event (dev page 18149, answered 204 by the frozen-page guard) now opens once its frame has stopped loading with a `complete` document at the requested URL; `pageLoaded` and `browserReused` carry `loadedBy` (`load-event` or `stopped-complete`). No `CAPTURE_PROTOCOL_VERSION` change: the new fields are additive.

## 0.22.13

### Patch Changes

- 4f9cd0f: The Tab walk resets focus to the document immediately before its first Tab (inside the walk, with nothing awaited between), so a banner that takes focus itself after the probes ran no longer decides where a pass starts. `focusOrder` gains `startedFromAtWalk` (who held focus after that reset) and `heldAtWalk` (who held it when the reset ran). A diagnostic field; no `CAPTURE_PROTOCOL_VERSION` change.

## 0.22.12

### Patch Changes

- c48dc67: The structure sweeps run in the order of their value and each takes its own share of what is left of the sweep budget (A11-724): heading, landmark, link, formField, list, frame, then graphic last. On v0.22.11 the form-field and graphic sweeps spent the budget and the link, list and frame sweeps each ended on the deadline with nothing found, on every capture. A sweep cut at its own share carries `cutByShare: true`; `cutByReserve` now means the walk's reserve cut it. The focus reset puts the walk at the document start on every pass, whether or not a modal is open: it no longer anchors inside an open dialog (`scope` is always `"document"`; `dialogAtStart` still records the dialog). No change to the walk's reserve, the budgets, `MAX_TAB_STOPS` or `CAPTURE_PROTOCOL_VERSION`.

## 0.22.11

### Patch Changes

- 8c718d2: A modal dialog that was open when the capture began (`dialogAtStart`) stays open for the probes before the Tab walk (A11-724). `focusContext` and `focusReveal` hold back their Escape presses (the anchor's, and `focusReveal`'s two deliberate ones) while the open modal is the recorded one, and mark `focusContextEscapeHeld` / `focusRevealEscapeHeld` with `escapeHeldForDialogAtStart: true`. A dialog a probe opened itself is closed as before. Check B's 18112 had OneTrust's banner open on both passes at the start and gone by the walk on one only, so the passes walked 5 and 150 stops. No change to the budgets, `MAX_TAB_STOPS` or `CAPTURE_PROTOCOL_VERSION`.

## 0.22.10

### Patch Changes

- eba178f: The Tab walk keeps its time against the probes that run before it (A11-724, finishing #145). `preWalkDeadlines` reads one clock once and returns where the sweeps end and where every probe between them and the walk (`focusContext`, `focusReveal`, the post-submit re-read) must stop: a fixed `probesEnd`, the walk's reserve before the capture's deadline (270 s on a 420 s budget), so two probes together cannot cross it. The sweeps leave `PRE_WALK_PROBES_RESERVE_MS` (75 s) for them, and the `sweepReserve` mark gains `probesEndInMs`. No change to the soft budget, the hard timeout or `MAX_TAB_STOPS`; no `CAPTURE_PROTOCOL_VERSION` change.

## 0.22.9

### Patch Changes

- 4114a27: The Tab walk keeps its time against the probes that run before it (A11-710). The structure sweeps now also leave `PRE_WALK_PROBES_RESERVE_MS` (75 s) for `focusContext` and `focusReveal`, and those two probes stop where the walk's own reserve begins (`preWalkProbesDeadline`). Check B on 0.22.7 cut the sweeps on time (309 s) but the two probes then ran for about 65 s, so the walk began at 382 s and the capture ended at 503 s of a 420 s budget. No change to the soft budget, the hard timeout or `MAX_TAB_STOPS`; no `CAPTURE_PROTOCOL_VERSION` change.

## 0.22.8

### Patch Changes

- 3651b0e: A capture whose page has headings or links (its DOM census) but whose structure sweeps were all skipped (`browseModeNotEstablished`), or whose structure is empty, now fails with the new fault `structure-sweeps-skipped` instead of returning an empty structure that agrees with any other (A11-711; the v0.22.5 gate). Not recoverable by a retry. Mark: `structureSelfCheck`. No `CAPTURE_PROTOCOL_VERSION` change.

## 0.22.7

### Patch Changes

- db6bff5: The Tab walk ends on the page or at its 150-stop cap, never on the clock: the time it needs is held back from the structure sweeps (150 s), a walk that reaches its 200 s safety limit fails the capture as `focus-walk-deadline` and is retaken once instead of being recorded short, and a CDP `left-page` with tabbable elements still ahead is retried once from the last stop before it ends the walk (an unreadable count ends it as before). Sweeps the reserve cut say so (`cutByReserve` on the `sweep` mark, and a `sweepReserve` mark). The capture protocol is now 32. `focusOrder` now records `lastPhrase`, `tabbableAtStart`, `walkMs`, `msPerStop` and, whenever focus left the page mid-walk, `leftPageFocus`, `tabbableAfter`, `leftPageRecovered` and `leftPageEarly`.

## 0.22.6

### Patch Changes

- c283313: The structure sweeps run again (A11-710). `ensureBrowseMode` no longer presses NVDA+Space and waits for the words "browse mode", which a default NVDA never speaks (it plays a sound), so it refused every sweep. Focus decides: the check blurs and presses Escape when focus would type, and is established when focus then reads clear. NVDA saying "focus mode" still vetoes. The no-typing guarantee (per-key focus read, input watch) is unchanged.

## 0.22.5

### Patch Changes

- 5ef68a7: Frozen-page mode no longer holds the page's virtual clock or runs a frame pump (A11-707): it is put back to what 0.21.0 and 0.20.1 did, so a frozen capture's screen reader reads the page and the focus report returns. Release 0.22.0 (A11-701) held the clock from commit, and every smoke capture then failed (`reportFocus timed out`, `NVDA read ""`); 0.22.4's frame pump (A11-707) did not cure it (the page did not answer `Page.captureScreenshot` for 15 s, and NVDA stayed silent). The clock hold (A11-701), the frame pump, and the unresponsive-page handling built on the held clock (A11-704) are reverted forward; the runaway-interval cap (A11-700), the guard on every target (A11-703) and the browse-mode check (A11-702) stay. No `CAPTURE_PROTOCOL_VERSION` change.

## 0.22.4

### Patch Changes

- 5d48a3e: Frozen-page mode renders frames while the page's clock is held, so the screen reader and the focus report see the page again (A11-707). Since 0.22.0 the held clock stopped the page's frames, and Chromium sends accessibility updates to the browser (what NVDA reads) at a frame: every capture failed with `reportFocus timed out` or `NVDA read "" rather than the page`. A pump now asks for one one-pixel frame every 100 ms of wall time while time is held; a frame moves no virtual time, so the page's clock is as deterministic as before. A `frozenPageFrames` mark records `frames`, `frameErrors` and `pumpMs`. No `CAPTURE_PROTOCOL_VERSION` change.

## 0.22.3

### Patch Changes

- b544037: Frozen-page mode answers every JavaScript dialog the moment it opens (`alert`, `confirm` and `prompt` are accepted, `beforeunload` is dismissed) and marks it `pageJavaScriptDialog` (type, message length, origin, path, answer, phase, frame; never the text). An open dialog stops every CDP evaluate on the page, so a page whose script calls `confirm()` (page 18143's anti-adblock script) used to fail with `CDP: no reply to Runtime.evaluate`. A guard call the page does not answer now fails the capture with the new fault `page-unresponsive` and the cause (`dialog`, `script` with the function and place, `renderer-crashed` or `renderer-unresponsive`), marked `pageUnresponsive`, and the guard marks `frozenPagePhase` as `prepare()` moves through its phases. The guard turns the debugger on so a hung script can be paused and named; a `debugger;` statement is resumed. A capture without `frozenPage` is unchanged. No `CAPTURE_PROTOCOL_VERSION` change.

## 0.22.2

### Patch Changes

- c480493: A frozen-page capture no longer lets a page's own runaway `setInterval` take the renderer past the 2048 MB limit (A11-700). Dev page 18115 re-armed an interval of the same function on every tick, so its live timers doubled each second and the renderer grew about 90 MB/s with a flat JS heap. The frozen prelude now holds at most 8 live intervals of one callback; a page that arms a few is untouched. Each watchdog tick also records a `rendererMemory` mark (`largestMb`, `processType`, `processCount`; `atMs` is the server's, capture-relative) in the capture's diagnostics. The limit's default is unchanged. No `CAPTURE_PROTOCOL_VERSION` change.

## 0.22.1

### Patch Changes

- 1d0de2c: Frozen-page mode guards every target (A11-703). The guard auto-attaches to out-of-process frames and workers (flattened sessions) and pauses their requests too; every blocked request is counted from every session. A blocked document request is answered with a 204, so a page that sets `top.location` to another host stays on the frozen page, and a frame that arrives on another host is put on an empty document instead of Chromium's focusable error page. The `frozenPage` and `frozenPageBlocked` marks gain `targets`, `navigationsBlocked` and `unguardedTargets`.

## 0.22.0

### Minor Changes

- e560339: Frozen-page mode holds the page's clock (A11-701). Virtual time is held from the moment the page commits: it runs for a fixed load budget (while no request is pending), then stops; the preparation then grants time in fixed steps until the network is idle and the DOM has been quiet for a fixed virtual interval (bounded), and records what it used. From there timers, `requestAnimationFrame` (now driven by timers in the prelude), `performance.now()` and animations stand still, and time moves only by a fixed grant of 250 virtual ms after each NVDA input and around the two in-page awaited evaluates, so two passes read a carousel or a rotating tile set at the same point. The `frozenPage` mark gains `timePaused`, `timePauseError`, `randomSeeded`, `animationRate`, `timePausedEarly`, `loadBudgetExpired` and `settle`; the capture adds a `frozenPageTime` mark (`grants`, `grantedMs`, `awaitedEvaluates`, `grantTimeouts`). In this mode the focus walk ends on its stop count (`MAX_TAB_STOPS`) and never on the wall-clock deadline; the `focusOrder` mark records `endedOnStopCount`, and `truncated` as before. Captures without `frozenPage` are unchanged.

## 0.21.0

### Minor Changes

- f2112bf: A capture never types into the page (A11-702). Before each sweep the worker blurs a focused edit field, presses Escape, and asks NVDA for its mode (the browse/focus toggle's own announcement), marking `browseModeCheck`. Before every quick-navigation key it reads where focus is; a sweep that cannot establish browse mode presses nothing and ends `browseModeNotEstablished`. A trusted `input` event on a text field outside a typing window the worker opened (form fill, typing probe, control activation) fails the capture with the new fault `page-typed-into`, which is not recoverable by a retry. Marks: `inputWatch`, `pageTypedInto`. No `CAPTURE_PROTOCOL_VERSION` change.

## 0.20.1

### Patch Changes

- 2abf15d: A capture records `dialogAtStart` (a mark on every capture, and on `focusOrder`: `{ open, name, walkBeganInside }`), and the Tab walk begins inside an open modal dialog (`role=dialog|alertdialog` with `aria-modal="true"`, or a `:modal` `<dialog>`) instead of at the top of the document, where the first Tab landed on the skip link. `focusOrder.focusReset.scope` says `dialog` or `document`. `CAPTURE_PROTOCOL_VERSION` 29 to 31.

## 0.20.0

### Minor Changes

- 61284e0: A capture request may carry `frozenPage` (`{}`, or `{ "clock": "<ISO instant>" }`) to capture a frozen copy of a page so that two captures of it are identical. The worker starts Edge on a blank page with every host but the page's own unresolvable, blocks and records any other request (IP literals too), fixes `Date` until the page has loaded and seeds `Math.random`, `crypto.getRandomValues` and `crypto.randomUUID` before the page's scripts run, forces the clean start, and waits for network idle and a scroll pass before the first read. The capture records `frozenPage` and `frozenPageBlocked` marks. A request that also carries `auth` is refused with a 400. Without `frozenPage` a capture is unchanged, and `CAPTURE_PROTOCOL_VERSION` does not move.

### Patch Changes

- c0f2c25: The heading, form field, graphic and link sweeps walk the page once from its end instead of twice, so big pages reach the link, list and frame sweeps before the capture deadline; a sweep that hears nothing at its first step presses Escape and tries once more. `CAPTURE_PROTOCOL_VERSION` is 30: leaf rows are in reverse document order, and a page with more than 150 elements of a type records its first and last 150. The `sweep` mark gains `forward`, `anchored` and `silentRecovery`.

## 0.19.5

### Patch Changes

- cd0eabf: The structure sweep starts with the caret at the document's end on every capture, and a live region that updates during a step no longer replaces that step's element, so two passes of a page list their headings, links and other rows in the same order. `CAPTURE_PROTOCOL_VERSION` moves from 28 to 29.

## 0.19.4

### Patch Changes

- 549e3a1: A capture whose first read is a console, the taskbar or the desktop fails as `screen-reader-mute` (the worker retakes it once) whatever the length of the transcript, instead of recording the console as the page. The published launcher minimises its own console window before serving, and the `taskkill` calls the worker spawns run hidden.
  
  A capture refused as `foreign-window` (another window took the foreground, found after the evidence was read) is now retried once by the worker, after the window is minimised and the browser brought forward, instead of failing at once.
- 13ef8d9: A Tab walk whose browser stops answering fails the capture as `browser-lost` and the worker retakes it once, instead of recording another window as the page's tab order.

## 0.19.3

### Patch Changes

- 5fe1bb9: An abandoned capture (a renderer over the memory limit, or the hard timeout) holds the worker busy until it has ended, so it can no longer drive the next capture's NVDA or end its browser. A request that arrives meanwhile gets the usual 429, and `/health` reports `busy: true` and `lastAbandoned` (`url`, `fault`, `waitedMs`, `settled`). When the capture's own hard timeout passes with the orphan still running, the worker logs it and stays busy until it ends. A capture that is not abandoned frees the worker as before. No `CAPTURE_PROTOCOL_VERSION` change: an abandoned capture still answers 500 with the same `fault` and `error`.

## 0.19.2

### Patch Changes

- 1b306e8: A Tab walk that has no exact element identity to end its lap on (focus inside a cross-origin frame, a failed read, or a first stop with no identity) now ends when the returning stop has the first stop's control name and the stops after it match word for word. The returning stop's state may read differently (crates.io's search field: `required, parser`, then `required, selected parser`). Before, such a walk ran to the 150-stop cap. The walk records its first lap only, as an identity-ended walk does.
  
  `CAPTURE_PROTOCOL_VERSION` moves from 27 to 28. Captures cached at 27 are not reused.

## 0.19.1

### Patch Changes

- 099a61b: The clean-state step ends the capture profile's browser before it deletes the profile's page-state stores. An earlier Edge that was still running held `Default/History` and `Default/Sessions` open, so two captures in a row failed `browser-state-not-cleared` and the gate job dropped the box (A11-679). Every process of the capture profile (matched on `--user-data-dir`, so an Edge on another profile is never touched) is ended with an awaited `taskkill /f /t`, and the worker waits up to 10 s for them to leave. A store that is still locked is retried once, after the processes are ended again, and only then is the capture refused. The refusal names the holder from the Windows Restart Manager, for example `held by msedge.exe (pid 4312)`, or says that no holder was found or could not be read. The blind 6 x 500 ms retry is removed.
  
  A capture that fails before it reads the page now ends its browser and stops the screen reader, whatever the fault (a reused browser is still kept, as before). On `wrong-page` it ends the whole profile, because a launch onto a running profile hands the URL to the old instance and the window on screen is the earlier one. The marks are `profileProcessesEnded` (`found`, `remaining`, `waitedMs`, and `listError` when the process list could not be read) and, on `browserStateCleared`, `holders` and `attempts`.
  
  `CAPTURE_PROTOCOL_VERSION` does not change: what a capture records is the same.

## 0.19.0

### Minor Changes

- 0c98ae3: Each capture starts clean and reads a calmed page (A11-667). The browser is launched fresh for every capture and the durable profile's page-state stores (history, visited links, cookies, storage, cache, session files) are deleted first, so a second pass no longer reads links as `visited`; `A11Y_REUSE_BROWSER` now defaults to off (`reuseBrowser: true` still opts in). Edge launches with `--force-prefers-reduced-motion` and `--disable-smooth-scrolling`, the page's CSS animations are paused and its transitions stopped once it settles and again before the Tab walk, and the walk waits for scrolling to settle (stable for 100 ms, at most 1 s) after each Tab before NVDA is asked. New marks: `browserStateCleared`, `pageCalmed`, and `scrollSettle` on `focusOrder`.
  
  A capture whose page cannot be calmed fails with `page-not-calmed`. A capture whose page-state stores cannot be deleted fails with `browser-state-not-cleared` rather than launching with history.
  
  `CAPTURE_PROTOCOL_VERSION` moves from 26 to 27. Captures cached at 26 are not reused.

## 0.18.0

### Minor Changes

- 35e9c69: The Tab walk stays in the page. It ends the moment focus leaves the page's document (`stop: "left-page"`, with `leftPageBy: "cdp" | "phrase"`) and records none of Edge's own controls (Search tabs, New Tab, Back, Refresh, Not secure, the address bar and the rest). It ends a lap on the first element's identity (backend node id and frame path) rather than on the spoken words, with the phrase test only inside a cross-origin frame; 150 stays as a safety cap. Every walk starts from the document start (a temporary focusable element is focused and removed, not just a blur), and the mark's `startCheck` says whether the first Tab landed in the page. An empty walk is retried once, and a second empty one carries `emptyReason`, on the mark and on `observed.focusOrder`.
  
  `CAPTURE_PROTOCOL_VERSION` moves from 25 to 26. Captures cached at 25 are not reused.

## 0.17.0

### Minor Changes

- 3ca3d8d: A capture now records the page's document height, scroll position and link count just before and just after the structure sweep, on one `sweepPageExtent` diagnostics mark. NVDA's caret scrolls the page as it sweeps, so a page that loads more as it is scrolled (infinite scroll) grows under the sweep; the mark lets the measure tell that apart from a prediction fault. It holds readings only, with no verdict. A failed read is `{ error: "not measured" }`, and a sweep that left the site records `after: { error: "left the site" }` with no second read. Nothing NVDA hears changes, and `CAPTURE_PROTOCOL_VERSION` is unchanged.

## 0.16.1

### Patch Changes

- 0ac86e4: The wrong-window check now matches the page title's words as whole spoken words, so a capture of the taskbar, the console or the desktop is no longer passed for a page titled "Ask", "Lan" or "Gram". A page word may still end inside a spoken word when the 25-character prefix cut it, and may start where the word before it ended ("W 3C" carries "W3C").

## 0.16.0

### Minor Changes

- 708aaee: The worker guards its capture browser's memory (A11-650). After every capture it closes the capture's tabs, and ends the browser when a capture-profile process is over `A11Y_RENDERER_LIMIT_MB` (2048) or the capture was abandoned. A watchdog fails a capture `renderer-over-limit` when one passes the limit mid-capture. `/health` gains `checks.freeMemory`: below `A11Y_FREE_MEMORY_FLOOR_MB` (1536) the worker is `ready: false` with the numbers in its reason, recovers before taking work, and refuses a capture it cannot make room for with a 503 `low-memory` (not a 429).

## 0.15.0

### Minor Changes

- 9d97b03: Captures are taken in a maximised 1920x1080 window (was a 1024x768 window). `windowSize` on `/health` reads `1920x1080`, so captures taken at 1024x768 are not reused. Focusing the browser window now keeps it maximised: it used to restore it, which would have shrunk a maximised window before every capture.

## 0.14.4

### Patch Changes

- d81a3f0: A `formState` can name `open:`, a button that shows the form, such as "Show search". The configured pass presses it once, before it looks for the fields, and leaves it open. It is not pressed if it reads expanded or pressed, or is not a button, and it is not taken for a field or the submit of the same name. `interaction.formFill.open` says what became of it: `{ control, found, pressed, state, why }`. A request without `open` is handled as before.

## 0.14.3

### Patch Changes

- 745cc88: `observed.focusOrder.leftOpen` no longer names a combo box, edit or tree view item whose activation was only a focus move: NVDA's Enter on these switches to focus mode and clicks nothing. It is left out only when focus then read that control collapsed, so one that opened on focus, or whose focus read failed or landed elsewhere, is still named. `CAPTURE_PROTOCOL_VERSION` stays 25: the record's fields are unchanged, and a v25 record captured before this release can have its `leftOpen` recomputed from `stateChanges` with `leftOpenBeforeWalk`.

## 0.14.2

### Patch Changes

- d96b0c6: A capture of a page whose title NVDA says differently ("GOV.UK" is spoken as "GOV dot UK") no longer runs the Windows foreground-window probe on arrival and again after the evidence. Extra spoken words are allowed only where the page title has a symbol, so "Microsoft 365 Copilot" still does not pass for a page titled "Microsoft Copilot".

## 0.14.1

### Patch Changes

- 2d00cd9: A page with almost nothing to read is no longer refused as `screen-reader-mute` because NVDA says a symbol in its title out loud. "GOV.UK" is spoken as "GOV dot UK", and the wrong-window check looked for the exact title. It now looks for the title's words in order, up to 25 characters of them. A page title with no letters or digits is treated like an unreadable one: only shell windows are caught.

## 0.14.0

### Minor Changes

- dd92b5c: A disclosure the sweep opens is pressed again, so the rest of the sweep and the Tab walk are of the page as loaded. Each `stateChanges[]` entry carries `restored` (`true`, `false` with `restoreError` when the press threw, or `null` when it was not pressed), and `observed.focusOrder.leftOpen` names every control not shown closed when the walk started. A sweep therefore no longer lists, or with `probeForms` presses, what is only inside a disclosure.
  
  A capture whose foreground another window took (an Edge or Microsoft 365 Copilot window) has that window minimised and the page read again on arrival, and ends with the new fault `foreign-window` if it is still there, or if it is found there after the probes.
  
  `CAPTURE_PROTOCOL_VERSION` moves from 24 to 25. Captures cached at 24 are not reused.

## 0.13.13

### Patch Changes

- 095d6eb: A capture whose screen reader spoke a window other than the page is now a retryable fault, not a success. The window's spoken title is compared with the page's own title; when it does not contain it, and the transcript is at most two identical phrases, the capture fails. A `cmd.exe` console read as two identical phrases on Windows 11 build 26200, and the taskbar read as one phrase on 22631, both came back as `["blank","blank"]` or `["Taskbar"]` and were returned as a capture. The worker now cold-starts the screen reader and captures again with the browser in front. When the page's title cannot be read, only shell windows are caught.

## 0.13.12

### Patch Changes

- 7c39099: A capture no longer takes Chrome DevTools `Page.bringToFront` as proof that the browser is in front. On Windows 11 build 26200 that request resolved while the foreground stayed on the launcher's `cmd.exe`, NVDA started there, and the capture read `["blank","blank"]`. The foreground handle read back from the operating system now decides; a refused request is retried with a synthetic Alt press and then an attached input queue, and the winning method is reported. Where the operating-system check cannot run at all, the earlier behaviour stands.

## 0.13.11

### Patch Changes

- 56afaea: The per-direction cap on a quick-nav sweep is lowered from 250 steps to 150. On a page that runs to the cap, a sweep now stops after 150 steps where it used to stop after 250, so a form whose fields lie past step 150 is read less and is recorded as incomplete. Ordinary pages are not affected. The cost of the lower cap as evidence is not yet measured.

## 0.13.10

### Patch Changes

- 3b6b476: The `sweep` diagnostic mark now splits each direction's time into four buckets: `tripItemMs` is the `onItem` work between round trips, which the three trip buckets never covered, so the four add up to the direction's time. The trip buckets are measured with `performance.now()`, so a sub-millisecond round is no longer read as zero. The evidence a capture records is unchanged; the mark only gains a field and its numbers are fractional milliseconds.

## 0.13.9

### Patch Changes

- 4d01f94: The `sweep` diagnostic mark now splits each direction's round-trip time into `tripPerformMs` (the NVDA keystroke), `tripLogMs` (the speech-log reads) and `tripQuietMs` (the silence waits), under `prevSplit` and `nextSplit`. The evidence a capture records is unchanged; the mark only gains fields.

## 0.13.8

### Patch Changes

- 91a69ac: The per-field activation under probe-forms takes a quarter of the time left when its sweep begins, not a half (a11ign/agent-org#1643). On a runner's `survey.html` the activation spent 98.2 s of the 187.6 s that half allowed; a quarter binds there. The recapture reads the time and how many fields went unactivated.

## 0.13.7

### Patch Changes

- fc488ce: Each branch the screen loop takes now records the alerts and controls the screen showed. `alerts` lists every `alert` control as its role and accessible name, and is `[]` when the screen had none, so "no alert" and "not recorded" are different readings. `controls` lists every control the same way, so a field error that is not an `alert` role is visible beside the alert. A branch that stops the loop carries both too. Only roles and names are recorded: a field's value and a control's class name never reach a branch.

## 0.13.6

### Patch Changes

- d7437b5: The probe-forms path never presses a control that names an identity provider. `Continue with Google`, `Sign in with Apple`, and the Microsoft, GitHub and Facebook forms were classified as a submit by `probeKindFor` and pressed whenever probe-forms was on, which takes the page to the provider's own login. Now such a control is no probe at all, as a submit, a task or a disclosure, and the plain `Continue` or `Sign in` beside it is still the submit. The provider list is one constant, `PROVIDER_NAME` in `capture-pure.ts`, that the screen loop and the probe both read, so a provider added to one cannot be missing from the other. This is the probe path's counterpart to the screen loop's fix (a11ign#5494).

## 0.13.5

### Patch Changes

- 8b1f3a3: The `left-origin` sentence no longer calls an identity-provider redirect SSO "which v1 does not do". It now says that a redirect to an identity provider the flow does not declare ends the run, and names the `idp-origins:` declaration that allows it; SSO beyond that is still not supported. The CLI prints the same sentence, and the two are held to one literal by a parity test.

## 0.13.4

### Patch Changes

- efe126d: The worker's server now starts when the launcher reaches it through a symlink or a directory junction. Before, it compared the real path of its own module with `process.argv[1]` as typed, found them unequal under a linked `node_modules` path, took itself for a library, and exited 0 with no output: worker-5 went down that way after a provision (a11ign#5155). Both sides are resolved to real paths before the comparison, and a path that does not resolve is not an entry point, so importing the module still stays silent. A run by a real path is unchanged.

## 0.13.3

### Patch Changes

- 3ef5504: The login's screen loop presses the app's `Sign in` once per login. The app's callback page comes back as the landing screen while its token exchange is still in flight, and the loop pressed `Sign in` again, starting a second login on top of the first. Now a landing is pressed once per loop: a landing that returns after another screen is waited on and never pressed. This is the worker's copy of the fix for a11ign#5534 in the CLI.

## 0.13.2

### Patch Changes

- aa9b956: The login's screen loop never presses a provider-named control as a typed form's submit. `Continue with Google` (and `Sign in with Apple`, Microsoft, GitHub, Facebook) was taken by page order, so a tenant that shows it beside the plain `Continue` could have the provider's button pressed. Now a provider's control is never the submit; among several candidates the exact name (`Continue`, `Log in`) wins; and when several share no exact name the typing form is `ambiguous`, so the loop waits instead of guessing. This is the worker's copy of the fix the CLI already carries (a11ign#5493).

## 0.13.1

### Patch Changes

- 657986a: The worker's screen loop presses the app's own sign-in button on a signed-out page that asks for nothing: no field, and exactly one control named "Sign in" or "Log in". Before this, a login that started on such a page (the Auth0 test app's "Sign in required") ended `unknown-screen` before it reached the identity provider. The CLI's loop learned this in a11ign/a11ign#5289 (#5278), and this ports it to the worker's copy, which is the loop that runs a capture's login. A page with two such controls is still not pressed, and a landing page that comes back unchanged is pressed once and never again.

## 0.13.0

### Minor Changes

- ccbdc8d: The package publishes a Windows launcher, `launcher/run-server.cmd`, and the foreground-lock script it runs beside itself, `launcher/apply-foreground-lock-timeout.ps1`. The launcher resolves its own location inside `node_modules/@a11ign/screenreader-worker/`, starts `dist/server.mjs`, and takes the host's working directory from argument 2 or `A11Y_WORKER_DIR` (refusing to start when neither is set) instead of assuming the package sits three levels under a checkout root. The checkout's `src/run-server.cmd` is unchanged for now (ADR 0045, cut 5 of 9).

## 0.12.0

### Minor Changes

- f1c2417: The worker's flow interpreter learns four step keys, with the same semantics and refusals as the CLI's (`packages/cli/src/auth/flows.ts`, `interpreter.ts`): `when: {kind, name}` runs a step only when that control is on the page, and skips it without failing when it is not; `optional: true` on a `fill`, `choose`, `check` or `press` waits the bind bound and skips the step only when no control of that name ever appeared, and still errors on an ambiguous match; `dismiss-if-shown: {control, within?, nth?}` presses a control when it is on the page and skips the step otherwise, reading the page once and never waiting. Every skip is recorded as an `authStepSkipped` mark carrying the phase, index, verb, name and reason.
  
  `auto: true` is refused by name: it hands the screen to the CLI's built-in login loop, which the worker runs only for `auth.loginBlock`, so a flow cannot ask for it. `when:` is refused on `capture` and `dismiss-if-shown`, `optional:` on steps that cannot bind a control, and the login's last `expect:` may not carry `when:`, because that step always runs.

## 0.11.0

### Minor Changes

- 7d3767f: `/health`'s `environment` carries `edgeUpdaterGuard`, `{state, checkedAt, reenabled}`, read from `C:\ProgramData\a11ign\edge-updater-guard.json`, the record the elevated `a11y-edge-updater-guard` task writes. The worker runs unelevated and cannot read Edge's update tasks (`edgeUpdater` in `/diagnostics` returned `tasks: []` on a guest carrying three disabled ones), so a re-enabled updater was unreadable from the fleet; the record is the one reading it can open. `state` is `ok` (checked within 45 minutes, nothing re-enabled), `drift` (the last run found the updater re-enabled and put it down), `stale` (the last run is older than 45 minutes, so the guard stopped) or `absent` (no record: a box not yet provisioned with the guard); a record that cannot be read as one, or a read that fails for any reason but the file being absent, is `unknown`, never `ok`. Sampled on the same timer tick as `windowsBuild`, never on the request path, and not memoised: the guard rewrites the record every run. The fleet reports `edgeUpdaterGuard.state` as `REPORTED_ONLY` (#4405).

## 0.10.0

### Minor Changes

- a65789c: The worker holds its own copy of the login screen loop and runs it for a request carrying `auth.loginBlock` (`url`, `usernameEnv`, `passwordEnv`, `totpEnv`, `check`, optional `organization`): `src/screen-loop.ts` is a pure copy of the CLI's, `src/auth-flow.ts` drives it over CDP. A screen is classified by accessible name and `autocomplete` token, never by CSS; the loop acts only when exactly one screen matches, never re-acts on a screen it already acted on, and stops at once on a bot check, an account lock or a wrong password.
  
  The wire carries variable NAMES only and is validated again on arrival: a value where a name belongs is refused naming the key, never echoing the value; `loginBlock` with `login` or `state`, an unknown key, or a `url` off the app origin is refused. A secret the environment holds malformed is refused before launch; an unset authenticator secret ends the loop `mfa-required-no-seed` rather than guessing. The app origin and `idpOrigins` are asserted before every observation and every fill, and a TOTP code is generated immediately before it is typed and never reused within a window.
  
  `screen-loop.ts`, `totp.ts` and `otpauth.ts` join `WORKER_FILES`, so **`/health.code` changes for every worker** and the fleet reads every worker as stale until it is redeployed.

## 0.9.0

### Minor Changes

- a8bffa5: `/health`'s `environment` carries `windowsBuild`, `"<build>.<ubr>"` (for example `26100.4652`), read from the registry's `CurrentBuild` and `UBR` under `HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion`. `windowsVersion` is `Win32_OperatingSystem.Version` and does not move when a monthly cumulative update lands, so two boxes one update apart read the same; the revision does. It is a NEW field and `windowsVersion` is unchanged, because `windowsVersion` is half of the capture cache's `os` key and appending the revision to it would invalidate every cached capture. `windowsBuild` is not in any key. It is sampled on the same timer tick as `windowsVersion`, never on the request path, and an unreadable or half-read value (a key without `UBR`) reports `"unknown"`. The fleet reports it as `REPORTED_ONLY` first, and it graduates to `MUST_MATCH` once the fleet reads one value (#4405).

## 0.8.0

### Minor Changes

- 847b9da: The form-control census reports `form` (the index of the owning form in `document.forms`, absent when there is none) and `required` (the attribute, not `aria-required`) on each control, and `populatedFromEarlier` on an email field with an earlier email in the same form: a sentinel is written to the earlier field through the native value setter, `input` and `change` are dispatched, and the answer is whether the later field's value changed to non-empty. Both fields are restored. This is the first census key that writes to the page's fields; it presses no button. Other controls carry no `populatedFromEarlier` key.
  
  `CAPTURE_PROTOCOL_VERSION` moves from 23 to 24, because the capture cache would otherwise keep serving captures that lack the fields. Captures cached at 23 are not reused.

## 0.7.0

### Minor Changes

- e03419a: The worker is TypeScript. Its 37 `.mjs` (`src/`, the config and smoke files at the root, `scripts/write-code-version`) are `.ts`, converted by `@a11ign/toolchain`'s `js-to-ts`, and `mjs-ratchet.baseline.json` is EMPTY: a new `.js`, `.mjs` or `.cjs` fails `pnpm test`.
  
  What a consumer sees: `exports.*.types` point at `dist/*.d.ts` where they pointed at `dist/*.d.mts` (Rslib names a declaration after its source, and the source is `.ts`); the `exports` and `bin` runtime targets are unchanged (`dist/*.mjs`). `WORKER_FILES` names `.ts` files, so **`/health.code` changes for every worker**, and a fleet that compares it reads every worker as stale until it is redeployed. A guest runs `src/server.ts` and `src/capture/nvda/capture.ts` (`run-server.cmd`, `run-capture.cmd`) under its pinned Node 24, which strips the types itself; `windows-trim` is spawned beside whichever extension the server was loaded as.
  
  `pnpm run build` runs its last step under `tsx` (a new dev dependency), as does `eslint.config.ts` under `jiti`: the Node 22 on this host is built without type stripping.

## 0.6.0

### Minor Changes

- 6cbf34a: The form-control census reports `pasteCancelled` on each password field: whether a cancelable `paste` event dispatched at it was cancelled, which reads the outcome of `onpaste="return false"` and of a `paste` listener alike. Other controls carry no such key.
  
  `CAPTURE_PROTOCOL_VERSION` moves from 22 to 23, because the capture cache would otherwise keep serving captures that lack the field. Captures cached at 22 are not reused.

## 0.5.2

### Patch Changes

- 4b8184d: The repository holds one package at its root: the private, never-published `nvda-speech` Python subtree moved from `packages/nvda-speech/` into `src/nvda-speech/` and `pnpm-workspace.yaml` is gone (a11ign/a11ign#4214). Nothing in the published tarball changes.

## 0.5.1

### Patch Changes

- 6975ae7: The repository counts its `.js`/`.mjs`/`.cjs` source files against a committed baseline (`mjs-ratchet.baseline.json`, 37 basenames, no exceptions), through `@a11ign/toolchain/mjs-ratchet` (pin 0.1.2 to 0.1.4). `src/mjs-ratchet.test.ts` is run by the existing `pnpm test`: a new such file fails and is named, a drop passes and says the baseline can be lowered. Development tooling only; nothing the package ships changes.

## 0.5.0

### Minor Changes

- d38780d: `node capture.mjs <url> <outFile> [steps] --auth <plan.json>` runs an authenticated capture on the worker's own machine and prints the heading NVDA announced after the login. The plan is the wire `auth` object a capture request carries, validated by the worker's own validator; its `fromEnv` credentials are read from that process's environment, and a variable that is unset or empty stops the run with a sentence naming it before anything is launched. It also prints whether `A11Y_DIAG_SKIP_LOGIN_MARK` is set in that process, so a transcript says which of the two runs it is.
  
  Nothing in the request protocol, the server or the CLI changes, and no remote path is opened: the CLI still refuses a remote `--worker` for an auth request and the server still answers `403` to a non-loopback peer. The credentials must be fakes belonging to no account, since the transcript is written to the output file. Without `--auth`, `capture.mjs` is exactly what it was.

## 0.4.0

### Minor Changes

- 3f0b64f: A login may now pass through an identity provider, and a diagnostic switch can show whether the mark after a login matters. Neither was in 0.3.0, so a worker built from it refuses a login that leaves the app's origin with `left-origin` before NVDA is started.
  
  - **`auth.idpOrigins` is a new optional request field**: a list of exact origins (scheme, host and port, no path, query, fragment or credential, and no wildcard) that the login steps, and only those, may navigate through. The list is normalised to `URL.origin` and de-duplicated. An entry that is not an origin, or is the app's own origin, is refused with `auth.idpOrigins entry <n> …` and never echoed back, since a request may have put a credential in it. Absent means none, and the plan keeps its old shape. An origin that is not listed still ends the capture `left-origin`, and so does any origin after the login, in the `flow` steps.
  - **The window is marked navigated after a login even when the requested page is not loaded again.** A login that ends on the requested page used to skip the reload, so the mark NVDA needs to re-read its buffer was never made. It is now made once the sign-in has finished.
  - **`A11Y_DIAG_SKIP_LOGIN_MARK=1` is a diagnostic-only switch** in the worker process's environment (not in a request): the login then does not mark the window, and the capture's record carries `loginMarkSuppressed`. Only the exact value `1` turns it on, and it is read at each capture; unset, empty, `0` or anything else changes nothing. No request field, CLI flag or Action input can set it. **A capture taken with it set is not a product reading.**

## 0.3.0

### Minor Changes

- e3cb5e1: `codeVersion()` with no argument works from the built package. It returns the hash of the `src` the package was built from, written into `dist/code-version.mjs` by `scripts/write-code-version.mjs` after `rslib build`, where it threw ENOENT because the built `workerSourceDir()` is `dist/`. `codeVersion(dir)` is unchanged, and so are `src/code-version.mjs`, `WORKER_FILES` and every worker's `/health.code` (`912bd620a9960d40`). `workerSourceDir()` still names `dist/`, which is not the source a guest runs, so a consumer that wants the expected hash calls `codeVersion()` and no longer passes it.

## 0.1.0

### Minor Changes

- da71e44: The first release from this repository: the worker's source and its history (392 commits, moved out of `a11ign/a11ign` with `git filter-repo`), published by npm trusted publishing over OIDC with provenance and no stored token.
