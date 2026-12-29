# Our reader's waits, and what ends each (A11-1116)

The rule: a wait of `src/own-nvda/` ends on something NVDA or the browser says, and a time limit only ends a wait that
failed. Where nothing can say that an answer is not coming, the time stays, and this list says why. NVDA references are to
2026.3.2, and the add-on's to `nvda-speech-stream` `addon/globalPlugins/nvdaSpeechStream/`.

## The mode question

`settledMode` waited its whole `modeDocumentMs`, 5000 ms, wherever NVDA had no mode and none was coming: after a probe
left the keyboard in the browser's tab bar, that was 5.0 s of the restore's 7.2 s
([the trace](focus-left-in-frame-a11-1112.md)). Where NVDA has no mode and no loading buffer, it now asks the add-on's
`focus` question:

| NVDA's answer | Page expected | What happens |
|---|---|---|
| an object outside any document | no | `null` at once |
| an object outside any document | yes | a buffer or a new `gainFocus` is waited for |
| an object in a document | either | its `gainFocus`, then `settled` and a `ping`: a mode, a loading buffer to wait for, or `null` at once |
| no object | either | a buffer or a new `gainFocus` is waited for |

"Page expected" is what the caller knows: the page holds the keyboard, or was just brought to the front. So the restore
after a probe now reaches the page before it asks, for both readers.

The signals:

- **Where the focus is now.** The add-on asks Windows (`objectWithFocus()`), queues a `gainFocus` for what it gets, and
  sends `focusRetaken` with the object's role and whether it is in a document. A `ping` sent then is behind that
  `gainFocus`, so the question's own event is not taken for news.
- **NVDA has taken the focus.** `api.setFocusObject` calls `treeInterceptorHandler.update` before `gainFocus` runs.
- **The buffer report is current.** The add-on reports a changed buffer from the check that sends `settled`, not from the
  `pong` (`IdleTracker._confirm`), so `settled` is waited for before "no buffer" is believed.
- **`BUSY`.** `chromium.py` can give a busy document no buffer, so it is waited for.

Reaching the limit is an error that says why, with a role and no page text. The callers record it: `askFailures` in the
`<label>BrowseRestored` mark, `reason` in `readMode`, and the `why` of a refresh key not pressed. It is not a fault: NVDA
still answers.

## Every other wait

### Replaced

| Wait | Before | Now ends on |
|---|---|---|
| `modeDocumentMs`, 5000 | the whole time where there was no document | the signals above; the time is the limit |
| `refocusMs`, 5000 | the whole time for a focus in the page with no mode | the queued `gainFocus`, `settled` and a `ping`. Outside the page, or `BUSY`, a mode, within the limit as before |
| `cancelMs`, 1000 (removed) | the whole time when speech was already cancelled | a `ping` after `scriptDone`. `inputCore.executeGesture` cancels speech before the key's script, so a `cancel` that is coming is ahead of the `pong`; `pingMs` is the limit |

### Already ending on a signal, the time being the limit

