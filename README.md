# `@a11ign/screenreader-worker`

Drives a **real NVDA screen reader** through real navigation on Windows and returns what it announced.

**Windows only, with an interactive desktop session.** Not a limitation to be worked around: NVDA is a real
Windows application, and guidepup needs a logged-on desktop to drive it. A service, an SSH session or
`utmctl exec` all land in session 0, where NVDA reports its own absence as
`nvda.start failed: NVDA is not supported` — which reads like a broken install and is not one.

```bash
npm install @a11ign/screenreader-worker
npx a11ign-nvda-worker            # serves on :8765
```

## The HTTP contract is the API

Almost nobody should import this package. A capture needs Windows, NVDA and a desktop, so the normal shape is
a small Windows worker serving HTTP to a controller running anywhere:

```
POST /capture      { url, task?, probeForms?, probeFocus?, probeTables? }  → the capture
GET  /health       readiness, vitals, environment, code hash, the box's own recent errors
GET  /diagnostics  Edge profile sizes, orphan processes, NVDA config + logs   (on demand — it walks disks)
```

**Dispatch on `ready`, not on `ok`.** `ok` only ever meant "the HTTP server is answering", and a worker
answered it while NVDA could not start — which is how this pool's dominant failure hid for a day. `ready` is
about the *environment*: Edge is resolvable, `ForegroundLockTimeout` is 0, the worker is free. `ready: false`
right after a boot is normal and self-correcting.

Watch **`vitals.recoveries`**. It counts faults the worker papered over. The worst fault this pool has had
produced *zero* failures — one guest's NVDA went mute on 4 of 4 captures, the retry absorbed every one, and the
only symptom was 122.9 s per capture against a healthy peer's 40.6 s.

`POST /capture` also takes `screenReaderBackend`: `"own"` (the default since A11-933), our own build of NVDA with its
add-on (A11-814), or `"guidepup"`. `A11Y_SCREEN_READER_BACKEND` in the worker's environment names another default. The capture's `environment.screenReaderBackend` says which one ran; an
`own` capture reports `guidepupVersion: "none"`. A worker without our NVDA (unpacked in `A11Y_OWN_NVDA_DIR`, default
`%LOCALAPPDATA%\a11ign\own-nvda`) refuses `"own"` with the fault `own-nvda-not-installed`, and any other name is a 400.
The evidence lists keep their shape, one phrase per key; every utterance, with its cause and time, is in the
`ownNvdaRecord` diagnostics mark. Before each read-through an `own` capture asks NVDA which mode it is in, toggles back to browse mode
with `NVDA+space` up to three times, and marks what it found as `readMode`; NVDA that stays in focus mode fails with
`own-nvda-focus-mode`. The wait for a mode ends on what NVDA says it has, not on a time, and one that fails is the
`reason` of `readMode` ([docs/own-nvda-waits-a11-1116.md](docs/own-nvda-waits-a11-1116.md)). It needs a build of our NVDA whose add-on sends `mode`; an older one fails with
`own-nvda-build-outdated`. `ownStepPauseMs`, a whole number from 0 to 1000 and `0` when absent, makes our session wait
that long after each key
(typed text counts as one); it is a 400 without `"own"`.

**A deploy can ask this release which builds of our NVDA it takes** (A11-1060), before a capture fails with
`own-nvda-build-outdated`. `node dist/own-nvda-build.mjs` answers for the install on the box, and `--list` for a build's
`*.files.sha256` on stdin, with one line of JSON: `installed` (`null` for a list), `accepted`, `found`, `needed` and `lacks`.
It exits non-zero only when it cannot answer. **A new need or a new build of the add-on is added to the table in
[`src/own-nvda/builds.ts`](src/own-nvda/builds.ts)**; a build the table does not list is refused.

