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

## The proof on a box, 2026-12-29

`a11y-worker-11`, `@a11ign/screenreader-worker` 0.39.12 (worker code `3cc7b290720478ee`, capture protocol 68), our add-on
of `nvda-speech-stream` run 52333225670, our reader, the request body of A11-1116 (`ownFocusPlace: "off"`, not frozen).
Three one-pass jobs of 18100 and 18182: `fj-20261229T222111Z-10b5aa`, `fj-20261229T222119Z-17d1ac`,
`fj-20261229T222132Z-1ce03f`. The records are on the agents host, `~/.local/share/a11ign/fleet-records/a11-1133/`.

- All six captures succeeded. `scripts/late-answers.ts` over them: nothing is logged `""`
  that NVDA answered.
- Both links have their words in `announced` in all three: 18100 "Loading page", 18182 "heading, level 1, Measuring
  America's People and Economy". No press is unmeasured.
- One capture of the six holds a `lateAnswer`: 18182 in the second job, step 800, NVDA+Space, "data dot census dot gov
  Search, frame" at 266 ms. The step had closed at 96 ms, so that entry would have been `""` before.
- The six do not show the rule on the two links: their Enter's answers came inside the step (254 to 347 ms), as most did
  before. The replayed records of 18100 and 18182 in `late-answer.test.ts` show that.

| Page, whole capture | 0.39.5 | 0.39.9 | 0.39.12 |
|---|---|---|---|
| 18100 | 155.0 and 150.9 s | 160.0 and 151.7 s | 157.1, 151.7 and 151.0 s |
| 18182 | 235.9 and 244.8 s | 234.1 and 237.4 s | 235.3, 234.0 and 232.5 s |

No capture is over its page's slower capture on 0.39.9, the last release timed on this box before this change. 0.39.12
also holds what else merged after 0.39.9.

**The one-box smoke** (A11-707), after the six, frozen, 18100 and 18114: `fj-20261229T222145Z-19d06c`, both done, no
`reportFocus timed out`, no `NVDA read ""`, `a11ign-gate-report` against `fj-20261229T182110Z-3a6528`: `CORRECTNESS: ok`.

**Box time: 41 minutes**, from the deploy (22:15:36 UTC) to the box read back on the manifest (22:56:37), with the add-on
off. The limit was 40. The smoke ran last and could not be stopped once its second capture was on the box, and the first
put-back command refused because the control plane had moved to a newer commit of `control`. The drift record was re-taken
at 22:56:46.
