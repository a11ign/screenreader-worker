# guidepup's NVDA is asked for its mode with NVDA+Space, and answers with its sound (A11-1117)

NVDA sources are release 2026.3.2; guidepup is 0.41.1.

## Why 18164 failed

The page was not loaded again. All three asks of the old question (NVDA+F5, listening for "Refreshed") timed out.

- On 0.38.3 both captures of 18164 fail `browse-mode-not-proven` with `asks: 3`, `mode: null`, an empty `wayBack` and
  14038 and 14031 ms (`fj-20261229T072219Z-2f825b`, `a11y-worker-11` and `-12`, mark `dialogEscapeBrowseRestored`).
  Neither has a `browseRefreshAsk` mark, which a press that returned and replaced the document writes.
- 14 s is one press of 6 s and two log reads of 4 s. That reading is from the code: the first press runs into
  `NAV_TIMEOUT_MS` and stays in guidepup's queue, and `spokenPhraseLog` waits for the queue.
- The press does not end because the page types into a live region that NVDA keeps reading (`announced` in the
  `dialogEscape` mark), and before a captured key guidepup's `#stopReading` repeats Control until it hears silence.
- Our own reader found browse mode after the same probe on this page (the plan's reading of
  `fj-20261228T094918Z-2fde71`, `-174003Z-16ab29` and `-222907Z-39ed05`).

So the question must not be a key the browser can take, and must not wait for silence.

## The question

- NVDA+Space is a global command (`globalCommands.py`, `script_toggleVirtualBufferPassThrough`), so NVDA takes it in
  every state and the browser never does. With no buffer it makes one where it can.
- NVDA answers with `browseMode.wav` or `focusMode.wav` (`browseMode.py`, `reportPassThrough`;
  `passThroughAudioIndication` is on by default). It says nothing when the new mode is the one it reported last.
- Its Remote session sends every sound as a `wave` message (`_remoteClient/session.py`). `src/mode-sound.ts` listens for
  them on the socket guidepup reads. No NVDA setting changes, so no transcript and no settings digest does.
- The key is sent with `{ capture: false }`: no Control, no wait for silence, no wait for speech.

## NVDA is not pressed when it has said browse mode

The ticket's Decision of 2026-12-29, after the boxes showed the focus sync change a unit (below). The last mode sound of an
NVDA is the mode it last reported, and `reportPassThrough.last` starts as browse mode. A press moves the focus only on the
way into focus mode (`_set_disableAutoPassThrough`), so:

| What is known | What is done |
|---|---|
| the last mode sound was browse mode, or there is none since this NVDA started and its connection has carried speech | nothing is pressed. `provenBy: "lastModeSound"`, and the ask's `lastModeSound.ageMs` (`null`: no sound since the start) |
| the last mode sound was focus mode | NVDA+Space, until the browse sound |
| neither: the connection was lost, or is a later one that has played no sound | NVDA+Space, and the ask is marked `modeUntold`: it can move the focus |

A new document does not reset what NVDA reported last, so a focus sound can be out of date. The press then starts from
browse mode: it says nothing, and the next one sounds.

The queue is waited for before the mode is read too, since a key still queued would change it.

An ask that presses nothing does not learn that NVDA has no buffer (`no-buffer`) or says nothing (`screen-reader-mute`),
and it makes no buffer where a press would have. So a missing NVDA buffer is not noticed at that step: the reading after
the anchor is of the page's focus, not of NVDA. The ticket's Decisions accept this (2026-12-29, the correction): a capture
waits for a ready buffer at its start (`bufferQuiet`), no restore of the box run lacked one, and the restore still proves
that the page holds the keyboard and no frame does. It stops being acceptable if a box shows a reading after a restore that
is empty where 0.38.3 or our own reader read words.

Before each press, an earlier guidepup action that has not ended is waited for, for as long as a key is given
(`NAV_TIMEOUT_MS`): its own promise is the signal. A key sent behind it would go out whenever it ends.

A press is repeated until `browseMode.wav` is heard: at most three times, and not after two silent presses in a row. One sound
is waited for 3 s.