**An `own` capture makes sure NVDA is in the page** (A11-973). `documentReady` checks the window's title, which the
browser's window has whether or not NVDA is in the page. So once a capture, after the title and before anything reads the
page, an NVDA with no browse or focus mode is asked to take its focus again, and up to 5 s is waited for a ready buffer;
failing that the page is brought to the front and it is asked once more. No key is pressed. The `documentFocus` mark says
whether anything was `asked`, each of the `answers` (`inDocument`, `source`, `mode`, `waitedMs`), `waitedMs`, whether the page
was `broughtToFront` (`null` when not tried), and how it `ended`: `had one`, `taken again`, `none, in the page` (the page put the focus where NVDA
has no mode, such as an application region; the capture goes on) or `none`. `none` fails the capture with
`own-nvda-no-document`, naming what NVDA's focus is on, after one retry with a fresh NVDA. Just before that fault a
`noDocument` mark records (A11-990) what the page says of itself then (`page`: `visibilityState`, `hasFocus`, or an `error`)
the browser's processes (`processes`: `count`, `largestType`, `largestMb`, or `ok: false` with a `reason`) and the desktop (`windows`: `ok`, the `foreground` window, and every visible top-level window, front first, with `handle`,
`title`, `className`, `owner` process, `rect`, `minimised`, `maximised`, `cloaked` and `exStyle`; `ok: false` with a
`reason` when the list could not be read, which is not an empty list). It needs a build whose add-on's
`hello` says `focusCommand`; an older one fails with `own-nvda-build-outdated`.

**An `own` capture does not let a key overtake the page** (A11-973). In the route probe, when activating the first link
replaced the page, Tab waits until NVDA has the new document ready and has run its `documentLoadComplete` (or 1 s has passed
since it was ready), with NVDA's queue empty; after 5 s Tab is pressed anyway. The `routeDocument` mark says whether the page
was `replaced` (`null` when its origin could not be read, and then nothing is waited for), how the wait ended (`endedBy`:
`complete`, `ready`, `ceiling`, or `null` with no wait) and `waitedMs`. An Escape pressed in browse mode goes to the page,
which may move the focus: it ends once NVDA has run a `gainFocus` and its queue is empty, or after 400 ms, and what NVDA says
in that time is that Escape's step (kind `escape` in `ownNvdaRecord`). guidepup waits for none of this and has no such mark.

**An `own` capture reads once the page's buffer is quiet** (A11-969). After the buffer refresh and before the first Escape
and Control+Home, once a capture, it waits until NVDA has not updated the focused document's buffer for 6 s, or 12 s have
passed since the wait began. The `bufferQuiet` mark says `endedBy` (`quiet` or `ceiling`), `waitedMs`, `changes`,
`lastChangeMs` and the buffer's state at the end. It needs a build whose add-on's `hello` says `bufferChanges`; an older one
fails with `own-nvda-build-outdated`. A modal that opened during the wait (`modalOpened`) is not closed by the Escape that
follows, unless focus types. The wait counts against the capture's `maxMs`. guidepup waits for nothing and has no such mark.

**Before each key an `own` capture waits for the page to have caught up** (A11-1091,
[the rule and its sources](docs/page-caught-up-a11-1091.md)). The page is asked what changed (NVDA's buffer updating with
nothing changed counts only where a frame or a custom element that may hide a change is drawn); where something changed near
what the key will read, the key waits until nothing has changed there for 300 ms and NVDA says the same place and text
twice. "Near" is reading order for what comes into the page and for images still loading (between the current line and the
next in the document, wherever it is drawn), and the two lines' rectangle for a change to what was there. Text put in, taken
out or changed in length before the current line is waited for too, since it moves NVDA's place; a change of the same length,
a style or a picture there is not. `catchUp.byHeight`
counts the questions where no element of the lines was found and height alone decided. After a load or a reload the whole page must be loaded and quiet for 500 ms. A still page is not waited for. A wait
ends on a bound (4 s, 1 s before an Enter, a Space or typed text, 20 s a capture for the waits near a line) and the record says so:
`caughtUp` on a step that waited, `catchUp` for the capture, in `ownNvdaRecord`, and on each step the page was asked before
`question`, what was asked and answered (typed text is asked about once a call), and `heldMs`, the whole time that took
before the key, which is what an activation's page load loses. `ownCatchUp: false` leaves the waits out,
for measuring only; it is a 400 without `"own"` or when it is not a boolean. It needs a build whose add-on's `hello` says
`nearLine`.

