# Know from two signals that a press has been fully spoken (A11-1049)

After a press, `activateAndCaptureDelta` waited for the first words and then for 600 ms of quiet, 5 s at most. On 18114
both readers recorded `announced: ""` in 3 of 8 captures (A11-1041): other words came first, "Loading page" came 33 to
43 ms after them, and only the first was taken. A longer wait would not help: `act()` puts only the **first** utterance
of a step in the phrase log, to match guidepup. Later ones are in the step's record or in `late`, which the probe did
not read.

This adds an opt-in wait, `pressEnd: "signals"`, that reads every utterance of the press and ends on what the browser and
NVDA say. **Production is unchanged**: without the field the wait and the recorded values are as before. It is switched
only after the user has seen the trial's figures.

## How others know that speech has ended: with a set time

None of the three has an end-of-speech signal.

- **NVDA's system tests** (`nvaccess/nvda` `release-2026.3.2`, `4bdd1e4`,
  `tests/system/libraries/SystemTestSpy/speechSpyGlobalPlugin.py`): speech has finished when 1.0 s passed without any
  (`SPEECH_HAS_FINISHED_SECONDS`, line 57; `_hasSpeechFinished`, lines 262–273). They also wait for named words
  (`wait_for_specific_speech`, line 425), which we cannot do: we do not know the words.
- **W3C AT Driver** (`w3c/at-driver` `7092570`, `index.bs`, from line 1161): `interaction.capturedOutput` is sent when text
  goes to the synthesiser. There is no event for the end of speech.
- **ARIA-AT automation** (`w3c/aria-at-automation-harness` `cd9c1b2`): `_collectSpeech`
  (`src/runner/driver-test-runner.js`, lines 371–386) collects until a whole quiet window brings nothing new. The window
  after keys is 5,000 ms (`afterKeys`, `src/shared/times-option.js`, line 10).

## NVDA: which queues matter

Source: `release-2026.3.2` (`4bdd1e4`); the add-on: `a11ign/nvda-speech-stream` `22f71b4`,
`addon/globalPlugins/nvdaSpeechStream/__init__.py`.

- Each turn of the main loop (`source/core.py`, `CorePump.Notify`) takes the waiting Windows events first
  (`IAccessibleHandler.pumpAll`, line 1027), which queues NVDA events (`eventHandler.queueEvent`, line 48), then runs the
  event queue (`queueHandler.pumpAll`, line 1028; `flushQueue`, `source/queueHandler.py` line 61, runs what was in the
  queue when it began).
- **The marker exists already.** The add-on's `ping` is queued at the end of that event queue (`_queue_ping`, line 625;
  `_queue`, line 208) and answers `pong` when NVDA's main thread reaches it.
- **One marker is not enough.** A Windows event that is waiting when the marker is queued is taken in the same turn, and
  its NVDA event goes into the queue **behind** the `ping`. Its words come after the first `pong`. A second `ping`, sent
  after the first answer, is behind them.
- **No separate "speech pending" question is needed.** The add-on reports speech as NVDA queues it
  (`pre_speechQueued`), on the same main thread as the marker, so what work ahead of the marker says reaches the worker
  before that `pong`. Our NVDA does not read a page on its own after a load (`autoSayAllOnPageLoad = False`,
  `nvda/nvda.ini`), so speech is not a long read that the markers would sit behind.
- **A marker can overtake a late live region.** The text is made inside the browser's process
  (`nvdaHelper/remote/ia2LiveRegions.cpp`) and is queued only when that code calls NVDA (line 258,
  `nvdaControllerInternal_reportLiveRegion`; `source/NVDAHelper/__init__.py`, lines 287–320). "Loading page" is a UI
  Automation notification (`source/UIAHandler/__init__.py`, line 1063, queued at line 1149), which may wait first in
  NVDA's rate limiter on a thread of its own (`nvdaHelper/local/UIAEventLimiter/rateLimitedEventHandler.cpp`, from
  line 65). No marker can see either before it is queued. **So the browser's signal comes first, and the marker after.**

## The browser

Chromium holds accessibility events back before it sends them: up to 350 ms before the page has loaded and 150 ms after
(`chromium/chromium` `31a3955`, `third_party/blink/renderer/modules/accessibility/ax_object_cache_impl.cc`,
`GetDeferredEventsDelay`, lines 3748–3760). The page's quiet time must be longer than that.

## The rule (`src/end-of-speech.ts`)