| `reason` in `<label>BrowseRestored` and in the message | Meaning |
|---|---|
| `focus-mode` | the last ask heard `focusMode.wav` and no `browseMode.wav`, or it came after the answer |
| `no-buffer` | two silent presses, and NVDA still says the window's title |
| `not-asked` | the key could not be sent. The message and the mark (`heldBy`) name the guidepup action that still held the queue. NVDA was asked nothing |
| `answer-outdated` | NVDA answered browse mode, then a frame or a field took the focus and no ask was left |

Two silent presses with no title stay `screen-reader-mute`. The mark's `asked` holds, for each ask, the presses, what each
was answered with and after how long (`null`: the 3 s passed), and whether the page's `focusEvents` count (`focusMoved`)
or its window's scroll position (`scrolled`) moved.

## A known effect on the page

A press into focus mode by hand runs NVDA's `_focusLastFocusableObject` (`browseMode.py`,
`_set_disableAutoPassThrough`), which focuses the control under NVDA's cursor if it does not have the focus. An ask that
starts in browse mode makes that press. No key reaches the page, but a focus event can: the page can scroll or act on it.
The check after the anchor takes out a field focused this way, not a link or a button. It is accepted by the ticket's
Decisions (2026-12-29): the probe's record is complete before the question, and the anchor to the top follows it.
`scrolled` reads the window only, not a scrolling box inside the page.

The keys after the question (the anchor, and the NVDA+F5 of a reused window) still wait for NVDA's silence, as before.
Whether they end on a page that keeps talking is for the boxes to show.

## On the boxes (2026-12-29, worker 0.39.1)

Worker code `47baca78801050be`, NVDA 2026.3.2, `a11y-worker-11`, `-14` and `-16`. Jobs `fj-20261229T090153Z-295611`,
`-091025Z-26fe7a`, `-091856Z-1c28f1`, `-091901Z-0c8ed5` (ours), `-091920Z-1d5e0c`, `-091932Z-2bcca1` (ours).
Three captures a reader of 18164, 18182, `frame.html`, `tab-bar.html`, 18100, 18101, 18110 and a page whose live region
changes every 700 ms. All 48 ended. None of their 192 restore marks has a `reason`, no NVDA+F5 was pressed and nothing
was `not-asked`.

The "before" side is 0.38.3: A11-1050's jobs `fj-20261229T072219Z-2f825b`, `-074121Z-0f93c1` (guidepup), `-072224Z-2caf7c`
and `-072236Z-3b7a61` (ours), and for `tab-bar.html`, the live page, 18100, 18110 and 18182 also
`-103335Z-0731af`, `-103339Z-3de9d6`, `-103352Z-2dc2f7`, `-103504Z-2d6401`, `-103519Z-127ceb`, `-103531Z-250c50`.

