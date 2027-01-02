# The window has its last size before the page is opened (A11-1262)

## What gave a page several sizes

Job `fj-20270101T135743Z-3a53db` (worker 0.46.0, a11y-worker-9 and -16), page times in ms:

| Size | Pass 1 | Pass 2 | Cause |
|---|---|---|---|
| 1896x954 | start 275, load 277 | start 46, load 49 | The window as launched, not maximised |
| 1896x988 | 299 | 66 | The navigation itself: 34 px of browser UI goes away when the window leaves `about:blank` |
| 1912x946 | 1607 | not seen | The maximising (`windowsActivate`) |
| 1912x948 | 1627 | 1968 | The same, at rest |

There are two causes, and mending one leaves a `resize` on the page. That the 34 px is the favourites bar of a new tab is not
proven, and the code does not depend on it: it waits for the size the holding page comes to rest at.

## What the worker does

As soon as the browser offers a page, before the dialog watch, the frozen guard, the recorder and the page (`capture-window.ts`):

1. Maximise the window (`Browser.setWindowBounds`) and read its state back.
2. Navigate to the holding page, `about:blank?held` (`data:text/html,` until A11-1302, below): it asks no server for anything and has no host for the frozen mode to block.
3. Wait until the holding page has had no `resize` for 200 ms. 2 s is the last guard, and reaching it is recorded.
4. Mark `windowSized`. A window that cannot be sized does not fail the capture: `ok: false` and `why` say so.

A prepared start does this ahead, so its capture only reads the window (`already: true`). One that did not see the window
come to rest leaves no such note, and the capture sizes it again, so the record says how that went. An address under test is opened once.
`focusBrowserWindow` is unchanged; its `SW_MAXIMIZE` stays as the guard for a window that was not sized.

## What the record says

- `windowSized`: `ok`, `innerWidth`, `innerHeight`, `windowState`, `beforeMaximising`, `afterMaximising`, `limitReached`, `already`, `tookMs`.
- `viewport`: as before, and still what `environment` holds.
- `viewportAtEnd`: the same three values after the last probe, with `same`: `true`, `false`, or `null` when either reading failed.
- `viewportChanged`: both sizes, `between` `"opening and start"` or `"start and end"`. Only when they differ.

Protocol 73. An older capture may hold a page opened at 1896x954 and resized two or three times, with a `viewport` mark of 1896x988.

## Checked, and not yet

- A real headless Chromium: the generated page (`src/fixtures/capture-window/size-log.html`) is requested once and hears no `resize`.
  A headless browser has no new-tab UI, so the 34 px is not reproduced there.
- Edge on a box, NVDA's focus and the time: below (step 2 of 2).
- The one-box smoke of `CLAUDE.md`: below.
- The release gate was not run here. The ticket's second Decision of 2 January 2027 under "the release gate is left to the
  pin move" takes it out of A11-1262: one run, for the release that also holds A11-1243, A11-1250, A11-1264 and A11-1282.

## On two boxes, 2 January 2027

a11y-worker-16 and a11y-worker-8, Edge 156.0.4314.42, NVDA 2026.3.2, on a trial of 0.51.0 (protocol 73, code `e0958b14a6fed110`).
The page is `size-log.html`; its server added a script that reports each document's start, load and `resize`, so a
`resize` after NVDA has read the page is seen too.

Jobs `fj-20270102T034058Z-2fecfb` (ordinary) and `fj-20270102T034104Z-38f853` (frozen), 4 captures:

- One size per document and no `resize`: 1912x948 ordinary, **1912x901 frozen**. The frozen window is 47 px lower before it
  is sized too (907 against 954 as launched), and was before this change: the 0.46.0 gate, `fj-20261231T072124Z-2cdeb7`, has
  129 frozen captures at 1896x941, 47 under 988. What takes those pixels was not looked at.
- `windowSized.ok`; `windowSized`, `viewport` and `viewportAtEnd` are equal; no `viewportChanged`.
- Each capture requests the page twice: the open, and the load of `keyboardReturn` (`reload.reloaded: true`), which this
  page gets because it has nothing to Tab to. Both documents have the one size. On 0.50.1 a capture requests it twice too.
- `windowsActivate.ok`, `documentReady.ok` with the page's title, `documentFocus` "had one", and the transcript starts
  with the page's heading.

### The time

Jobs `fj-20270102T034527Z-08c91e` (0.51.0) and `fj-20270102T035440Z-3a6495` (0.50.1, the same release without this change),
4 addresses of the page, 2 passes, the same two boxes. On 0.50.1 the first document on each box heard a `resize` (1896x954
to 1896x988) and every capture's `viewport` was 988 high.