1. **The browser is done.** `src/page-after-press.ts` starts watching over DevTools before the key. No navigation is under
   way, the document is `complete`, and for **500 ms** there was no navigation (begun, committed or same-document), no DOM
   change (a `MutationObserver`, put into a new document before it is built) and no `bufferChange` from the add-on. The
   last covers frames and shadow roots, which the observer does not see.
2. **NVDA is done.** A marker is sent and answered, then a second one.
3. **Both still hold.** If speech, a page change or a navigation came meanwhile, start again from 1.
4. **The guard:** 15 s after `act()` returns. It is recorded with the signal that was missing.

The quiet time is counted on the worker's clock, so a frozen page's held clock does not change it.

### What is recorded

- With the field on, `after` and `announced` are made from every utterance since the key: the step's `utterances`, and
  what is in `late` after it, apart from speech another key caused. The control's own words are still left out.
- **At the guard, or when the press itself times out, nothing is recorded as silence.** `routeChange.announced` is `null`
  with the reason in `error`, and `navigated` is left out. A form press adds no `formChanges` entry, and the sweep log says
  why; when no press was measured, `observed.formChanges` says it was not asked. It is still counted as a press: the page
  is loaded again after it, the fields are read again, and the capture still asks whether it left the site.
- In both modes each press that reached the end of its wait leaves a `pressWait` mark: `mode`, `endedBy` (`signals`,
  `guard` or `fixed`), `missing`, `browserAt` and `nvdaAt` (ms from the key to each signal), and `ms` (from the key to the
  end of the wait). It holds no page text. For guidepup, `ms` is counted from just before `act()`.

### Request fields, both refused without `screenReaderBackend: "own"`

- `pressEnd: "signals"` turns the wait on.
- `pressEndCheckMs` (0 to 5,000, for measuring only) goes on listening that long after the wait has ended, in either mode,
  and puts the number of utterances that came in the mark (`heardAfterEnd`). They never enter `announced`, and the time is
  not part of `ms`.

It covers `activateAndCaptureDelta`: the followed link, submits, task buttons and toggles. The other users of
`waitForAnnouncement` keep the fixed wait.

## guidepup cannot have the second signal

Nothing outside NVDA can see NVDA's queue, and guidepup has no add-on of ours. The browser's signal alone does not say
that NVDA has spoken. So the field is refused for guidepup: a capture marked `signals` saw both.

## Limits

- Words that a page sends from a timer more than 500 ms after its last change are missed.
- Requests are not watched: a button whose `fetch` takes longer than 500 ms and changes nothing meanwhile is recorded as
  silent. Waiting for the network to be idle would not end on a page that holds a stream or polls (A11-1046).
- A page that never stops changing (an animation that writes `style`, a ticking clock) always reaches the guard, so its
  press is recorded as not measured, and costs 15 s.
- A UI Automation notification or live region that the browser or NVDA's rate limiter holds longer than the quiet time and
  the two markers is not seen. The trial's `heardAfterEnd` is what would show it.

## Step 2: the trial

**Prediction** (not evidence). With the field, "Loading page" is caught in 8 of 8 on 18114, the silent page is silent in
8 of 8, the good page's live region is heard in 8 of 8, and no word comes after the wait. A silent press takes well under
today's 5 s; a press that navigates takes at least the load and 500 ms.

**Pages.** 18114 with A11-1041's capture body (held timers, `probeNavigation`); `filter-status-silent` bad (its button
must stay silent) and good (its live region must be heard), from lab's `src/training/case-matrix.mjs`, captured with
`probeForms`.

**Order.** Smoke the release on one box (A11-707). Eight free boxes from 6 to 16, never 2 to 5. On each box first 18114
with `pressEnd: "signals"`, then the two small pages with the field, then all three without it. All with our NVDA and
`pressEndCheckMs: 3000`.

**Pass.** With the field: 8 of 8 on 18114 and 8 of 8 silent, with no word after the wait ended. A guard hit is neither
caught nor silent, so it fails the line. If a capture misses, write which signal was wrong; do not run it again for a
better count.

### Figures

Not yet measured. Step 2 fills this in, and says what switching production would take. The user sees these first.

| | signals | today's wait |
|---|---|---|
| 18114: "Loading page" caught, of 8 | | |
| silent page: silent, of 8 | | |
| good page: live region heard, of 8 | | |
| words that came after the wait ended | | |
| ms for each press, median and range, by page | | |
| guard reached, and the missing signal | | |