- **The live page could fail.** On 0.38.3 guidepup lost it three times of three ("NVDA said nothing when asked for the
  title after the dialogEscape restore"). On 0.39.1 all three ended proven.
- **Still pages (18100, 18101, 18110):** every transcript, structure list and interaction field of 0.39.1 is among
  0.38.3's, wait times left out. `a11ign-gate-report` against 0.38.3: `CORRECTNESS: ok`, 18 captures a side.

| guidepup, median of three captures | 0.38.3 restore | 0.39.1 restore | 0.38.3 capture | 0.39.1 capture |
|---|---|---|---|---|
| 18100 | 5.1 s | 3.9 s | 311 s | 313 s |
| 18101 | 4.9 s | 3.9 s | 343 s | 340 s |
| 18110 | 8.4 s | 6.7 s | 329 s | 326 s |

The restore figure is the median of the restores' `ms`.

- **18182** names its frame's document with its address in every 0.39.1 capture. 0.38.3 did so in two of its six, so
  that is the page's own.
- **18164** ends in all six captures. 0.38.3 has no guidepup capture of it to compare with. Against our reader on 0.38.3 it
  has as many transcript lines (101), focus stops (71) and links (70).

### The focus sync changes a unit

`focusMoved` was true at an ask on 18100, 18110, 18164, `tab-bar.html` and the live page, and `scrolled` never was.

- On 18164 it was true at two asks (the dialog restore's, and the second after typing), `scrolled` false. The typing
  probe after the first still started in the Search field and typed, as our reader did on 0.38.3.
- On 18100 and 18110 the units are those of 0.38.3.
- **On `tab-bar.html` a unit differs.** After the dialog restore the typing probe finds the keyboard on "Show a map,
  button" in all three captures. On 0.38.3 it was on the document in all three (`typedFeedback.focusBefore`). The page has
  no edit field, so NVDA's cursor stayed, and the sync focused the button under it.

The ticket's Decisions say that the question is then changed, not the page excepted: see the section on not pressing
above, proven on the boxes below.

## On the boxes, not pressing in browse mode (2026-12-29, worker 0.39.2)

Worker code `464e38088c703c08`, NVDA 2026.3.2, guidepup.

**Smoke, one box** (A11-707): frozen 18100 and 18114 on `a11y-worker-14`, `fj-20261229T123538Z-36d9cf`. Both done, and
`a11ign-gate-report` against `fj-20261224T112912Z-1ac520` ends `CORRECTNESS: ok` with `withStructure 2`.

**Proof** (the ticket's Decision): two captures each of `tab-bar.html`, `live-region.html`, 18164, 18182, 18100 and
18110 on `a11y-worker-11`, `-14` and `-16`, `fj-20261229T125508Z-0b22ba`. All 12 done.

- Its 30 restores hold 36 asks: 24 pressed nothing, 12 pressed once, each after a focus sound, and heard `browseMode.wav`.
  No ask pressed in browse mode and none was `modeUntold`.
- No restore has a `reason`, and `focusMoved` and `scrolled` are false at every ask.
- **`tab-bar.html`:** the typing probe starts on the document, as on 0.38.3.
- **Units:** every transcript, structure list and interaction field of 18100, 18110, 18182 and `tab-bar.html` is among
  0.38.3's from guidepup (wait times left out). 0.38.3 has no guidepup capture of 18164 or the live page.

| guidepup, median | 0.38.3 restore | 0.39.2 restore | 0.38.3 capture | 0.39.2 capture |
|---|---|---|---|---|
| 18100 | 5.1 s | 3.5 s | 311 s | 309 s |
| 18110 | 8.4 s | 6.1 s | 330 s | 326 s |
| 18182 | 5.6 s | 3.1 s | 470 s | 468 s |
| `tab-bar.html` | 5.8 s | 4.2 s | 149 s | 147 s |

0.38.3 has six captures of each page but three of `tab-bar.html`, 0.39.2 two.

### 18164: the press walk ended on an error twice in eight

**This is not a failure of the proof.** The Decision passes it on four conditions: no ask presses in browse mode, every
restore is proven, `focusMoved` is false throughout, and the units equal 0.38.3's where 0.38.3 could read the page.
"Stop at the first failure" is about those. The capture with the error meets the first three, and the fourth does not
apply to 18164: guidepup on 0.38.3 could not read it (`browse-mode-not-proven`, both captures of
`fj-20261229T072219Z-2f825b`). The error was found after all 12 proof captures had ended. The six below are not part of
the proof: they were taken to see how often the error comes.

Six more captures of 18164 (`fj-20261229T132119Z-0d25f6`, `-132125Z-028bf9`) make eight on 0.39.2. All end, and every
restore is proven. In two (`0b22ba` on `a11y-worker-16`, `0d25f6` on `a11y-worker-11`) the press walk's walk back ended
`error` (`pressWalk` mark), after 3 trips with no field and after 5 with two. Neither has any `stateChanges`; in the first,
`activationBudget` counts all 12 fields as skipped.

- The walk follows a new load of the page (`pressStartReload`), not a restore, and no mode question is asked between them.
  The route probe read the page's heading after it in both, so NVDA had a buffer.
- The three guidepup captures of 18164 on 0.39.1 had no such error. Eight and three captures of a page that keeps talking
  cannot say whether the rate differs. The cause was traced afterwards: guidepup's wait for a quiet page ran out
  ([A11-1122](live-text-a11-1122.md#the-two-causes)).

The eight also differ among themselves in what the live region cuts into: two lost characters of the typing echo, and in
one of the proof's two, a transcript line is cut short.