`ownFocusPlace` (A11-1124) is about NVDA+Tab, the one key of a Tab stop that can say "off screen". `"off"` (the default)
asks nothing. `"record"` notes, before each NVDA+Tab, the focused element's box and whether the page has it off screen
beside NVDA's place and state (the add-on's `near`), presses the key, and asks both again 250 ms and 1 s after it. No key
is waited for. Each step's `focusPlace` and the capture's totals are in `ownNvdaRecord`, with no page text. It is a 400
without `"own"` or for any other value. `"record"` is for measuring alone: its later questions add about a second to every
NVDA+Tab, which counts against the key's own 6 s and the Tab walk's time, and every later stop is read that much later than
with the field off. It showed why page 18633 had no "off screen" with our NVDA: the page stood differently, not NVDA's
answer ([`docs/focus-place-a11-1124.md`](docs/focus-place-a11-1124.md)).

`ownTreeRecording: true` (A11-1258) is for finding where a line came from. Our NVDA's add-on then records the buffer
each key was read from, and `node scripts/last-line-nodes.ts <capture.json>` names the nodes behind the last lines of
each sweep: `node` is where the cursor stood as the line was said, and `wentTo.node` where its key left it, which the next
key's script records (NVDA says a line before it moves there, so `wentTo` is the line's own node after a quick-navigation key). The record **holds the page's text**, and recording it costs 10 to 26 ms of NVDA's main thread a key, so it is
for finding causes and never a scored reading. It is a 400 without `"own"`, beside `auth` or when it is not a boolean.
It may be sent beside [`pageTimeline`](#recording-what-the-page-did-pagetimeline-for-finding-causes).

**A recorded capture says whether its record is whole (A11-1296).** Its answer carries `treeRecording` (also a mark of that
name in `diagnostics`, and one log line): `complete`, `buffers` (`sent`, `dropped`: named and never received, `cut`: left out
by a bound, `bytes`), `keysWithNoBuffer` (`count` of `of`), `readsCut`, `eventsLost`, and `missing`: each checkpoint that is
not there, as `{step, key, document, checkpoint, reason}`. The checkpoints are the buffer before the key, the buffer at each
word and, for a focus event's speech and NVDA+Tab, the focus chain. The reasons are a bound (`documentFull`, `sessionFull`),
`lost events`, `a read that failed` (also a focus object the browser answered nothing of), `no ready document`,
`no state before the key` (a key NVDA runs no script for), `a silent key` (the add-on sends the buffer's state with speech
only) and `an add-on without eventOrder`. Speech before the first key is checked too, as step -1. **A reader never takes a gap as "equal".** A silent key is a gap, so `complete` is
`false` on most real pages: read `buffers.dropped` and `buffers.cut` for what a bound or a loss took. A capture that got no
buffer says `error` there and does not fail. Nothing in it is page text.

`ownNvdaRecord` then also holds `order`: every key, NVDA event, buffer change, read and utterance in the order the add-on
numbered them (`seq`), with its time `t`, its mode, and its step and utterance, and `order.clock`, which joins `t` to the
wall clock `pageTimeline` uses. A typed step's keys are not named. It needs the add-on build of run 53285203757 or later
(`own-nvda/builds.ts`): an older one still records, drops past 64 buffers of a document and has no order, and the mark says so.

**Recording changes what a capture reads, so it stays off for figures.** On a page with a carousel a capture with
`ownTreeRecording` and `pageTimeline` had 30 Tab stops where one without had 54. Such a capture may explain a miss and
never score one ([`docs/tree-recording-a11-1296.md`](docs/tree-recording-a11-1296.md)).

`ownPace` (A11-1126) **is for measuring only: production never waits this way, and a wait that production needs ends on a
signal.** It holds our NVDA's keys to the moments of another reader's capture of the same page, to tell the page's time from
the reader's fault. `{ "checkpoints": [{ "event", "type"?, "nth", "ageMs", "spanMs", "keys" }] }`: each checkpoint is a
`diagnostics` mark both captures write (the `nth` of that `event` and `type`, from 1), `ageMs` the page's age there since its
latest `pageSettled`, `spanMs` the other capture's time to the next checkpoint, and `keys` our key calls in that stretch.
After a checkpoint, key call k (from 0) is not made before the page is `ageMs + min(k / keys, 1) * spanMs` old; a later key
is made at once. Where the capture looks at the page and then presses (the walk's start, a look for an open dialog before
Escape, the rest before a press, a title or a count read before its key), the hold is taken before the look. Nothing is held before the first load, after the last checkpoint, after a load the pace does not name (until
its next named mark), or once the capture has ended. The capture's `ownPace` mark records, for each checkpoint reached, the
age asked and the age it had, the checkpoints that never came, and the holds. Holds count against the capture's own budgets,
so a part a budget ended early says nothing; only the Tab walk's limit for one press leaves them out. It is a 400 without
`"own"`, with `frozenPage.holdTimers`, or for any other shape (1 to 500 checkpoints, times to 720,000 ms, keys to 5,000).
There is no default pace. `node scripts/own-pace.ts <guidepup capture> <our capture> [--until <event>]` makes one.

With either backend, the `focusOrder` mark's `scrollSettle.places` holds, for each Tab, where the focused element stood
once the scrolling had settled or been given up on, whether that is off screen, and which ancestors were scrolled.

Before each press of the press step an `own` capture also lets a scroll end: while anything in the top document scrolled
in the last 250 ms it waits, at most 1 s, and the `pressWalk` mark's `rests` says how many presses waited (`count`), for how
long (`ms`), and how often the page could not be asked (`unread`: it did not answer in time, or it is a document with no
dialog watch, such as one a press loaded, where nothing rests). `ownPressAtOnce: true` leaves the wait out, for a
recording that shows what it is for; it is a 400 without `"own"` or when it is not a boolean.

With either backend, the `dialogWatch` mark's `opened` says, for each dialog that opened after the page loaded, what
scrolled in the 2 s before it (when, which element, its position) and how long before it the last scroll, key and focus
came. Each step of `ownNvdaRecord` has `sentAtEpochMs`, on the same clock. `dialogEvents` is unchanged.

With either backend, a read-through that heard only `blank` is anchored and read once more, and then fails with
`read-only-blank`.

With either backend, a capture that read nothing of its page fails, and the worker tries once more on a new browser and
NVDA ([A11-1076](docs/page-not-read-a11-1076.md)):

- `page-never-drew`: the load event did not come and the HTML was still arriving (`readyState` `loading`), or the browser
  shows nothing at all.
- `page-not-read`: the read-through held no line, or only the title, the address and `blank`, and the browser has content
  that was not heard. The `pageNotRead` mark says what was asked and decided.
- `page-never-answered`: the page's renderer crashed while it loaded (known at once); or the load event did not come and
  the page then gave no reply for 5 s to the question of what it holds. The message says which
  ([A11-1120](docs/page-never-answered-a11-1120.md)).

## Holding a page still (`frozenPage.holdTimers`), for experiments

A request may carry `"frozenPage": { "holdTimers": true }` (A11-974, A11-985). It is for experiments that must not
depend on the moment a page is read. **No reference capture uses it**, and a held page says whether two readers agree,
not what a visitor hears. Absent or `false` is off and changes nothing; any other value is a 400.

Three words that are three different things: a **frozen** page is served from a copy with a fixed clock, a **calmed**
page has its CSS animations paused, and a **held** page has its scripts run on a clock of its own.

**The clock.** `setTimeout`, `setInterval`, `requestAnimationFrame`, `Date`, `performance.now` and `Event.timeStamp`
read one page clock. It starts at `frozenPage.clock` and stands still until the worker moves it:

| when | page time |
|---|---|
| before the reading: after the load and network idle, then after the scroll pass | 2,000 ms, then 1,000 ms |
| for each input the page sees, however long the reader takes between them | 1,000 ms |
| for a document nobody prepares (opened by a link or the route probe), after its `load` | 2,000 ms |

**Loads (A11-1264).** Before its clock goes to a later time, and before a move ends, a page asks the worker. While a
load the page can act on is open, the clock stands; when one has ended, what it causes happens first, at the same page
time. So a page acts on a load at one page time however long the load takes.

| load | the clock stands |
|---|---|
| document, script, style, image, font, `XMLHttpRequest`, a worker's requests | until its end |
| `fetch` from the page | until its response; after that only while the page reads a body (`text`, `json`, a reader, `instantiateStreaming`) |
| `<video>` and `<audio>` | until the first frame, an error, or the element asks for no more (`preload`); a `play()` until it is answered |
| `EventSource`, `WebSocket`, beacons, preflights, prefetches, the manifest | never |
| an XHR or `fetch` path asked for over 10 times at one page time | no longer, until the clock has moved |

The wait has a limit, 10 s: for one load, and for all that the clock stands in one preparation or one input, whatever the
page goes on loading. A load still open then is given up: it is named in the mark and, if an XHR, a `fetch` or a media
element, not waited for again in that capture. A giving up does not void the capture. Addresses are compared without
their query, so a path asked for with many different queries counts as one. The page sees this: the media and body-read
methods and `Audio` are wrapped. Events from a worker or a frame in another process can be missed, and media inside a
shadow root is seen only once the page calls `load`, `play` or sets `src`.

A zero delay runs without the clock moving; one started by a timer's callback is at least 1 ms later, and an interval
turn at least 4 ms. A script that spins on a standing clock gets 1 ms per 1,000 reads (`spunMs`); what such a creep
makes due runs in the next move, not at once. The browser itself is never paused. At every 100 ms of a move, a CSS
animation or transition with an end is finished, and an endless one stands at the page's clock. A hidden page (a link
that opens a new tab) has no frames, so its move waits for one real task instead; what the browser delivers only with a frame
(`animationend`, frame-bound observers) waits there until the page
is visible again, held or not.