Medians in ms. "Prepared" is a capture whose browser and NVDA were started ahead (6 a side); "not prepared" is each box's
first (2 a side, both given).

| | 0.50.1 | 0.51.0 |
|---|---|---|
| Prepared: `windowSized.tookMs` | none | 44 |
| Prepared: `windowsActivate.waitedMs` | 1211 | 1405 |
| Prepared: the two together | 1211 | 1442 |
| Prepared: start of capture to `documentReady` | 4944 | 5066 |
| Prepared: whole capture (`done`) | 44659 | 44222 |
| Not prepared: the two together | 1614, 1522 | 2620, 2374 |
| Not prepared: start to `documentReady` | 14228, 13413 | 12038, 12389 |
| Not prepared: whole capture | 55179, 51456 | 52038, 51181 |

The whole capture is not longer. The two steps this change touches are: about 0.23 s in a prepared capture, and about 0.9 s
in one that is not. Why `windowsActivate` is slower after the window is already maximised was not found.

### One-box smoke

Job `fj-20270102T041421Z-181e13`, a11y-worker-8, 0.51.0, pages 18100 and 18114 in frozen mode: both `done` (150 s and 279 s;
the 0.50.0 smoke of the same pages took 153 s and 279 s). No `reportFocus timed out`, no `NVDA read ""`, no
`structure-sweeps-skipped`. `a11ign-gate-report` (screenreader-fleet 0.18.2) against the 0.46.0 gate
`fj-20261231T072124Z-2cdeb7`:

```
captures                 2   baseline   129
failed                   0   baseline     1
withStructure            2   baseline   129
allSweepsSkipped         0   baseline     0
emptyWithStructure       0   baseline     0
dialogAtStart            1   baseline    14
walk endings         {"left-page":1,"cap":1}
baseline endings     {"left-page":72,"stalled":28,"cap":28,"none":1}
CORRECTNESS: ok
```

## A page timeline's read is sometimes 5 s longer since step 1

Found on 2 January 2027 when `browser-tests` went red on a docs-only pull request: `openPage starts the timeline ...`
(`page-timeline-open-chromium.test.ts`) took 6.5 s, where it usually takes 1.1 to 1.5 s. Only a capture that asks for
`pageTimeline` is affected; it is off by default.

Measured with a local headless Chromium, `openPage` and then the recorder's `finish()`, a new browser each run:

| Sizing | Runs whose read took about 5.04 s in place of well under 1 s |
|---|---|
| As released | 8 of 180 |
| Turned off | 0 of 120 |
| As released, `finish()` 8 s after the page opened | 2 of 30 |
| Holding page `about:blank#held` | 0 of 120 |

Sizing itself was normal in the slow runs (about 250 ms), and the recorder reported no error. The wait is Chromium's:
`Tracing.end` is answered at once and `Tracing.tracingComplete` comes 5.03 s later, with no data lost (2 of 90 further runs,
each command of the read timed). Open: why. The guess is that the flush waits for the `data:` page's renderer process, which
the navigation to the page leaves behind. `about:blank#held` has not been tried on Edge, where the holding page must also take the new tab's UI away.

The ticket's third Decision of 2 January 2027 accepts this delay for A11-1262 and gives the fix a ticket of its own. No box
has been seen doing it.

## Both causes mended (A11-1302, protocol 75)

### The 5 s

The holding page is `about:blank?held`. On `data:text/html,` the page that followed was given a new renderer process, and the old one
left while the recorder's trace was running. `about:blank?held` is a real navigation that keeps the renderer. Which process failed to
answer the flush was not seen; the guess that it is the one that leaves rests on the wait coming only where a renderer left.
`src/capture-window-chromium.test.ts` holds that the renderers are the same before the page is opened and after it has loaded, and fails
on `data:`.

The series: the real `openPage` and then the recorder's `finish()`, headless shell build 1260, a new browser each run, one run on this
host on 2 January 2027 for each holding page, stopping at the first read over 3 s.

| Holding page | Runs | Median | Longest |
|---|---|---|---|
| `data:text/html,` | 31 (stopped there) | 39 ms | 5037 ms |
| `about:blank?held` | 180 | 33 ms | 72 ms |

A page's own renderers that leave during a trace (a frame of another site, say) were not looked at, and may cause the same wait.

### The 47 px

