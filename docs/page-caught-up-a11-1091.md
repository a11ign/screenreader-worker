# A key of our reader waits until the page has caught up (A11-1091)

The rule, and the NVDA 2026.3.2 and Chromium sources it rests on, are stated at the head of
[`src/page-caught-up.ts`](../src/page-caught-up.ts). The page is watched by [`src/page-changes.ts`](../src/page-changes.ts),
and NVDA says where its next key reads through the add-on's `near` (`a11ign/nvda-speech-stream`, `docs/protocol.md`).

## What the pages do, seen before the rule was wired in

Plain headless Chromium at 1920x960 on the served development pages, no screen reader (2026-12-28). Not a speech claim.

| Page | Seen |
|---|---|
| 18141 (`/savings`) | The "FSCS Protected logo" images are not in the document before the section is scrolled to. After the scroll the watch reports a change there at once, and the third logo is 367 px wide. So the logo is put in by a script on scroll, as A11-1091 had inferred |
| 18133 | Read, scrolled to the end and reloaded: the focused link is at the top when `load` fires, and 24 ms later the old scroll position is restored (2278 px), which leaves the link at -2267 px, off screen. Nothing moves it back |
| 18182 | The same: the scroll position is restored just before `load` (5133 px), with the focused frame at -4769 px |

So on 18133 and 18182 the rule waits for the state the page settles in, which after that restore is still scrolled. Whether
guidepup's answer, 6 s after the reload, is the same is not known from these; step 3's captures say.

## What "near" means

The ticket's Decision: reading order, not shape on the screen. NVDA's buffer is filled in the order of the browser's
accessibility tree (`GeckoVBufBackend_t::fillVBuf`, quoted at `page-changes.ts`), so what the page puts in, or an image still
loading, is near when it lies between the current line and the next in the document's flattened tree, wherever it is drawn.
`aria-owns` is followed: Chromium moves what it names under its owner. A change to what was already there is near when it
touches the two lines' rectangle.

The add-on's `near` gives one rectangle around both lines, not one a line. The two elements are therefore the first and the
last, in reading order, that hold text or a control and overlap that rectangle. Another column's element inside the rectangle
widens the range, which makes a key wait that need not. What is laid over the page (a fixed or sticky box, a hidden menu) is
not taken for a line, unless nothing else is there; where a line itself is in a fixed header and the next is below it, the
range starts at the lower one, and something put in between the two could be passed. "Came in" lasts 300 ms: a later change to
it is a change to what was there. Where none is found, what came in is judged
by the lines' height in any column, and `catchUp.byHeight` counts those questions.

## What moves NVDA's place, above the line

