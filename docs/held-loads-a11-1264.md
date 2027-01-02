# A held page's clock waits for its loads (A11-1264)

Headless Chromium on Linux, **no NVDA**: nothing here says what a reader reads. Base is main (`cff290b`). The rule, the
limits and the mark are in [README](../README.md#holding-a-page-still-frozenpageholdtimers-for-experiments).

## The cause

18116's player is built by loads that arrive in real time while the held clock moves. The preparation waited for the
network only between slices of 100 ms (300 ms at most), and the reload's 2,000 ms and an input's 1,000 ms waited for
nothing. Page time at which the `video` was added, 4 starts on main: **100 ms** on each first load, **300 to 600 ms** on
the reloads. With this change: **2 ms**, on 4 first loads and 4 reloads.

## One tree

`node scripts/held-pages-check.ts <url> --one-tree` and `--fixtures --one-tree`: one hash over 5 first loads and 5 reloads,
each small page's loads answered at a different time.

| page | main | this change |
|---|---|---|
| 18116 | two hashes by the second start | one hash, 10 of 10 |
| script, fetch, XHR, media, slow body, chain | two hashes at the first start, each | one hash, 10 of 10, each |

18109, 18112, 18139 `/home.html`, 18173 and 18121 (5 starts each): the same hashes as on main, none void. 18109's reload
differs from its first load on both. 18121 with `--press 300`: the same tree after each of 8 inputs on both.

## Differences from Foresay

| | Foresay | worker | must Foresay change |
|---|---|---|---|
| a load that never ends | 60 s for a step (`STEP_GUARD_MS`), then the page's time never waits for a file again | 10 s for a load, then that load only is given up | no: it only matters on a page with such a load, and both go on |
| all the waiting of one preparation or input | no bound of its own | 10 s, then nothing more is waited for | no: its steps are bounded one by one |
| the same XHR or fetch path again and again | the second answer in a step is given in the next step | holds the clock up to 10 times at one page time | no: both end a poll that asks at once |
| files open together | one at a time, in the order asked for | as the network gives them | no: Foresay's is the stricter one |
| media | not queued (`isEndless`) | holds the clock until the first frame or an error | **yes**, see below |
| a `fetch` body the page does not read | the answer is held whole in the browser first | holds until the response only: Chromium reports no end until the body is read | no |
| where time stands | at steps of 50 ms | at each time a callback is due | no |

**Media.** A page calling `play()` and listening for `loadeddata` on a detached muted `Audio`, loaded through Foresay's own
`gotoHeld` (announcement-emulator `50c132a4`), 10 loads with the file answered after 0 to 900 ms: `loadeddata` came at page
time **500 to 1,200 ms**, following the delay. (`play()` was refused at 150 ms every time, in that headless browser.) So
Foresay's page time does not stand while media loads.

## Time added

Change minus main, one run each, one at a time on a shared host (not a quiet one): seconds for a preparation, milliseconds
for the 8 inputs of `--press` as median / largest / sum. "Capture" is 4 preparations (the mean of the two) and 80 inputs (the
mean of the eight), the numbers of one kept capture of a real page (`wide-set-1-a11-1171`, 27 December: 55 Tab presses, 8
and 8 in the focus probes, and the press walk). It is an estimate, not a capture.

| page | first load, s | reload, s | inputs, ms | waited, s | given up | capture, s |
|---|---|---|---|---|---|---|
| 18116 | 0.5 | 0.7 | 9 / 72 / 124 | 1.3 | 0 | 3.6 |
| 18109 | 0.6 | 0.2 | 2 / 16 / 30 | 0.4 | 0 | 2.0 |
| 18112 | 0.9 | 1.2 | 101 / 190 / 974 | 0.3 | 0 | 14.0 |
| 18121 | 0.2 | 0.2 | 100 / 226 / 752 | 0.7 | 0 | 8.2 |
| 18139/home.html | 10.2 | 18.8 | 37 / 85 / 326 | 21.3 | 7 | 61.2 |
| 18173 | -0.2 | 0.2 | 16 / 33 / 132 | 1.0 | 0 | 1.4 |
| 18100 | 0.4 | -0.1 | 2 / 34 / 65 | 0.1 | 0 | 1.2 |
| 18103 | 10.2 | 10.3 | 7 / 42 / 89 | 20.4 | 3 | 41.9 |
| 18106 | 0.4 | 0.2 | 4 / 16 / 23 | 0.0 | 0 | 1.4 |
| 18114 | 0.8 | 0.3 | 25 / 119 / 355 | 7.4 | 0 | 5.9 |
| 18118 | 0.1 | -0.1 | 0 / 6 / -2 | 0.0 | 0 | 0.1 |
| 18124 | 0.6 | 0.6 | 0 / 32 / 27 | 0.9 | 0 | 2.5 |
| 18132 | 0.2 | 0.3 | 0 / 29 / 30 | 0.3 | 0 | 1.4 |
| 18142 | 0.1 | 0.0 | 0 / 1 / -3 | 0.2 | 0 | 0.3 |
| 18147 | 0.1 | 0.1 | 0 / 31 / 32 | 0.2 | 0 | 0.6 |
| 18155 | 0.4 | 5.4 | 18 / 79 / 181 | 0.3 | 0 | 13.4 |
| 18160 | 0.4 | 0.7 | 2 / 46 / 15 | 0.4 | 0 | 2.4 |
| 18165 | -0.2 | -0.9 | 20 / 670 / 975 | 3.1 | 0 | 7.6 |
| 18177 | 0.6 | 0.2 | 1 / 14 / -15 | 0.0 | 0 | 1.4 |
| 18183 | 0.1 | 0.1 | 1 / 36 / 39 | 0.1 | 0 | 0.7 |

Over the 40 preparations: median 0.3 s, largest 18.8 s, sum 64.8 s. Over the 160 inputs: median 2 ms,
largest 670 ms, sum 4.1 s. A capture: median 2.2 s, largest 61.2 s. No preparation needs 30 s more.

- **18139** (+10 s and +19 s): a `blob:` script that never ends, given up at 10 s. Chromium reports a worker's script as
  requested and never as ended when the worker is ended before the script is read
  (`new Worker(url).terminate()`, seen in a probe).
- **18103** (+10 s each): two `blob:` media elements that never had a first frame, and a video manifest.
- **18114** waits 7.4 s in all but costs 1 s more, and its reload now gives the tree of its first load.

## Limits

- Loads asked for with over 10 different queries on one path at one page time count as one path.
- An event from a worker or a frame in another process can arrive after the page's question, and be missed.
- Media inside a shadow root is seen only once the page calls `load`, `play` or sets `src`.
- A page that asks again as soon as it is answered is waited for 10 times at each page time, and those waits add up:
  on a busy host they can use the whole 10 s of a preparation, after which the clock goes on without waiting.
- A typed character is allowed 500 ms; a field that loads for longer at each character can run past `nav.type`'s bound.
- The wait between the opening's slices (`settled` in `prepare()`) is still there, and is now needless.