`gestureMs`, `scriptMs`, `pingMs` (a fault when reached), `pageMs`, `loadingAfterKeyMs`, `routeCeilingMs`,
`stopReadingMs` (recorded as `gaveUp`), `PAGE_ANSWER_MS` in `readLiveText` (the page's answer), and in `lifecycle.ts` the
start, quit and kill limits and `HELLO_ATTEMPT_MS`.

### Kept as a time

| Wait | Its signal | Why the time stays |
|---|---|---|
| `escapeMs`, 400 | `gainFocus` and `settled` end it early | a page may answer an Escape from a timer of its own (the latest seen came after 328 ms, A11-973). Neither NVDA nor the browser can say that a page will not move the focus, and a still page is no sign: the timer can run with no change before it |
| `tabMs`, `activationMs`, `fieldMs` | the step's browser event and `settled` | a silent step has no event at all |
| `firstSpeechMs`, 500 | the first utterance | NVDA has spoken 366 ms after a key whose event and empty queue had come |
| `cancelSettleMs`, 250 | none | it listens for speech that a later browser event brings |
| `modeQuietMs`, `modeSettleMs` | none | an empty queue does not rule out a late event (348 ms seen) |
| `bufferQuietMs`, `bufferCeilingMs` | none | a page's next update cannot be foretold; the numbers were measured (A11-969) |
| `routeCompleteMs`, 1000 | `documentLoadComplete` | a page may never complete its load |
| `RETRY_MS`, `REFUSED_RETRY_MS` | the port answering, or the process ending | a port that does not listen yet cannot call: these are the pace of asking |
| `SILENT_AFTER_MS` (`client.ts`) | the heartbeat | silence is what is measured |
| `stepPauseMs` | none | the request asks for it |

The waits the session makes for [`page-caught-up.ts`](page-caught-up-a11-1091.md) (A11-1091) and `focus-place.ts`
(A11-1124) belong to those modules.

## The boxes

**Before**, jobs `fj-20261229T171811Z-086cb7` and `fj-20261229T171819Z-2ea49c`, `a11y-worker-11`:
`@a11ign/screenreader-worker` 0.39.5 (worker code `343b57037dcd232b`), our add-on of `nvda-speech-stream` run 52333225670,
our reader, `ownFocusPlace: "off"`. Six pages, one capture each in each job: `tab-bar.html` and `frame.html`
(`src/fixtures/focus-left-in-frame/`), 18182, 18100, 18110 and 18142. All 12 captures succeeded. The records are on the
agents host, `~/.local/share/a11ign/fleet-records/a11-1116/`. The box was put back on the manifest and read back.

The restores that brought the page to the front, each with two asks:

| Page and mark | First job | Second job |
|---|---|---|
| `tab-bar.html`, `focusContextBrowseRestored` | 7,140 ms | 7,222 ms |
| `frame.html`, `focusContextBrowseRestored` | 7,328 ms | 7,301 ms |
| `frame.html`, `focusRevealBrowseRestored` | 7,353 ms | 7,296 ms |

| Page, whole capture | First job | Second job |
|---|---|---|
| `tab-bar.html` | 73.2 s | 71.6 s |
| `frame.html` | 92.3 s | 90.2 s |
| 18182 | 235.9 s | 244.8 s |
| 18100 | 155.0 s | 150.9 s |
| 18110 | 163.5 s | 165.5 s |
| 18142 | 157.0 s | 158.4 s |

An earlier job, `fj-20261229T171145Z-2b3a73`, is not used: `?r=1` on the development pages' addresses answered 404.

**After**, jobs `fj-20261229T193857Z-1f8a19` (first below) and `fj-20261229T193906Z-1a76d4`, the same box, request body and
pages: `@a11ign/screenreader-worker` 0.39.9 (worker code `d6da3d942b39cdef`), the same add-on run 52333225670, put on
again and read back. All 12 captures succeeded. 0.39.9 also holds what merged after 0.39.5 besides this change: #277
(A11-1124), #278 (A11-1126) and #281 (A11-1105). The box was put back on the manifest and read back.

### The seconds

| Page and restore mark | Before | After |
|---|---|---|
| `tab-bar.html`, `focusContext` | 7,140 and 7,222 ms | 1,957 and 1,936 ms |
| `frame.html`, `focusContext` | 7,328 and 7,301 ms | 2,331 and 2,540 ms |
| `frame.html`, `focusReveal` | 7,353 and 7,296 ms | 1,745 and 1,765 ms |
| `frame.html`, `dialogEscape` | 3,103 and 3,098 ms | 1,702 and 1,690 ms |
| 18182, `dialogEscape` | 3,060 and 7,201 ms | 1,625 and 1,676 ms |
| 18182, `typing` | 3,757 and 4,264 ms | 1,854 and 1,706 ms |

The marks listed with two `asks` before have one after, except the `typing` restores of `frame.html`, 18110 and 18142,
which still ask twice and take about what they took (18142's second after capture: 4,341 ms, against 3,832 and
3,871 before). On `tab-bar.html` the gap between the key before the `focusContext` restore
(`nvda+t`) and its first key (`escape`) went from 6,552 and 6,810 ms to 1,212 and 971 ms. No capture reached
`modeDocumentMs`: no `askFailures`, and no `reason` in `readMode`.

| Page, whole capture | Before | After |
|---|---|---|
| `tab-bar.html` | 73.2 and 71.6 s | 66.7 and 68.0 s |
| `frame.html` | 92.3 and 90.2 s | 82.0 and 81.3 s |
| 18182 | 235.9 and 244.8 s | 234.1 and 237.4 s |
| 18100 | 155.0 and 150.9 s | 160.0 and 151.7 s |
| 18110 | 163.5 and 165.5 s | 164.5 and 164.2 s |
| 18142 | 157.0 and 158.4 s | 157.5 and 157.8 s |

18100's first after capture is 5.0 s over its slower before capture: that is the route probe waiting for an announcement
that was not logged (below).

### The units

Compared: the transcript, `structure` and `interaction`, times left out. `a11ign-gate-report` of each after job against a
before job ends `CORRECTNESS: ok`.

On `tab-bar.html`, `frame.html`, 18110 and 18142 all four captures are the same. On 18182 and 18100 each after capture but
the ones below is the same as a before capture:

| Page and unit | What differs | Traced to |
|---|---|---|
| 18182 `dialogEscape` | the document's name with or without its frame's address | it also differs between the two before captures |
| 18100 `formChanges`, `routeChange`, first after capture | the link's answer is empty, not "Loading page" | NVDA said it 531 ms after the Enter, past the 500 ms in which `act()` counts speech (`firstSpeechMs`, A11-1012). The page was slow that once: its `gainFocus` came at 568 ms, against 369 to 392 ms on this page's other three captures |
| 18182 `formChanges`, `routeChange`, second after capture | the same, for the heading the link leads to | NVDA said it 262 ms after the Enter, inside the window, and the record has it as late: the step had closed. **Why is not established** |

So 2 of the 34 activations of the after captures were logged silent, and 0 of the 34 before. Each is in one of its page's
two captures only. This change does not alter the path of either: before both Enters, Control's `cancel` arrived, so no
`ping` stood in for it, and no mode is asked inside the step. 18100's restores took the same time on both sides, so no
time was taken out of that capture before the link. 18182's restores did get shorter, earlier in the capture.