The ticket's Decision of 2026-12-29 (18180). NVDA's place in a page is an offset into its buffer
(`VBufStorage_buffer_t::replaceSubtrees`, `nvdaHelper/vbufBase/storage.cpp`), and a quick key moves to the offset its item had
before it was spoken (`browseMode.py` `_quickNavScript`, whose comment #8831 says so). Text that grows above the line while a
key runs therefore leaves the place short of the item: in the third pass 18180's sweep passed two links while the page typed
into an editor above them. So a key also waits while the text before the current line, in reading order, is getting longer or
shorter. A change of the same length, a style, an attribute or a picture (`img`, `svg`) does not count. A field's value set
by a script makes no mutation, so the lengths of the fields' text are compared from one question to the next. An element taken
out that only a class had hidden cannot be told from one that was read, and is waited for. That the offset is what
displaced 18180's place is read from the source and the captures' steps; with the rule, the last run below misses no link there.

## What it costs a still page

One question of the page a key (an evaluate in an isolated world), and no question of NVDA. The one exception is the first
key in a document, which waits for the load: at least 500 ms. `near` is asked only where the page changed or NVDA's buffer
was updated since the last key, so a page whose text stands directly in `<body>` (where `near` answers with the whole
document's rectangle) pays nothing while it is still.

On the generated still page, 60 lines read over many screens, the keys waited at no step but the first and NVDA was asked nothing after it
(`src/page-caught-up-chromium.test.ts`, which prints the total time of its questions). What it costs on the boxes is below; the bound on it changed after the fourth pass (see there).

## What it does not see

- A frame's own document and a closed shadow root. Where an element that may hold one touches the place the key reads, and
  NVDA's buffer was updated since the last key, the buffer's quiet is waited for.
- A change that starts later than the question before the key that reads it: the rule waits for what has begun.
- An element that was hidden or removed has no place left; a removal is placed at its neighbours.

## The boxes (step 3, first pass, 2026-12-28)

**Not passed.** 18141 missed once, the still pages are over 3% slower, and 18182 has one capture that differs and one that failed.

Worker 0.37.0 (code `fde82dcee7ba23c0`, core `82a04a1c`), add-on build of run 52333225670, on boxes 8, 9, 11, 12, 13 and 15. The add-on was read back on each box before its captures were queued, and this worker refuses an older build at the start of a capture. Each capture was a job of its own with `--steps 600 --probe typing,dialog`, a cold browser and NVDA, all captures of one page on one box, the rule on and off alternating. "Off" is `ownCatchUp: false`. Records and job ids are on the agents host, `~/.local/share/a11ign/fleet-records/a11-1091/` (ADR 0047: no page text here).

### Against guidepup

`python3 -m two_readers compare` (`a11ign/announcement-emulator`, `origin/main`, as it is), three captures a reader, once with our captures of each side.

| Page | Rule on | Rule off |
|---|---|---|
| 18111 | The ticket's two units (transcript 66 and 80 of A11-1050's report) read as guidepup reads them, 3 of 3 | 0 of 3: the figures are read mid-count |
| 18133 | The ticket's unit equals guidepup's, 3 of 3. 366 units alike, 2 vary with the page | 1 of 3 differs |
| 18141 | **2 of 3.** One capture passes the logo line: that key was not waited for | 0 of 3 |
| 18182 | 585 units alike. **One capture of three differs in 3 `focusReveal` units** that are alike with the rule off | 588 units alike |

* On 18111, 18133 and 18141 no unit that was alike with the rule off differs with it on.
* 18111 has one unit left where the readers differ: with the rule on, one figure is its settled value in 3 of 3, and guidepup's three captures each read a smaller one, mid-count. It was not alike before.
* On 18182 the tool drops one guidepup capture (another title), which leaves two, so the page was compared with its own `channels` and `classify` over all captures that succeeded. **The ticket's unit is alike with the rule off too**, so these captures do not show the rule fixing it.
* One 18182 capture with the rule on failed with `browse-mode-not-proven` after the dialog probe, with the focus in a search frame: 1 of 4 with the rule on, 0 of 3 off, 0 of 6 of our captures in A11-1050 (worker 0.35.2). One failure does not say the rule causes it. It was replaced by a fourth capture.
* The cause of 18141's miss is not known. The served page puts the logo in 6 to 33 ms after a scroll (headless Chromium, three loads). Either the page was asked before NVDA's scroll had reached it, or the change was older than `nearQuietMs` while NVDA's buffer did not hold it yet. The record does not keep what each question answered, so it cannot tell which.

### Time a capture

Median seconds, request to answer. Waits and question time are per capture with the rule on.

| Page | Off | On | Change | guidepup | Waits | Time in questions | Time waited |
|---|---|---|---|---|---|---|---|
| 18100 (still) | 144.5 | 153.9 | **+6.5%** | | 2 | 5.3 to 5.5 s | 1.1 to 1.6 s |
| 18110 (still) | 159.4 | 168.1 | **+5.5%** | | 4 | 5.3 to 5.5 s | 2.0 to 2.4 s |
| 18142 (still) | 147.7 | 158.7 | **+7.4%** | | 23 | 5.0 to 5.5 s | 5.8 to 6.3 s |
| 18111 | 159.7 | 181.1 | +13% | 322.3 | 14 to 16 | 5.2 to 6.1 s | 16.6 to 17.0 s |
| 18133 | 164.9 | 173.5 | +5% | 345.7 | 5 | 5.6 to 6.3 s | 2.4 to 2.8 s |
| 18141 | 246.8 | 263.4 | +7% | 466.2 | 29 to 33 | 7.1 to 7.5 s | 7.9 to 9.2 s |
| 18182 | 223.4 | 243.8 | +9% | 477.5 | 20 | 6.7 to 7.3 s | 5.5 to 5.8 s |

* The questions alone are about 3.5% of a still page, so no change to the waits brings these pages under 3%. A question takes about 10 ms. The plan's first remedy is to make it cheaper.
* 18142 is not still to the rule: 17 of its 23 waits are near a line.
* The captures of one side of 18100 differ by more than 3% (152 to 174 s with the rule on). The plan's extra pairs were not run: all three still pages are over, the closest by 2.5 points.
* Bounds, one capture each with the rule on: 18109 reached the 4 s bound 4 times (2 near a line, 2 after a load), 15 waits, 27.8 s waited, 205.6 s in all. 18176 reached none: 9 waits, 5.5 s, 236.4 s.

### Where the still pages' time went, from the same records

The time from one key to the next, rule on less rule off, at each place in the walk where the rule waited for nothing
(median of three captures a side). It is mostly small (median 2 to 4 ms) with a long tail, mean 8 to 12 ms, and the tail
is not even across the keys: `nvda+tab`, asked right after a `tab` has scrolled, costs a median 27 to 34 ms more on all
three pages. That is two animation frames. The watch had already had the scroll's event, and held the answer for two more
frames because the window stood elsewhere than at its last question.

It now holds nothing for a window scroll whose event it had 50 ms (three frames) or longer ago. A newer one is held as
before. On 18100 that key is 99 of about 510, some 3 s of the 9.4 s the rule added: **not measured on a box, and not by
itself enough to reach 3%** (4.3 s, with 1.1 to 1.6 s of load waits in it).

### What the record keeps of each question

`question` on each step of `ownNvdaRecord`: `ms` the page took, `frameMs` of it waiting for frames, `changed`, `stillForMs`
(since the last change or scroll anywhere), `sinceChangeMs` (since the last change of an element, a scroll not counted) and `bufferChanged`; where NVDA was asked, `near` with `answered`, `placed`,
`wholeDocument`, and the page's `nearStillForMs` and `opaque` for that place. Typed text is asked about once a call, so only its first
character carries it. A change that a key passed shows in the next step's `sinceChangeMs`, counted back from that
question, unless a later change has replaced it.

## The boxes (step 3, second pass, 2026-12-28)

**Not passed**, with the rule by rectangle that this pass ran (worker 0.37.2, code `db1619fc621c847f`, boxes 11 to 16, same
add-on and body as the first pass, one job a capture). The rule by reading order above has not run on a box.

| Page | Rule on | Rule off |
|---|---|---|
| 18111 | The ticket's two units read as guidepup reads them. One line is ours only (a settled counter); with the rule off that unit varies | 2 units differ |
| 18133 | 366 units alike | 2 differ |
| 18141 | **The logo line is missed, 3 of 3** | missed, 3 of 3 |
| 18180 | No difference put down to a reader | 3 link units missed by ours |
| 18182 | **5 of 9 captures failed** `browse-mode-not-proven`, both readers and guidepup alike (its own ticket). One capture of ours survived; it differs in 4 `escape` units ("off screen") | one survived, no such difference |

**18141's cause.** In all three captures the page had changed 51 to 74 ms before the key, `near` answered, and nothing touched
its rectangle. Served at 1896x988 the two lines span x 366 to 1131, and the logo is put in at x 1163 to 1530, a column beside
the next heading that it is read before.

**18180 and 18109** end their load waits on the 4 s bound: their pages type without stop.

### The still pages' added time, split

Median of three captures a side, seconds. "Asked" and "waited" are `catchUp`'s own sums with the rule on; the rest is time
neither counts (NVDA's `near`, and what differs between two runs).

| Page | Added (request to answer) | Questions asked | Time waited, after a load | Time waited, near a line | The rest |
|---|---|---|---|---|---|
| 18100 | 4.5 (+3.0%) | 3.2 | 1.1 | 0.0 | 0.2 |
| 18110 | 6.4 (+4.0%) | 3.2 | 1.7 | 0.3 | 1.2 |
| 18142 | 12.2 (+8.4%) | 3.2 | 3.8 | 2.4 | 2.8 |

It is both. The questions alone are about 2.1% of a page, under the 3%; the waits put all three over. The waits after a load
are the rule's 500 ms of quiet. 18142's waits near a line are for a page that changed nothing near: an element the watch cannot
see into touches the lines, and NVDA's buffer was updated by our own Tab's focus. A page where nothing changes should pay for
the question only, and there it pays more.

## The boxes (step 3, third pass, 2026-12-29)

The first pass with "near" by reading order: worker 0.37.3 (code `352305446b06f8f0`), boxes 6, 12, 13, 15 and 16, same add-on
and body as before, one job a capture, three a reader and side (the still pages: ours only).

| Page | Rule on | Rule off |
|---|---|---|
| 18111 | The ticket's two units read as guidepup reads them, 3 of 3. One settled counter is ours only; with the rule off that unit varies | 2 units differ |
| 18133 | 365 units alike, 2 titles vary with the page | 365 alike; 2 titles and 2 stops vary |
| 18141 | **The logo line is read, 3 of 3**, after a wait near the line of about 400 ms. 8 `routeChange` units are not in guidepup's captures, which its clock cut | missed, 3 of 3 |
| 18180 | 1 link unit missed by ours (`links/3`), 4 vary | 3 missed, 5 vary |
| 18182 | **6 of 9 captures failed** `browse-mode-not-proven`, both readers (2 of 3 on, 3 of 3 off, 1 of 3 guidepup). The one of ours that survived reads every unit both asked as guidepup does | none survived |

On no page does a unit differ with the rule on that was alike with it off. 18182 has one capture of ours, not three.

On 18180 the unit missed with the rule on is one that our reader lists in 2 of 3 captures with it off. The page types into an
editor above the link list without stop; at the keys of the link sweep the page had changed within 15 ms, `near` answered, and
nothing near the two lines had changed, so the key was pressed. The rule waits for what changes near the line, as the ticket
asks, and this change is above it.

### Time a capture

Median seconds, request to answer.

| Page | Off | On | Change | guidepup | Asked | Waited, after a load | Waited, near a line |
|---|---|---|---|---|---|---|---|
| 18100 (still) | 133.1 | 137.6 | **+3.4%** | | 3.1 | 1.1 | 0.0 |
| 18110 (still) | 155.8 | 165.1 | **+6.0%** | | 2.7 | 2.1 | 0.3 |
| 18142 (still) | 147.9 | 152.7 | **+3.2%** | | 3.2 | 3.5 | 2.2 |
| 18111 | 143.4 | 168.2 | +17% | 308.0 | | | |
| 18133 | 157.8 | 170.6 | +8% | 345.0 | | | |
| 18141 | 237.5 | 259.2 | +9% | 461.6 | | | |
| 18180 | 127.1 | 142.9 | +12% | 264.5 | | | |
| 18182 | | 227.3 (one) | | 466.0 | | | |

The last three columns are the still pages' medians, in seconds. **All three are still over 3%.** Runs of one side differ by up to
5% (18110 off: 150.1 to 157.7), so 18100 and 18142 are within what these runs can tell of the bound; the plan's extra pairs
were not run.

* The questions: on 18100, a question's median is 1 ms and its 99th percentile about 110 ms in the second pass's records, so a
  few slow answers make most of the sum.
* NVDA was asked `near` about 100 times on a still page where nothing changed, because our own Tab had updated its buffer. Such
  an answer can hold no key unless an element that may hide a change is drawn. **Since this pass it is not asked for** where
  none is; no box has run that, and what it saves is not measured.
* 18142 has one such element (`ps-list-carousel-g`, a custom element with no open shadow root), so it is asked there as before.

## The boxes (step 3, fourth pass, 2026-12-29)

Worker 0.37.4 (code `dbb8b676adad8ce8`), which does **not** hold the text-above rule. Boxes 6, 8, 12, 13, 15 and 16, same
add-on and body as before, one job a capture, six pairs on each still page.

| Page | Off | On | Change | Against guidepup, rule on |
|---|---|---|---|---|
| 18100 (still) | 136.7 | 140.5 | **+2.8%** | |
| 18110 (still) | 159.4 | 164.0 | **+2.9%** | |
| 18142 (still) | 145.7 | 153.3 | **+5.2%** | |
| 18111 | | | | 3 of 3: the ticket's units alike; one settled counter is ours only |
| 18133 | | | | 3 of 3: 365 units alike, 2 titles vary with the page |
| 18141 | | | | 3 of 3: the logo line is read; 8 `routeChange` units are not in guidepup's captures |
| 18180 | 130.4 | 156.7 | +20% | **3 link units missed by ours, 3 of 3** (`links/4` to `6`), with the rule off too |

Median seconds, request to answer. The rule-off and guidepup captures of 18111, 18133 and 18141 are the third pass's. 18100
and 18110 were within the 3% the ticket then allowed, by less than the captures of one side differ among themselves on 18100
(134 to 141 s off).

**18180** types into an editor above its link list, which this release does not wait for: the reason for the rule above.
With it on, 16 waits, 20.8 s in all, 4 of them ending on the bound.

**18142 was not.** It has 23 waits, about 7 s in all: six after a load (3.3 to 3.9 s), and 17 near a line (1.8 s) where nothing
changed on the page, our own Tab had updated NVDA's buffer and `ps-list-carousel-g`, a custom element with no open shadow root,
touches the lines. The questions are 3.0 to 3.3 s more.

**The bound since this pass** (the ticket's Decision of 2026-12-29): the 3% limit on still pages is dropped and 18142 at +5.2% is
accepted. With the rule on, our reader takes less than guidepup on the same page. Where this file has guidepup's time beside
ours it does: 18111, 18133, 18141 and 18180 (the third pass's table; 18180 with the rule on, 156.7 s here against 264.5 s
there). No pass here took guidepup on 18100, 18110 or 18142.

## The boxes (step 3, last run, 2026-12-29)

**Passed.** Worker 0.38.2 (code `45100f52b0285dac`), which holds the text-above rule, on boxes 13 to 16, same add-on and
body as before, one job a capture, the rule on only: 18180 three times, the other six pages once. No capture failed, and the
manifest of each reads this worker code on its box.

This run took no guidepup captures. Each capture was compared with guidepup's from earlier runs on other boxes and releases
(18100 and 18142: 3 captures of A11-1050; 18109: 6; the rest: 9 from the passes above), by the tool's own `channels` and
`classify`, because `compare` refuses captures of more than one worker code. The same was done for the earlier rule-on
captures, to see what moved.

| Page | Units alike | Not alike, and not put down to the page | Against the earlier rule-on captures |
|---|---|---|---|
| 18100 | 278 of 278 | none | the same |
| 18109 | 268 | 3 units (1 `stops`, 2 `field`): the page types its placeholder without stop | the same 3 |
| 18111 | 270 | transcript 121: a settled counter, ours only. The ticket's two units are alike | the same line, ours only before too |
| 18133 | 365 | none | the same |
| 18141 | 389 | 8 `routeChange` units are not in guidepup's captures, which its clock cut. The logo line is alike | the same 8 |
| 18142 | 298 of 298 | none | the same |
| 18180 | 153 of 155, 3 captures | none: 2 `title` units vary with the page. **No link is missed, 3 of 3** | 7 `links` units that varied or were missed are now alike |

Seconds a capture, request to answer. guidepup's is the median of the captures above, taken on other boxes and releases.

| Page | Ours, rule on | guidepup | Waits | Time waited | Bounds reached |
|---|---|---|---|---|---|
| 18100 (still) | 154 | 321 | 2 | 1.5 s | 0 |
| 18109 | 215 | 334 | 16 | 30.7 s | 4 |
| 18111 | 183 | 316 | 20 | 17.4 s | 0 |
| 18133 | 170 | 345 | 5 | 2.9 s | 0 |
| 18141 | 262 | 467 | 30 | 8.4 s | 0 |
| 18142 (still) | 161 | 327 | 23 | 6.1 s | 0 |
| 18180 (140, 148, 150) | 148 | 269 | 14 to 17 | 12.4 to 13.5 s | 4 to 5 |

On every page our reader with the rule on takes less than guidepup, which is the bound. This run has no rule-off side, so it
says nothing new of what the rule adds: that is in the passes above. 18110 was not in this run.
