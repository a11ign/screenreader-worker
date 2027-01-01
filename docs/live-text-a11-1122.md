# A page that never rests (A11-1122)

A live region that writes for ever (page 18164 types its text out letter by letter) broke both readers, and the record did
not say so. This is what caused it, what our reader does now, and what it still cannot do.

## The two causes

**Our reader took the page's speech for the key's answer.** `logged()` in `src/own-nvda/session.ts` took the first
utterance of a step. The typing probe presses NVDA+Tab to ask what has the focus: the page's text arrived 13 to 14 ms
after the key with `inScript: false`, NVDA's own answer 25 to 26 ms after it with `inScript: true`. The probe read the
page's text, found no edit field in it and did not type. 3 of 3 in `fj-20261229T091901Z-0c8ed5`.

**Both readers waited for a silence that never comes.** Our `act()` pressed Control until nothing was spoken: 18 rounds
and 8,233 ms for one press, past the worker's 5 s. guidepup 0.41.1's `#stopReading` (`lib/windows/NVDA/NVDAClient.js`,
line 244) does the same before each captured key, with no limit, and the worker gives a key 6 s. NVDA speaks each change
of a live region (`nvdaHelper/remote/ia2LiveRegions.cpp`, `winEventProcHook`, NVDA 2026.3.2).

The record hid it: a walk's error was dropped from its mark, and fields a failed walk never reached were counted as
skipped by the budget, so the capture read as "no control changed" and "nothing typed".

## The rule, in our reader

A key's answer is the speech that belongs to that key, and no key waits for the page to be silent
(`src/page-speech.ts`). No wait is longer and no page is named.

- A key NVDA answers in its own script takes that script's speech.
- Speech the script made, or that a focus event caused, is never live text.
- A script key and a Tab are never answered by a live region: speech caused by one, or equal to a text in the page's
  live-text log, is passed over.
- Enter, Space, NVDA+F7, Escape, typed characters and plain keys in focus mode can be answered by a live region. Live
  text is taken from them only when its region changed at least twice after the last such call had ended and before this
  one's first key. Where the page cannot be asked, nothing is taken from them.
- An Escape pressed again with nothing between is judged with the press before it, as one `type()` call is. The dialog
  probe presses Escape twice with about 50 ms between, so the second press had no time in which to see the page writing.
  Found on the boxes: `fj-20261229T183835Z-0f5e87`, 18164 pass 1, `dialogEscape.announced` "feeds the worl".
- The wait before `act()` ends when a round heard only live text.

guidepup's reading is not changed. Its walk now says that it failed.

## What the record says

Each walk's mark has `prevError` / `nextError` / `error` as `{ step, message }`. `observed.<channel>.failed` is the same
pair where an error of ours stopped a probe; a consumer reads that one. `activationBudget` counts in `skipped` and
`exhausted` only what the budget refused; fields never offered are `notReached`, with `notReachedWhy`. A `liveText` mark
(`changes`, `dropped`) shows that the page was talking.

A press walk can also end early with no error: `focusModeStuck`, `browseModeNotEstablished`, `placeLost` or `silent`. Where
a field was then never offered, or the field sweep was itself cut short, `observed` says `failed` too (A11-1219), with the
walk's direction and the stop. The clock (`deadline`) stays `activationBudget`'s. A field is matched by its words, as
`notReached` counts it, so one that NVDA words differently on the second walk counts as never offered.

## Still seen with guidepup, on 0.39.12

Five guidepup captures of 18164, from A11-1132's records:

| Capture | Walk back ended | Controls operated | What the record said |
|---|---|---|---|
| `fj-20261230T052458Z-05fd95` pass 1 | `error`, "press timed out after 6000ms" | 0 of 12 | `observed.stateChanges.failed`; `notReached: 12` |
| `fj-20261229T235435Z-1f82a9` pass 2 | `focusModeStuck`, `prevStopPhrase: "i"` | 0; 11 of 12 not reached | only `activationBudget`'s `notReached: 11`; no `observed.stateChanges` |
| the other three | `exhausted` | 7 changes each | nothing to say |

The second row is what the rule above for a stop with no error changes.

## Limits

- guidepup's press walk can still stop on a page that never rests. It now says so; it does not get further.
- A region that pauses between two keys, or whose element is replaced at each change, is not seen as changing by itself.
  The same holds for keys sent closer together than two of its changes. The phrase is then what it was before.
- On a page that never rests, a status message in the same region that does answer the key cannot be told apart, and is
  taken away. The same holds for one whose words no region was seen to hold: any busy region then counts.
- Before the first key that can change the page, what a region wrote as the page loaded counts as writing by itself.
- A press on such a page can end on the region's event before the control answers. Its phrase is then empty.
- `pressEnd: "signals"` still ends at its guard on such a page, and says `unmeasured`.
- The log now keeps the changed element's own text, for both readers. Where `aria-live` wraps a page's whole content, a
  sweep step that spoke several phrases can lose one that equals such an element's text.
- guidepup's captures of a talking page can still hold page text as an element, or lose typed characters. Neither is an
  error of a walk, so neither says `failed`.
