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

It is pressed until `browseMode.wav` is heard: at most three times, and not after two silent presses in a row. One sound
is waited for 3 s.

| `reason` in `<label>BrowseRestored` and in the message | Meaning |
|---|---|
| `focus-mode` | the last ask heard `focusMode.wav` and no `browseMode.wav`, or it came after the answer |
| `no-buffer` | two silent presses, and NVDA still says the window's title |
| `not-asked` | the key could not be sent; an earlier guidepup action still held the queue |
| `answer-outdated` | NVDA answered browse mode, then a frame or a field took the focus and no ask was left |

Two silent presses with no title stay `screen-reader-mute`. The mark's `asked` holds, for each ask, the presses, what each
was answered with and after how long (`null`: the 3 s passed), and whether the page's `focusEvents` count moved.

## A known effect on the page

A press into focus mode by hand runs NVDA's `_focusLastFocusableObject` (`browseMode.py`,
`_set_disableAutoPassThrough`), which focuses the control under NVDA's cursor if it does not have the focus. An ask that
starts in browse mode makes that press. No key reaches the page, but a focus event can: the page can scroll or act on it.
The check after the anchor takes out a field focused this way, not a link or a button. The mark's `focusMoved` says
whether the page saw a focus event during an ask.

The keys after the question (the anchor, and the NVDA+F5 of a reused window) still wait for NVDA's silence, as before.
Whether they end on a page that keeps talking is for the boxes to show.

## Not yet seen on a box

No NVDA ran this change. That the sounds arrive, and the proof on 18164, 18182, `frame.html`, `tab-bar.html` and the still
pages, are step 2.
