# A11-700: why dev page 18115 outgrows the renderer cap

Measured on the agents host with `scripts/renderer-growth.ts` in Playwright's Chromium (new headless), on the frozen copy
under the capture's settings: the resolver-rule switch, the prelude, an empty profile, 1920x1080, the frozen scroll pass.
RSS is the largest renderer of the run's profile, sampled every 2 s.

## The three arms (180 s planned; an arm stops once the renderer passes 5000 MB)

| arm | 0 s | 30 s | 60 s | 120 s | 180 s |
|---|---|---|---|---|---|
| idle | 227 MB (heap 5, nodes 5672) | 2028 MB (heap 4, nodes 5164) | 4478 MB (heap 4, nodes 5164) | stopped past 5000 MB | stopped past 5000 MB |
| tab | 229 MB (heap 6, nodes 5716) | 2019 MB (heap 4, nodes 5246) | 4347 MB (heap 4, nodes 5176) | stopped past 5000 MB | stopped past 5000 MB |
| tab-nojs | 159 MB (heap 2, nodes 5267) | 169 MB (heap 2, nodes 5269) | 181 MB (heap 2, nodes 5358) | 178 MB (heap 2, nodes 5355) | 180 MB (heap 2, nodes 5351) |

Idle and tab behave alike: about 90 MB/s from 15 s on, past 5000 MB by 68 s. With scripts off the renderer stays near
180 MB for the full 180 s. So the growth is the page's own script, needs no input, and is not the JS heap (4 MB), the DOM
(about 5,200 nodes, flat) or images (aborting every image, font and media request changed nothing: 1.1 GB at 24 s).
Heap sampling was not taken: the heap is flat, and the trace below names the function. This is **unbounded growth**, so the
plan's rule says do not raise the limit; fix the mechanism in the capture.

## The mechanism

A 5 s CDP timeline at 20 s (`devtools.timeline`) holds 55,567 `TimerInstall` events, all `setInterval` at 1000 ms, and as
many `FunctionCall`s of one function: `_` at `/scripts/main.b3222e6b41a43e1b830c.js:1:34577`:

```js
_ = () => { if (!b || !p) return void setInterval(_, 1e3); ... }
```

While the page's tracking state (`b`, `p`) is not ready, which it never is on a frozen copy that blocks every outside
request, each live interval arms another on every tick. The live intervals double each second (about 11,000 fires a second
by 20 s) and the renderer holds each timer's native state. It is native memory, so the JS heap does not show it.

## The fix

`src/page-memory-rule.ts`, part of the frozen prelude: at most 8 live `setInterval`s of one callback function. A further one
is not scheduled and returns a negative id that `clearInterval` accepts. Keyed on the mechanism, not on a URL or port.
It applies where the prelude does: frozen-page captures. A capture without `frozenPage` is unchanged and would still grow
(0.19.4 was killed too). The fleet's dev-set jobs use frozen-page mode.

18115 with the rule, tab arm, 90 s: peak 229 MB (limit 2048 MB, so over 89% headroom). Without it: 5017 MB at 67 s, still growing.

## Does it change another page? A/B over 83 other pages of the served dev set

Tab arm, 60 s each, 8 pages in parallel, with and without the rule (`--without-interval-rule`). Largest difference on any
page: 37 MB; largest relative difference 8.1%. Every page is inside the bound (10% or 150 MB, whichever is larger).
This compares memory only, not speech. The fleet trial of step 2 reads the transcripts of the control pages.

| port | without rule (MB) | with rule (MB) |
|---|---|---|
| 18100 | 231 | 234 |
| 18101 | 238 | 239 |
| 18102 | 280 | 280 |
| 18103 | 293 | 294 |
| 18104 | 435 | 434 |
| 18105 | 262 | 260 |
| 18106 | 197 | 197 |
| 18107 | 276 | 278 |
| 18108 | 242 | 240 |
| 18109 | 314 | 313 |
| 18110 | 273 | 274 |
| 18111 | 390 | 401 |
| 18112 | 912 | 930 |
| 18113 | 204 | 204 |
| 18114 | 422 | 439 |
| 18116 | 713 | 714 |
| 18117 | 305 | 306 |
| 18118 | 211 | 210 |
| 18119 | 327 | 327 |
| 18120 | 354 | 354 |
| 18121 | 283 | 283 |
| 18122 | 494 | 495 |
| 18123 | 243 | 243 |
| 18124 | 355 | 355 |
| 18125 | 257 | 252 |
| 18126 | 469 | 462 |
| 18127 | 171 | 171 |
| 18128 | 277 | 277 |
| 18129 | 372 | 342 |
| 18130 | 307 | 311 |
| 18131 | 228 | 227 |
| 18132 | 229 | 229 |
| 18133 | 230 | 231 |
| 18134 | 207 | 207 |
| 18135 | 227 | 228 |
| 18136 | 207 | 207 |
| 18137 | 149 | 150 |
| 18138 | 301 | 299 |
| 18139 | 573 | 536 |
| 18140 | 292 | 291 |
| 18141 | 291 | 295 |
| 18142 | 380 | 380 |
| 18143 | 322 | 322 |
| 18144 | 488 | 480 |
| 18145 | 216 | 216 |
| 18146 | 344 | 342 |
| 18147 | 390 | 391 |
| 18148 | 185 | 185 |
| 18149 | 133 | 132 |
| 18150 | 185 | 185 |
| 18151 | 189 | 190 |
| 18152 | 389 | 388 |
| 18153 | 266 | 268 |
| 18154 | 472 | 472 |
| 18155 | 386 | 384 |
| 18156 | 300 | 294 |
| 18157 | 216 | 216 |
| 18158 | 225 | 223 |
| 18159 | 221 | 221 |
| 18160 | 386 | 386 |
| 18161 | 257 | 257 |
| 18162 | 351 | 351 |
| 18163 | 286 | 286 |
| 18164 | 294 | 294 |
| 18165 | 580 | 562 |
| 18166 | 644 | 655 |
| 18167 | 473 | 483 |
| 18168 | 429 | 428 |
| 18169 | 302 | 303 |
| 18170 | 389 | 387 |
| 18171 | 148 | 148 |
| 18172 | 578 | 577 |
| 18173 | 344 | 345 |
| 18174 | 225 | 224 |
| 18175 | 292 | 294 |
| 18176 | 659 | 643 |
| 18177 | 149 | 149 |
| 18178 | 232 | 232 |
| 18179 | 150 | 150 |
| 18180 | 274 | 274 |
| 18181 | 218 | 217 |
| 18182 | 341 | 337 |
| 18183 | 180 | 180 |