- A walk whose keys failed and that still went where it was sent is not marked `failed`: only its mark carries the error.

## `routeChange.announced` on 18164

In the three captures of `fj-20261229T091901Z-0c8ed5` it was "Loading page" twice and empty once. It is not the page's
text. In the second capture NVDA said "link" (a focus event) 1 ms before "Loading page"; a press logs its first phrase,
and "link" is then removed as the control's own state. This rule does not change that, so three captures of this channel
can still differ.

## The proof on the boxes, 2026-12-29

Worker 0.39.6 and add-on build 52333225670 on a11y-worker-11, 14 and 16, three captures a page, not frozen, with the
request of `fj-20261229T132119Z-0d25f6` and only the reader changed. The generated page is `endless.html`, served from
the agents host. Smoke first: `fj-20261229T182110Z-3a6528` (18100, 18114, the generated page), gate report
`CORRECTNESS: ok` against `fj-20261229T165532Z-355f17`. 72 minutes of box time.

| Page | Our reader, `fj-20261229T183835Z-0f5e87` | guidepup, `fj-20261229T183839Z-354450` |
|---|---|---|
| 18164 | 3 done: typed, 7 controls operated, no `failed` | 3 done: typed, 7 controls operated, no `failed` |
| generated | 3 done: typed, 4 controls operated, the three equal | 3 done: typed, 4 controls operated, no `failed` |
| 18527 | 2 done, 1 `page-never-answered`; one of the 2 lost its key probes to a renderer crash | 3 done; 2 lost probes to a renderer crash |
| 18663 | 3 done, `typed: false` in all: there is no edit field to reach | 3 done, the same |

None of guidepup's captures failed a walk, so none says `failed` and there is no failed channel to make a unit from. The
tests of `walk-errors.test.ts` and of the comparison carry that line.

Where our reader's three captures of a page differ:

- **18164, Escape: our rule was wrong, and is changed here.** Pass 1 recorded `dialogEscape.announced` "feeds the worl",
  the others "". The second of the probe's two Escapes had no time before it in which to see the page writing (the rule
  above). The change ran on the boxes afterwards (below).
- **18164, route change (the page's own content).** Pass 3 recorded `routeChange.announced` and `formChanges[0].after`
  as "Research saves lives. Research feeds the world. Research helps animals. …", the others "Loading page". The Enter
  replaced the document, so there was no log left to ask and nothing is taken away.
- **18164, read-through.** Passes 2 and 3 have one line "blank" between the carousel's story link and its "Previous
  slide" button; pass 1 has none. It stands in the page's rotating slideshow; not traced further.
- **18663:** only `baselineWaitedMs`, a time.
- **18527:** only the probes that did not run. The renderer crashes, which is the page's and not ours.

No capture had a `liveText` mark on 18164: the route probe's link replaces the document, and the mark was read after
it. It is now read before the press as well.

## The proof of the second-Escape fix, 2026-12-29

Worker 0.39.11 and add-on build 52333225670 on a11y-worker-14, 15 and 16, our reader only, three
captures a page, the same request. Smoke first on a11y-worker-14: `fj-20261229T201017Z-05adfb` (18100, 18114, the
generated page), gate report `CORRECTNESS: ok` against `fj-20261229T182110Z-3a6528`. Then
`fj-20261229T202824Z-1da2f4`: 6 of 6 done, self-agreement 100% (183 of 183 units). The boxes are back on the manifest,
read back, with the add-on off. Box time for both proofs: 115 of 120 minutes.

| Page | In all three captures |
|---|---|
| 18164 | typed "1 2 3 4 5 6", 7 controls operated, no `failed`, `dialogEscape.announced` "", a `liveText` mark (57 changes) |
| generated | typed "1 2 3 4 5 6", 4 controls operated, no `failed`, equal but for times |

Where the three captures of 18164 differ (the page's own content), pass 3 against passes 1 and 2:

- `routeChange.announced` and `formChanges[0].after`: "helps", the others "Loading page" (and `baselineWaitedMs` 309
  against 300). The page types "Research helps animals" and the like, and the link replaces the document.
- Read-through: one line "blank" between "link, VR helps firefighters train to work – and communicate – in hazardous
  situations" and "Slide Controls, navigation landmark, button, Previous slide", in the rotating slideshow.

**What the boxes do not show.** On 0.39.6 one of three captures had the page's text at Escape, so three empty ones can
also happen by chance. The fix is held by the tests in `src/own-nvda/session.test.ts`.

Which release each page was read on, with both readers unless said:

| Page | Release | Jobs |
|---|---|---|
| 18164 | 0.39.6; 0.39.11 (our reader) | `fj-20261229T183835Z-0f5e87`, `fj-20261229T183839Z-354450`; `fj-20261229T202824Z-1da2f4` |
| generated | 0.39.6; 0.39.11 (our reader) | the same three |
| 18527 | 0.39.6 only | `fj-20261229T183835Z-0f5e87`, `fj-20261229T183839Z-354450` |
| 18663 | 0.39.6 only | the same two |

18527 and 18663 were not read again on 0.39.11, which changes only the second Escape on a page that never rests. A11-1132
reads all development pages with both readers on a release that holds it.