**Frames (A11-1251).** A frame callback asked for while the clock stands waits. The next frame of a move runs every one
that is due, in the order asked, with one timestamp, promises settling between two of them; one asked for from then on
waits for the next frame. Up to 1,000 run in one real task, and a longer frame goes on in the next, until the move's
ceiling.

**Where a move cannot wait (A11-1104).** A frame Chromium does not render (`display: none`, far off screen in another
origin) has no frames either, and its timers are slowed. A document that gets no frame within 100 ms waits for one real
task at each later slice, and waits for frames again once the one it asked for arrives; the 100 ms are counted on the
real clock through a `MessageChannel`, which is not slowed there. A document whose scripts cannot run (a sandboxed frame
without `allow-scripts`) can be asked but never calls back: its clock is set forward and the move answers at once.
A key call of a held capture is given at least 37 s (its own 6 s and two of the longest input moves, each of which can
wait for loads), so a slow move does not cut it off. A typed character is allowed 500 ms, so a field whose every
character loads something for longer than that can run past its bound.

**An input** is one trusted key press (held keys and a modifier alone are none), or a trusted click, `input` or focus with
no key down, whose events that arrive together are one. The page's own `focus()` and `autofocus` are none, nor is the
same element focused again (a window coming back), and a key only NVDA sees is none. A click, `input`, Enter,
Space (outside a text field) or Escape moves the page at once; Tab, arrows and other focus moves do so after the screen reader's key call has
returned, so it has spoken the stop as it was at the press. The worker's own page scripts get the real timers and
`performance`.

