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
V8 heap sampling (`HeapProfiler` sampling, 15 s from 30 s on the idle arm without the rule, collected objects included) attributes 0 KB to any function: it reports only the root. That is the result, not a gap: the growth is native timer state, and the heap is flat. The trace below names the function. This is **unbounded growth**, so the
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

## Does it change another page? A/B over the dev set

Tab arm, **90 s** each, 8 pages in parallel, with and without the rule (`--without-interval-rule`), over all 64 pages of
the 65-page dev set (the manifest of fj-20261218T134804Z-2d875a) other than 18115. Thirteen of them (18128-18131, 18134, 18135,
18137, 18139-18141, 18146, 18148, 18151) are served under a path, not `/`, so they ran in a second batch with the URL from
`serve.json`. Largest difference on any page: 144 MB; largest relative difference 11.7%. Every page is inside the bound
(10% or 150 MB, whichever is larger). An earlier 60 s run over the 83 served pages showed at most 37 MB. This compares memory
only, not speech. The fleet trial of step 2 reads the transcripts of the control pages.

| port | without rule (MB) | with rule (MB) |
|---|---|---|
| 18100 | 237 | 237 |
| 18101 | 241 | 242 |
| 18102 | 284 | 284 |
| 18103 | 296 | 296 |
| 18104 | 434 | 436 |
| 18105 | 264 | 265 |
| 18106 | 198 | 199 |
| 18107 | 288 | 288 |
| 18108 | 243 | 244 |
| 18109 | 313 | 314 |
| 18110 | 275 | 275 |
| 18111 | 399 | 398 |
| 18112 | 1234 | 1090 |
| 18113 | 205 | 205 |
| 18114 | 450 | 454 |
| 18116 | 713 | 716 |
| 18117 | 305 | 305 |
| 18118 | 213 | 212 |
| 18120 | 356 | 355 |
| 18121 | 281 | 283 |
| 18122 | 495 | 499 |
| 18123 | 243 | 241 |
| 18124 | 355 | 351 |
| 18125 | 253 | 258 |
| 18128 | 272 | 275 |
| 18129 | 376 | 374 |
| 18130 | 307 | 304 |
| 18131 | 222 | 223 |
| 18132 | 227 | 227 |
| 18133 | 231 | 227 |
| 18134 | 207 | 206 |
| 18135 | 225 | 226 |
| 18137 | 150 | 150 |
| 18139 | 554 | 587 |
| 18140 | 285 | 284 |
| 18141 | 291 | 295 |
| 18142 | 379 | 379 |
| 18143 | 321 | 322 |
| 18144 | 484 | 476 |
| 18145 | 222 | 215 |
| 18146 | 343 | 346 |
| 18148 | 185 | 186 |
| 18149 | 133 | 134 |
| 18150 | 184 | 184 |
| 18151 | 190 | 188 |
| 18153 | 269 | 268 |
| 18155 | 382 | 381 |
| 18156 | 299 | 293 |
| 18157 | 216 | 215 |
| 18158 | 225 | 223 |
| 18160 | 386 | 388 |
| 18163 | 286 | 285 |
| 18164 | 297 | 297 |
| 18166 | 661 | 652 |
| 18167 | 502 | 530 |
| 18170 | 377 | 397 |
| 18171 | 148 | 147 |
| 18173 | 344 | 343 |
| 18174 | 225 | 225 |
| 18176 | 655 | 647 |
| 18179 | 149 | 149 |
| 18180 | 275 | 271 |
| 18181 | 217 | 217 |
| 18182 | 342 | 344 |
