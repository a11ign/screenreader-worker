# A page that never answers while it loads (A11-1120)

10 of 9874 stored fleet captures spent about 80 s on a page that gave no reply, and ended `page-not-calmed`, the first later
step that noticed. Readings below are from 2026-12-29, on Linux.

## The cause: a Chromium CHECK ends the page's renderer

Reproduced on 18527, 19266 and 19272 (saved copies of juneauempire.com, vicnews.com and kelownacapnews.com). The renderer
exits on `SIGTRAP` while the page loads; DevTools says `Inspector.targetCrashed`, and nothing sent to the page is answered
after it. The browser process stays up.

`ImageLoader::DispatchPendingLoadEvent` (`third_party/blink/renderer/core/loader/image_loader.cc`) does
`if (!image_content_) return; CHECK(image_complete_);`. The load event is posted as a task. `UpdateFromElement()` sets
`image_complete_ = false` without cancelling that task, and `HTMLImageElement::OnResize` reaches it for a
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
the same `image_complete_ = false` without a cancel, and the same `OnResize`. The crash was **not** seen on a box: they keep
no dump. What a box did record (no renderer ever the largest process, the browser still answering) is what a dead renderer
looks like.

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

## What the worker does

- `Inspector.targetCrashed` after `Page.navigate` ends the load at once, as `page-never-answered`.
- No load event in 30 s and no reply in 5 s to the read of the page: the same code, saying whether the server had answered.
- A capture that fails with it is tried once more (`src/worker-recovery.ts`). The load after a sign-in is not: it ends as a
  login failure, as before.
- A reload inside a capture that ends so leaves the page empty, unless the server never replied: the old document is still
  there, and the capture goes on with it.

Not covered: a renderer that crashes after the load event. 0 of 82 loads that had their load event had died 6 s later.
