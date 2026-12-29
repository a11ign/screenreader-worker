# Late speech answers the key it follows (A11-1133)

Our reader logs one phrase per key, `""` for a silent one. It used to decide that when the step closed, and for an Enter
after `act()` it also dropped a first phrase later than 500 ms. A page that answered later was recorded as silent.

## The rule

Speech belongs to the last key until the reader's next key, unless something else explains it.

- NVDA 2026.3.2 cancels speech when a key is pressed (`inputCore.py:584-606`, the default `speechEffectWhenExecuted`,
  `:195`). Until then it speaks what the browser brings it. The next key's `gesture` in the add-on's stream is the
  boundary; the time the worker read an event does not count.
- A step that waited pings NVDA before it closes, so what was said before the `pong` is the step's own.
- A key with no answer keeps its `""` open (`own-nvda/late-answer.ts`). Later speech is judged by `answerOf`, with the
  key's kind and stretch, and the answer takes the entry's place. An entry with a phrase is never changed, and the log's
  length never changes. Speech another key caused, and the page's live text, are told apart as before (A11-1122).
- `firstSpeechMs` (500 ms) is how long a step is held. It no longer limits what counts.
- The press wait (`press-answer.ts`) also ends when an entry since the press gains words, and the route probe reads the
  answer once more before its Tab, which is the next key.
- Before `""` is recorded for a press, NVDA must answer a marker, its queue be empty and no buffer be loading. Otherwise
  the press is not measured, with the reason (A11-1105). The typed, arrow and dialog-Escape probes check the same, and
  record the probe as failed.
- Speech the worker asks for is no key's: a focus NVDA is asked to take again closes the open key. A reload the worker
  makes in the browser is not seen by the session, so what NVDA says of it can land in the last key's `""` in the log.
  No probe reads that entry after its own action.

guidepup listens 500 ms for a first phrase and drops what comes later, so on a page that answers after that (18111,
18155) our `announced` has words where guidepup's is `""`. Ours is what NVDA said.

## The cause on 18182

Job `fj-20261229T193906Z-1a76d4`, step 936: no utterance, `endedBy: "event"`, and the heading in `late` with
`ms: 262`. The only wait left was `untilFirstSpeech` (`session.ts:1047` at `102cb35`). When its timer passed, the step
closed as silent without asking NVDA for a marker, and the speech NVDA stamped at 262 ms was read after it. `client.ts`
allowed the same inside the worker: a timer that fired first returned `null` with lines unread in the socket.

Whether those 240 ms were lost in the worker's process or in the add-on's sender is not known: the record kept no time of
reading. It now does (`closedMs` on a step, `readMs` on a late utterance, `lateAnswer` where one was taken).

## What the kept captures lost

`node scripts/late-answers.ts` over the kept captures of A11-1050, A11-1116 and A11-1122: 870 captures by our NVDA,
570,128 steps, 4,993 activations. Keys logged `""` that NVDA answered before the next key:

| Key | no live text seen | live text not separable |
|---|---|---|
| NVDA+Space | 12 | 845 |
| Escape | 0 | 38 |
| Enter | 2 | 34 |
| Control+Home | 0 | 22 |
| NVDA+Control+Space | 0 | 7 |
| NVDA+Tab | 0 | 2 |
| Tab | 0 | 2 |

The two "no live text seen" Enters are steps 511 of 18100 and 936 of 18182. This is an upper count. A record holds no
page log, so speech that is live text only by its words is counted: captures from before the `liveText` mark, and pages
whose live regions changed, are "not separable" (18164's typed-out words are among the Enters). Before v68 a record also
kept what a script key's step heard from the browser under the step before. 12 of the Enters are 18111, whose
"Loading page" comes about 2.2 s after the key each time.

## Which recorded fields can change

For our NVDA only: an entry of the phrase log that was `""`, so `routeChange.announced` and `formChanges[].after` (or an
entry in `unmeasuredPresses`), `dialogEscape.announced`, typed and arrow-key feedback, and a walk's or the
read-through's phrase where NVDA spoke after the key's script. An entry with words stays. Protocol 68.