The clock stands still during the scroll pass, so lazy content that a scroll handler loads from its own timer or frame is
not brought in (what an `IntersectionObserver` or the browser loads is).

**Not on the clock:** workers, frames in another process, `requestIdleCallback`, loops over `postMessage`, video, and what
a network message moves by itself (a load is waited for; a socket's or stream's messages are not).

**The mark, `timersHeld`,** written when the guard closes. For each document of the main frame and its same-process
frames: origin and path; `still`, `ceiling` or `notWaited` (no preparation ran on it); what still waits on its clock
(`parked`: intervals, chains, frame loops, single timeouts, the first 20 delays); `movedMs`, `inputs`, `spunMs`;
`ranAfterInput` (callbacks run in inputs' moves), both counted as a move goes, so a document replaced before its move ends keeps
what it had (A11-1012; past a move's first 1,000 frame callbacks they are counted once a task); and the DOM changes after the preparation, `unprompted` apart from
`afterInput`, each with a count and the first 20 (time, kind, element, whether text changed; no page text). A document
that loads after the first preparation is watched from its `load`; a later preparation starts its watch again and clears
its `unprompted` changes, so what the preparation itself causes is not counted. For the
capture: `clock` (`beforeReadingMs`, `perInputMs`, `inputs`, `movedMs`), `void` and `voidReasons`, and the counts of
workers and out-of-process frames. `loads`: `waitedMs` (real time the clock stood for loads), `givenUp` (a `count`,
and the first 20 in `first`: `type`, `origin`, `path`, `openMs`; never a query) and `endless` (a count of
`EventSource` and `WebSocket`). Each document's `hidden` is its last report; `visibility` (`count`, and the first 20 in
`first`, each `hidden` and `atEpochMs`, the document's first report first) says when it changed (A11-990), at the time the
worker received it, and `markedAtEpochMs` is the mark's own time on that clock, so each change can be placed among the
marks' `atMs`. **A capture with `void: true` is not to be counted:** a move reached its real-time
ceiling (`ceiling`: 10 s for the opening, 5 s for an input), a move reached it in a document that had over 1,000 frame
callbacks waiting when it started or during it (`framesPiledUp` instead of `ceiling`: a page that asks for frames from
tasks the hold does not control piles them up while the clock stands; an opening that runs out over several moves says
so if any of them met such a document), or one document made over 1,000 unprompted changes
(`keptChanging`). `ceilings`, present only when there is one, says why, for the first 20: `path` and `input` (counted
from 1; `null` for an opening, and both `null` where the opening ran out over several moves), `why` (`slow`: callbacks
were still due; `silent`: the page did not answer), `realMs`, `hidden` and, only where the callbacks had piled up,
`framesPiled`. Each document says `framesPiled` too, as it last reported. A capture counts as held **only by this mark**: a worker that predates the option ignores it silently.

`node scripts/held-pages-check.ts <url>...` shows on a real page whether it stands still.

## Recording what the page did (`pageTimeline`), for finding causes

A request with `"pageTimeline": true` adds one `pageTimeline` mark to its `diagnostics`: the keys that reached the page,
focus moves, the listeners that ran, media, timers and changes, scrolling and pointer events, on the clock the capture's
keys use. It is for finding why two readers differ and is **never part of a production capture**: it is off unless the
request asks, and the mark says `measuringOnly: true`. It records no page text.

A long capture overruns the record's bounds, so `pageTimeline` may instead name a window of the capture's own marks:
`{ "from": "pageState=sweep:formField", "to": "sweep=formField" }`. A mark is named by its event, or as `event=text`, where
`text` is the whole of one of the mark's string fields. `to` may be left out: the window then ends with the capture. A value
that is neither a boolean nor such a window, or `auth` beside it, is a 400. [The record and what it cannot see](docs/page-timeline-a11-1138.md).

## `CAPTURE_PROTOCOL_VERSION` is not the package version

It versions the **wire contract and the meaning of the evidence**, independently of semver, and conflating the
two would be expensive in both directions: a package major must not invalidate cached captures, and a protocol
bump must not wait for a major.

Bump it when a change alters what the evidence *means* — a new field a signal reads, a probe that announces
differently. It is a cache key, so a bump forces a full recapture. That is the point, and it is why a refactor
must not touch it.

## guidepup is pinned exactly, and that is deliberate

`"@guidepup/guidepup": "0.41.1"` — no caret. guidepup parses NVDA's speech before this package ever sees it,
so **its version is evidence**. Upgrading 0.29.2 → 0.31.0 fixed an intermittent OBJECT REPLACEMENT CHARACTER
(U+FFFC) appended to form-field announcements: 1 in 15 captures before, 0 in 15 after. A caret range would let
`npm update` silently change what a capture says.

## What the programmatic surface is for

```js
import { captureWithNvda, CAPTURE_PROTOCOL_VERSION, codeVersion } from "@a11ign/screenreader-worker";
```

`captureWithNvda(url, options)` is the one-shot path, for a controller that already runs on the Windows box.
`codeVersion()` hashes the worker's own files so a deploy can be verified over the channel the worker serves
on — which matters because push-then-restart can fail silently in both halves, and a check that goes through
the same channel as the action verifies nothing.

Everything else — `capture-core` internals, the speech-socket shim, `browser-session`, the diagnostics payload
shapes — is **not public** and will change without a major.

## One behaviour worth knowing before you read a transcript

NVDA has two modes, and in **focus mode** single letters are typed into the page instead of navigating. A
control activation is a focus change, which switches focus mode on and it *sticks* — so a naive sweep after
activating a form types its own quick-nav keys into whatever has focus. This ran here for 2,122 captures with
every check green, and one site search-as-you-typed them and rendered `1 result for FFffGGggKKkkLLll`, which
was read as a page defect. The sweep now detects the echo and escalates out of focus mode, and reports
`focusModeStuck` rather than "this page has no links" when it cannot recover — because "nothing was found" and
"we could not ask" must never be the same evidence.
