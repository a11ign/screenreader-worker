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
- The same key pressed again with nothing between is judged with the press before it, as one `type()` call is. The dialog
  probe presses Escape twice with about 50 ms between, so the second press had no time in which to see the page writing.
  Found on the boxes: `fj-20261229T183835Z-0f5e87`, 18164 pass 1, `dialogEscape.announced` "feeds the worl".
- The wait before `act()` ends when a round heard only live text.

guidepup's reading is not changed. Its walk now says that it failed.

## What the record says

Each walk's mark has `prevError` / `nextError` / `error` as `{ step, message }`. `observed.<channel>.failed` is the same
pair where an error of ours stopped a probe; a consumer reads that one. `activationBudget` counts in `skipped` and
`exhausted` only what the budget refused; fields never offered are `notReached`, with `notReachedWhy`. A `liveText` mark
(`changes`, `dropped`) shows that the page was talking.

## Limits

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

## Not yet shown

Everything here is shown with a real Chromium and a made-up NVDA, and from the records above. No box has run it.