Frozen mode starts Edge with `--host-resolver-rules`, the first entry of Chromium's `kBadFlags`
(`chrome/browser/ui/startup/bad_flags_prompt.cc`), so Edge showed a warning bar, which takes height from the page.
`AddInfoBarsIfNecessary` leaves that bar out when `--test-type` is set, and every capture's Edge now has it, in both modes, so the modes
differ by the resolver switch alone. Chromium also uses `--test-type` to leave out other start-up bars, background component extensions
and the Windows relaunch without administrator rights; the box smoke is what shows that captures still work with it. The resolver switch
stays: it is the only block where the guard's `Fetch.enable` is refused, and for a frame that asks for its document before the guard is
on it. With and without `--test-type`, a headless Chromium's page saw the same `window`, `chrome` and `Navigator` names,
`navigator.webdriver` and user agent (read while planning, not in Edge).

`src/capture-window-windows.test.ts` launches a real Edge as each mode does. Before the change, on CI's Windows runner (Edge 159,
[run 53308655803](https://github.com/a11ign/screenreader-worker/actions/runs/53308655803)): 1016x636 ordinary, 1016x589 frozen.

### On two boxes, 2 January 2027 (step 2)

a11y-worker-16 and a11y-worker-7, Windows build 26300.9711, Edge 156.0.4314.42, NVDA 2026.3.2, on a trial of 0.55.0 (protocol 75,
code `28ab6abda190c168`). Both were put back on production afterwards.

The size page, once ordinary (`fj-20270102T150252Z-20f75f`) and once frozen (`fj-20270102T150305Z-247d41`) on each box, 4 captures:

- **1912x948 in both modes, on both boxes.** Step 1's boxes read 1912x948 ordinary and 1912x901 frozen before it.
- `windowSized.ok`, with the same size as `viewport` and `viewportAtEnd`; no `viewportChanged`; each document heard no `resize`.
- `windowsActivate.ok`, `documentReady.ok` with the page's title, and the transcript starts with the page's heading.

One capture of page 18100 with `pageTimeline` (`fj-20270102T150323Z-038d5b`, a11y-worker-16): `startMs` 61, `listMs` 280,
**`readMs` 2440**. One capture of a 150 s walk, so it says that the read worked, not how often a box might wait.

One-box smoke, `fj-20270102T150336Z-0888e1`, a11y-worker-7, pages 18100 and 18114 in frozen mode: both `done` (146 s and 305 s).
No `reportFocus timed out`, no `NVDA read ""`, no `structure-sweeps-skipped`. `a11ign-gate-report` (screenreader-fleet 0.18.2)
against the 0.46.0 gate `fj-20261231T072124Z-2cdeb7`:

```
captures                 2   baseline   129
failed                   0   baseline     1
withStructure            2   baseline   129
allSweepsSkipped         0   baseline     0
emptyWithStructure       0   baseline     0
dialogAtStart            0   baseline    14
walk endings         {"left-page":1,"cap":1}
baseline endings     {"left-page":72,"stalled":28,"cap":28,"none":1}
CORRECTNESS: ok
```

`dialogAtStart` is 0 here and was 1 in the 0.51.0 smoke of the same pages. That is 18114's closed cart drawer, which is
`visibility: hidden` and counts as closed since A11-1250 (0.52.0); the page's transcript is byte for byte the 0.51.0 one.

## The two browser tests that failed once (merge-queue run 53279393299)

**Neither is mended: neither failure was made to happen by chance again**, so its cause is not known. Each now says more when it fails.

Tried on this host on 2 January 2027, beside busy loops on the other processors: the forced-reload test alone, 200 runs, 0 failed; the
dialog test alone, 240 runs, 0 failed; and the CI browser job's files on 4 processors, as often as the time allowed, with neither
failing.

- **`edge-freeze-chromium`, "a browser stopped in the forced reload"** ("Missing expected rejection" after 973 ms). That is less than
  the watch's 2 s of silence, so the browser was probably never stopped. The stand-in probe dropped the reload's record. It is now kept,
  the test and its "goes on inside the limit" neighbour assert that the reload's request arrived and the stop was sent, and a failure of the
  expected rejection or of that assertion prints the record. Forced on a copy (no URL
  at load): `stopped in the reload: false; the reload's record: {... "error": "the capture recorded no URL at load to load again"}`.
  That shows what a reload that fails early looks like, not that this is what CI saw. Ruled out: `Page.navigate` replying before the
  new document is there, which would have let the stand-in `openPage` read `complete` off `about:blank` (it replies after the
  response's headers).
- **`dialog-watch-capture-chromium`, "dialogOpened at step 3"** (Tab press 3 "did not answer in 30000 ms"). The harness's DevTools
  calls had no limit, so the walk's limit could not say which was silent. Each of a press's three calls, and the third
  press's wait for the dialog (whose own read could hang past its 5 s), now has 20 s and is named:
  `Tab press 3: the keyUp got no reply in 20000 ms` is what a forced silence on a copy prints.

Neither change touches the worker, so no capture differs by them.
