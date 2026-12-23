# A key typed into a field the page focused (A11-913)

Two pages of exam 7 failed with `page-typed-into` on worker 0.30.0. Three separate defects were found.

## 1. The page takes focus between the worker's focus read and its key (`:19027`)

The page focuses its search field each time it is scrolled to the top, from its `scroll` listener. A backward
quick-navigation key scrolls to the top; the worker read focus before the page had answered, said `clear`, and pressed
the next key into the field. The `browseModeCheck` that reported `keyBlocked` came one key late.

**Reproduced** on NVDA 2026.3.2, released worker 0.30.0 (`workerCode` `8f13ea1a2968b657`), job
`fj-20261223T120917Z-06c17e`, fixture [`src/fixtures/focus-on-scroll/`](../src/fixtures/focus-on-scroll/index.html):
`page-typed-into`, the capture typed `H`, `D`, `K`, `F`, `G`, each a sweep's own key with a `sweep:<type>:keyBlocked`
mark (`focusWas` the `input[text]`).

**Fixed:** when the scroll position is not the one seen at the last read, the read before a key waits for two animation
frames, at most 150 ms (`src/settled-focus.ts`). The key that lands the typing and arrow probes on their control goes
through the same read, and is not pressed when focus cannot be cleared. The probe's channel in
`observed` then says it was not asked. The start dialog's Escape hold still reads focus at once (A11-820).

A page that focuses a field later than two frames after the scroll, or after a scroll of an inner container, is still
caught only by the input watch, which fails the capture.

## 2. The probe's last digit was counted as a stray key (`:19002`)

`fj-20261223T112714Z-3692b9`, pass 1: one entry, `"6"` into `input[email] npe`, `window: null`. `6` is the last character
the typing probe sends. The typing window closed when `nvda.type` returned, and the page's report can arrive after that.

**Fixed:** the window stays open until the page has reported one `input` per character, or 1 s has passed (a `maxlength`
or `number` field takes fewer).

## 3. After the typing probe NVDA is still in focus mode

`anchorToTop`'s Escape does not leave a focus mode turned on with NVDA+Space. Not fixed here: step 2 of A11-913.

## Not measured

No released worker holds this change, so the fixture and the two pages have not been captured with it. How long a sweep
waits on a real box is not measured; the ceiling is 150 ms per key that moved the page.

## After merge

**The Owner (Claude) runs the After-merge check** (the ticket's Decisions, "Owner (Claude, delegated by the chairman)",
2026-12-23): after the worker release that holds pull request #208, the Owner captures `:19027` and `:19002` twice each
on one test box by control's trial route and writes the result on A11-913. The worker does not run it.
