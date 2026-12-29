# A11-1124: why our reader had no "off screen" on 18633

## The cause

**The page stood differently, because the Tab our NVDA presses is not the Tab a keyboard sends.** NVDA's answer was right
for the page it was asked about, and so was the browser's tree. Nothing was late and nothing was stale.

1. NVDA builds a key it is told by name with **scan code 0**: `source/keyboardHandler.py`, `KeyboardInputGesture.fromName`,
   `return cls(keys[:-1], vk, 0, ext)`, and `send` hands that to `winUser.keybd_event` (NVDA 2026.3.2). Our add-on presses
   every key that way (`nvda-speech-stream` ff2fd97a, `_press`: `emulateGesture(KeyboardInputGesture.fromName(...))`).
2. The page's `keydown` then has an empty `event.code`. Measured below.
3. guidepup sends Tab with scan code 15 (`@guidepup/guidepup` `lib/windows/KeyCodes.js`), and the page reads `"Tab"`.
4. The slider on 18633 is Embla. Its `SlideFocus` notes the time only of a `keydown` whose `code` is `"Tab"`, and moves to
   the focused slide only when the focus follows within 10 ms (the served `embla-carousel.umd.js`,
   `function f(n){"Tab"===n.code&&(l=(new Date).getTime())}`).

So under guidepup the slider moves its track to the focused slide while the browser's own scroll of the section (about 940
to 1160 px) stays, and the link ends left of the window. Under our NVDA the slider does nothing, and the browser's scroll to
the focus puts the link about in the middle of the window. The ticket's candidate 3, with a different reason from the two it
guessed (what ran before the walk, how long before it).

## The measurement

Worker 0.39.5, Edge 156, NVDA 2026.3.2, our add-on build 52333225670, 2026-12-29. Our reader with `ownFocusPlace: "record"`
(fj-20261229T171432Z-02664f) and guidepup (fj-20261229T171438Z-296bcf), one capture each. guidepup said "off screen" at
the eight stops and ours at none, as in A11-1050. Left edge of the focused link and the section's scroll, in px, read once
the scroll had settled after the Tab:

| Stop (from 0) | Ours: left / scroll | guidepup: left / scroll | NVDA+Tab asked, ms after Tab (ours) |
|---|---|---|---|
| 72 | 902 / 1149 | -358 / 1149 | 386 |
| 73 | 802 / 2508 | -358 / 1149 | 376 |
| 75 | 860 / 4971 | -358 / 1149 | 346 |
| 77 | 892 / 6199 | -368 / 1159 | 403 |
| 78 | 898 / 7452 | -368 / 1159 | 384 |
| 79 | 842 / 8769 | -368 / 1159 | 368 |
| 80 | 862 / 10009 | -368 / 1159 | 377 |
| 81 | 878 / 11253 | -151 / 942 | 377 |

At all eight, the page's box and NVDA's rectangle agreed (within a pixel) before the key, neither said off screen, and
asking again about 650 ms and 1.4 s after the Tab changed nothing. So it is not a late tree (cause 1) and not a kept state
(cause 2).

The key, on the generated `src/fixtures/focus-place/keyed-slider.html`, whose links name the `code` they were given:

| Reader | Job | What the second and third slide said |
|---|---|---|
| ours | fj-20261229T172545Z-037bd0 | `code none`, not off screen |
| guidepup | fj-20261229T172551Z-1b0ede | `code Tab`, off screen |

`slider.html`, which moves on focus alone, was read right by our reader with `"record"` and with the wait
(fj-20261229T171601Z-3c4b14, fj-20261229T171610Z-3da383): both links that end outside said "off screen".

Before the measurement, 0.39.5 was smoked on one box with frozen 18100 and 18114 (fj-20261229T165532Z-355f17: both done,
gate report `CORRECTNESS: ok`, `withStructure` 2; kept as `fleet-records/a11-1124/gate-report.txt`). A first smoke (fj-20261229T165324Z-331440) failed on set-up: the add-on
was not installed.

## What was done

- **The wait step 1 built is taken out.** `ownFocusPlace: "wait"` is a 400. `"record"` and the scroll mark's `places` stay.
- **Our reader is not changed here.** The add-on is in `nvda-speech-stream`, and the ticket says that where the slider stands
  differently nothing is changed in the reader. The missing scan code goes to the board as its own defect (`found-on-path.json`): it reaches every page
  that reads `event.code`, with every key our NVDA presses, not Tab alone.
- **Seconds a page.** With the field absent, the only thing A11-1124 adds is one read of the focused element's place inside
  the scroll wait each Tab already makes. It was timed in a headless Chromium at 1896x988 on this host (not on a box), 100
  Tabs a page (`fleet-records/a11-1124/plan/cost.mjs`, its output in `cost.txt` beside it): mean 0.17 ms (18100), 0.17 ms (18110), 0.26 ms (18142), 0.19 ms (18153) and 8.6 ms (18657). Against the
  stops and seconds of an A11-1050 capture of each, that is at most 1.2 s of 218 s (0.55%) on 18657 and under 0.05% on the
  other four. A pair of captures could not have shown this: the captures of one side
  of 18100 ran 152 to 174 s (`page-caught-up-a11-1091.md`).

## What `"record"` does not see

A closed shadow root whose host is focusable by itself (the host is recorded), a `clip-path`, and frames.
