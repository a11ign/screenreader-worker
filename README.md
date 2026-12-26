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
GET  /health       readiness, vitals, environment, code hash
GET  /diagnostics  Edge profile sizes, orphan processes, NVDA config + logs   (on demand — it walks disks)
```

**Dispatch on `ready`, not on `ok`.** `ok` only ever meant "the HTTP server is answering", and a worker
answered it while NVDA could not start — which is how this pool's dominant failure hid for a day. `ready` is
about the *environment*: Edge is resolvable, `ForegroundLockTimeout` is 0, the worker is free. `ready: false`
right after a boot is normal and self-correcting.

Watch **`vitals.recoveries`**. It counts faults the worker papered over. The worst fault this pool has had
produced *zero* failures — one guest's NVDA went mute on 4 of 4 captures, the retry absorbed every one, and the
only symptom was 122.9 s per capture against a healthy peer's 40.6 s.

`POST /capture` also takes `screenReaderBackend`: `"guidepup"` (the default) or `"own"`, our own build of NVDA with its
add-on (A11-814, on trial beside guidepup). The capture's `environment.screenReaderBackend` says which one ran; an
`own` capture reports `guidepupVersion: "none"`. A worker without our NVDA (unpacked in `A11Y_OWN_NVDA_DIR`, default
`%LOCALAPPDATA%\a11ign\own-nvda`) refuses `"own"` with the fault `own-nvda-not-installed`, and any other name is a 400.
The evidence lists keep their shape, one phrase per key; every utterance, with its cause and time, is in the
`ownNvdaRecord` diagnostics mark. Before each read-through an `own` capture asks NVDA which mode it is in, toggles back to browse mode
with `NVDA+space` up to three times, and marks what it found as `readMode`; NVDA that stays in focus mode fails with
`own-nvda-focus-mode`. It needs a build of our NVDA whose add-on sends `mode`; an older one fails with
`own-nvda-build-outdated`. `ownStepPauseMs`, a whole number from 0 to 1000 and `0` when absent, makes our session wait
that long after each key
(typed text counts as one); it is a 400 without `"own"`.

**An `own` capture makes sure NVDA is in the page** (A11-973). `documentReady` checks the window's title, which the
browser's window has whether or not NVDA is in the page. So once a capture, after the title and before anything reads the
page, an NVDA with no browse or focus mode is asked to take its focus again, and up to 5 s is waited for a ready buffer;
failing that the page is brought to the front and it is asked once more. No key is pressed. The `documentFocus` mark says
whether anything was `asked`, each of the `answers` (`inDocument`, `source`, `mode`, `waitedMs`), `waitedMs`, whether the page
was `broughtToFront` (`null` when not tried), and how it `ended`: `had one`, `taken again`, `none, in the page` (the page put the focus where NVDA
has no mode, such as an application region; the capture goes on) or `none`. `none` fails the capture with
`own-nvda-no-document`, naming what NVDA's focus is on, after one retry with a fresh NVDA. It needs a build whose add-on's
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

## Holding a page still (`frozenPage.holdTimers`), for experiments

A request may carry `"frozenPage": { "holdTimers": true }` (A11-974). It is for experiments that must not depend on the
moment a page is read. **No reference capture uses it**, and a held page says whether two readers agree, not what a
visitor hears. Absent or `false` is off and changes nothing; any other value is a 400.

Three words that are three different things: a **frozen** page is served from a copy with a fixed clock, a **calmed**
page has its CSS animations paused, and a **held** page has had its script timers parked.

**The rule.** Every timer the page starts gets 2 s of its own page time, counted from what it asks for and not from the
clock, so a slow and a fast machine stop at the same place. Delays and animation frames are counted apart, 2 s of each:
a wait followed by a fade would otherwise end on a frame more or less.

| what the page starts | what happens |
|---|---|
| a timer or frame from a script, a scroll handler or a network answer | it starts a family with 2 s of page time |
| a timer or frame started by another's callback, or in the promises it resolves | it has what the family has left: the delay asked, at least 4 ms, 16 ms a frame |
| an interval | each turn costs its delay |
| anything that would pass the 2 s, a first timeout longer than 2 s included | parked: never run, and counted; its id still clears |
| a one-shot started within 1 s of a trusted key, click, focus or input event, not by a timer (a script's own `focus()`, `autofocus` and focus during the load are not one) | it runs, whatever its delay, and what it starts has 2 s |

The preparation ends by calming the page and waiting until no timer is left to run (at most 10 s). The worker's own page
scripts get the real timers. **Not held:** workers, frames in another process, `requestIdleCallback`, a loop over
`postMessage`, video, and what a network message moves. A frame loop that runs longer than 2 s is stopped after 125
frames, so what it has drawn by then depends on the machine's frame rate.

**The mark, `timersHeld`,** written when the guard closes: for each document of the main frame and its same-process
frames its origin and path; `still`, `ceiling` or `notWaited` (no preparation ran on it); what was parked (intervals,
chains, frame loops, single timeouts, the first 20 delays); how many one-shots ran after an input; and the DOM changes
after the wait, `unprompted` apart from `afterInput` (within 1 s of an input), each with a count and the first 20 (time,
kind, element, whether text changed; no page text). It also counts workers and out-of-process frames. A capture counts
as held **only by this mark**: a worker that predates the option ignores it silently.

`node scripts/held-pages-check.ts <url>...` shows on a real page whether it stands still.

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
