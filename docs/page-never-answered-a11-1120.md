# A page that never answers while it loads (A11-1120)

10 of 9874 stored fleet captures spent about 80 s on a page that gave no reply, and ended `page-not-calmed`, the first later
step that noticed. Readings below are from 2026-12-29, on Linux.

## The cause: a Chromium CHECK ends the page's renderer

Reproduced on 18527, 19266 and 19272 (saved copies of juneauempire.com, vicnews.com and kelownacapnews.com). The renderer
exits on `SIGTRAP` while the page loads; DevTools says `Inspector.targetCrashed`, and nothing sent to the page is answered
after it. The browser process stays up.

`ImageLoader::DispatchPendingLoadEvent` (`third_party/blink/renderer/core/loader/image_loader.cc`) does
`if (!image_content_) return; CHECK(image_complete_);`. The load event is posted as a task. `UpdateFromElement()` sets
`image_complete_ = false` without cancelling that task in the builds read here (the fix is
[below](#known-to-chromium-and-fixed-a11-1131)), and `HTMLImageElement::OnResize` reaches it for a
`loading="lazy"` picture with `sizes="auto, …"` whose box changes size. When the queued event then runs, the CHECK ends the
renderer.

| evidence | what it shows |
|---|---|
| Crashpad minidumps (`chromium-1260`, Chrome 161) | one stack in every one: `chrome+0x4bb0df2` from `chrome+0x6bb80f4`, `SIGTRAP`, renderer main thread |
| disassembly of that function | `cmpl $0x0,0xc(%rdi)`, then `testb $0x1,0x50(%rdi)` with a branch to the `int3` |
| 18527 served as it is, one crash-amplified browser at a time | 10 of 10 loads crashed |
| the same without `sizes="auto, …"`, without `loading="lazy"`, or without scripts | 0 of 10 each |
| the kernel log of the agents host, 22 December to 29 December 11:44Z | 178 of 256 `chrome-headless-shell` `int3` traps are a branch to this CHECK (builds 1255, 1259, 1260) |

"Crash-amplified" is `--disable-blink-features=LazyImageConformantLoadEventTiming`, which makes the crash more frequent. It
is a way to reproduce, not a part of the worker.

**Edge on the boxes.** The boxes run Edge `156.0.4314.42`. Chromium `156.0.8078.82` has the same `CHECK(image_complete_)`,
the same `image_complete_ = false` without a cancel, and the same `OnResize`. Edge's renderer does crash on a box while these
pages load ([below](#the-look-on-one-box-a11-1121)). The boxes keep no dump, that the cause there is this CHECK too is an inference.

**Not this cause.** The stored failures of 19606 and 18125 are not explained: neither page holds a lazy `sizes=auto`
picture after its scripts ran, and neither crashed here. The `Chrome_ChildIOT` traps in the same kernel log are another
site, not identified.

**Ruled out** by the planning run for 18527: the document not arriving, and the browser process or our DevTools connection
being stuck. Its reading that the renderer slept was of other, idle renderers: the page's own was gone.

## No browser switch removes it

The crash still happened with each of `--disable-blink-features=ImageSrcsetReselection`,
`--disable-blink-features=ImageDecodeSettleInTask`, `--disable-features=SpeculativeImageDecodes`,
`--enable-blink-features=SrcsetTwoDimensionalSizes` and `--blink-settings=lazyLoadEnabled=false`. So the worker adds none.
What holds for every page is to say so at once and try a new browser.

## Known to Chromium, and fixed (A11-1131)

Read on 2026-12-29. The issue is [597138692](https://issues.chromium.org/issues/597138692). The fix is
[change 8996087](https://chromium-review.googlesource.com/c/chromium/src/+/8996087), "Cancel pending load/error events
when deferring ImageLoader updates", submitted to main on 2026-12-17 (position 1775602).

It is the same CHECK by another way in. The issue's trigger is an image `<object>` or `<embed>` that is attached again;
ours is a lazy `sizes="auto"` picture that changes size. In both, `UpdateFromElement()` sets `image_complete_ = false`
while a load event is queued, and that event then fails the CHECK. The fix calls `pending_load_event_.Cancel()` in
`UpdateFromElement()` for every caller, not only for plug-in elements.

First versions that hold it, from `image_loader.cc` at each release tag:

| milestone | last tag without | first tag with | merge |
|---|---|---|---|
| 162 (main) | 162.0.8222.0 | **162.0.8223.0** | change 8996087 |
| 161 | 161.0.8219.14 | **161.0.8219.15** | change 9038490, 2026-12-22 |
| 160 | 160.0.8195.81 | **160.0.8195.82** | change 9027380, 2026-12-21 |
| 159 | the head of its branch, read 2026-12-29 | none | none found |

**The fix stops our crash too.** Measured with the saved copy of 18527 on Linux: a new full Chrome for Testing
(`--headless=new`, 1920x1080) for each load, 20 loads in each cell, watched for 1.5 s after the load event. "The switch"
is the crash-amplifying one above.

| Chrome for Testing | no switch | with the switch |
|---|---|---|
| 161.0.8219.4 (without the fix) | 7 of 20 crashed | 18 of 20 crashed |
| 162.0.8246.0 (with the fix) | 0 of 20 | 0 of 20 |

Every load that did not crash had its load event. A crash here is `Inspector.targetCrashed`. No stack was taken in these
loads: that they are this CHECK is an inference from A11-1120's dumps of the same page and the same build.

Not measured: 19266 and 19272, the 160 and 161 builds with the fix, and any Edge.

What it means here:

- Playwright's `chromium-1260` is 161.0.8219.4 and does not hold the fix. Neither does `chromium-1259` (160.0.8195.19),
  which the Playwright 1.66.0 in this repository's lockfile installs.
- The boxes' Edge `156.0.4314.42` is built from a milestone older than any that got the fix. That an Edge built on a
  Chromium at or past the versions above gets it is an inference: Edge's source is not public.
- `page-never-answered` and its one retry stay. They serve any renderer that dies or goes silent, and this bug does not
  explain 19606 or 18125.

No report was written or sent, because the issue is known and fixed.

## What the worker does

- `Inspector.targetCrashed` after `Page.navigate` ends the load at once, as `page-never-answered`.
- No load event in 30 s and no reply in 5 s to the read of the page: the same code, saying whether the server had answered.
- A capture that fails with it is tried once more (`src/worker-recovery.ts`). The load after a sign-in is not: it ends as a
  login failure, as before.
- A reload inside a capture that ends so leaves the page empty, unless the server never replied: the old document is still
  there, and the capture goes on with it.

Not covered: a renderer that crashes after the load event. 0 of 82 loads that had their load event had died 6 s later.

## The look on one box (A11-1121)

2026-12-29, one box: worker 0.39.3 (code `8ac89cb844cf0c47`) as a trial, Edge `156.0.4314.42`, NVDA 2026.3.2, Windows
26300.9711. Saved copies of the five pages, served with the same bytes as the set they were recorded in (equal `served` hashes).

**Smoke** (job `fj-20261229T150233Z-2f85aa`, 18100 and 18114, `frozenPage`): 2 of 2 captures done, no `reportFocus timed
out`, `NVDA read ""` or `structure-sweeps-skipped`; the transcripts hold 90 and 361 phrases and the focus orders 66 and 150
entries. `a11ign-gate-report` against `fj-20261224T112912Z-1ac520`: 2 captures, 0 failed,
`withStructure` 2, `CORRECTNESS: ok`.

**Loads** (job `fj-20261229T151652Z-1521c3`): 100 asked for, cancelled at the time limit with 15 captures made. They hold 19
loads, because the worker tries a load that ended `page-never-answered` once more. A load is timed from `browserAnswering` to
`pageLoaded`, or, for a failed one, to the clean-up's first mark.

| page | loads | `pageLoaded` | `page-never-answered` | of those, "renderer crashed" | slowest |
|---|---|---|---|---|---|
| 18527 | 4 | 3 | 1 | 1 | 1.2 s |
| 19266 | 3 | 3 | 0 | 0 | 1.0 s |
| 19272 | 6 | 2 | 4 | 4 | 1.6 s |
| 19606 | 3 | 3 | 0 | 0 | 1.0 s |
| 18125 | 3 | 3 | 0 | 0 | 0.7 s |

- Every load answered or ended within 40 s.
- The new browser recovered 3 of the 4 captures whose first load crashed. 19272's first capture crashed both times and failed.
- 19266 crashed on Linux and was not seen to crash here in 3 loads. No load of 19606 or 18125 failed in 3 loads each.
- 19 loads say that the crash happens on Edge. They do not give its rate.
- The smoke and the loads held the box for 48 min 38 s (15:02:30Z to 15:51:08Z), 3 min 38 s over the 45 planned: the job was
  cancelled at 15:48:22Z and the capture then on the box ran to its end. The box was then put back on the manifest and read
  back there.
