# The empty page after a reload on 18182 (A11-943)

## The cause

Page 18182 is the one compared page whose Tab walk ends `left-page`, on Edge's own "Search tabs" button. The worker then
loaded the page again, which did not bring the keyboard back to it, and pressed NVDA+F5 to refresh NVDA's buffer.
NVDA has no script for that key outside a browse-mode document, so Edge took F5 and reloaded the page, and a count of
tab stops taken during that reload read 0. The next navigation interrupted it. The requests of the interrupted document
stayed in the frozen guard's in-flight list, so every later idle wait ran to its limit. That last step was shown with a
replay in local Chromium when the fix was planned; the box captures show only the idle waits timing out.

Worker 0.30.12 (capture protocol 54) asks before it presses the key, checks `performance.timeOrigin` after it, waits for
tab stops that stand still after a reload, and drops a replaced document's requests.

## Six captures on one box

2026-12-24, `a11y-worker-7`, trial of `@a11ign/screenreader-worker@0.30.12` (worker code `37e32ccdf48c6c70`, core
`49ae2e76ec933e32617a870e89d0c4fd591052b8`), our NVDA 2026.3.2 installed beside guidepup's. Body: `probeForms` false;
`probeFocus`, `probeNavigation`, `probeFocusContext`, `probeFocusReveal` true; `steps` 50; `frozenPage` `{}`; the field
`screenReaderBackend: "own"` for ours and no such field for guidepup. All six ran one after another with nothing
between them on the box, and each record names the trial's worker code.

| job | backend | started (UTC) | keyboard-return reload | fewest links in a `pageState` | `routeChange.found` |
|---|---|---|---|---|---|
| `fj-20261224T211633Z-3b8b61` | own | 21:16:35 | 311 of 311, no error | 105 | true |
| `fj-20261224T211635Z-18d7cc` | own | 21:19:24 | 311 of 311, no error | 105 | true |
| `fj-20261224T211636Z-37a6bb` | own | 21:22:08 | 311 of 311, no error | 105 | true |
| `fj-20261224T211638Z-16ff47` | guidepup | 21:24:50 | 311 of 311, no error | 105 | true |
| `fj-20261224T211639Z-301e02` | guidepup | 21:30:56 | 311 of 311, no error | 105 | true |
| `fj-20261224T211641Z-1ea056` | guidepup | 21:36:55 | 311 of 311, no error | 105 | true |

In all six:

- the job is `done`, the record has status 200 and no `error`;
- the only reload that ran was the keyboard return's (`walkStartReload` and `pressStartReload` say `reloaded: false`);
- all 11 `pageState` marks have 105 links, 15 headings and 110 tab stops;
- neither `frozenPage` mark has `idle.timedOut: true`;
- all four `browseBufferRefreshed` marks say `pressed: true`, `documentReplaced: false`, `refreshed: true`;
- `frozenPageBlocked.navigations` holds two main-frame loads of `/`, both the worker's own, and no blocked navigation;
- the Tab walk still ends `left-page` after 133 stops, so the path that failed was taken.

### The same reading on the old release

The 11 captures of 18182 kept from the fourth comparison (worker 0.30.10, on `a11y-worker-7` and `a11y-worker-9`) fail it: all 11 met a reload
that ended with 0 tab stops or a `pageState` with 0 links, all 11 had an idle wait time out, and in all 11 the refreshes
after the walk say `refreshed: false`. Four of our NVDA's 7 did not find the route change.

### Before the six

A smoke run of 18100 and 18114 (`fj-20261224T210433Z-09d132`, guidepup, frozen) passed `a11ign-gate-report` against the
last good gate (`fj-20261224T112912Z-1ac520`): 2 captures, 0 failed, 2 with structure, `CORRECTNESS: ok`.

The raw records are in `~/.local/share/a11ign/a11-943-captures` on the agents host.

## What this does not show

- Why our NVDA's mode read `null` at the refreshes after the walk on the old release. The six captures pressed the key there,
  and the marks do not say whether the page first had to be brought to the front.
- No capture met a page that stayed empty, so the report of one is held by the tests only
  (`src/empty-after-reload-chromium.test.ts`, `src/walk-start-reload.test.ts`).

## The third comparison's two captures (A11-1020)

Both captures of 18182 in which the route-change probe found no link (worker 0.30.9, `a11y-worker-7`) are this fault:

| mark, in order | guidepup, `fj-20261224T163418Z-09d943` | ours, `fj-20261224T163422Z-335c42` |
|---|---|---|
| `focusOrder.stop` | `left-page` | `left-page` |
| `browseBufferRefreshed` after the walk | `refreshed: false`, twice | `refreshed: false`, twice |
| `frozenPage.idle` on the reload before the presses | timed out, 20085 ms | timed out, 20074 ms |
| `pressStartReload` | `afterReload: 0`, `error: null` (311 at load) | `afterReload: 0`, `error: null` (311 at load) |
| `pageState` before the press walk | 0 links, 0 headings (105 and 15 before) | 0 links, 0 headings (105 and 15 before) |
| `headingFromTop.firstLink.link` | `null` | `null` |

Their transcripts and structure lists are whole because they were read before that reload.

The captures kept in `~/.local/share/a11ign/a11-*` that hold a `headingFromTop` mark, read on 2026-12-27:

| capture protocol | captures | first link `null` |
|---|---|---|
| 53 (before the fix) | 67 | 6, all of 18182, each with a reload that ended at 0 tab stops |
| 54 to 57 (with the fix) | 1034 | 0 |

The route-change probe now says so itself if it meets a bare page for any reason: where its first link read finds none,
the page holds 0 tab stops and the load held some, it presses no link key, and `observed.routeChange` says `asked: false`
with both numbers. No capture has met this since 0.30.12, so it is held by `src/heading-from-top.test.ts` only.

## Older captures

A capture of any page whose Tab walk ended `left-page`, taken before 0.30.12, may hold readings of an empty page. Look in
`diagnostics` for a `browseBufferRefreshed` mark with `refreshed: false` after the `focusOrder` mark. Protocol 54 keeps
such a capture from being read as one of today's. Nothing was captured again for this.

## The box afterwards

Put back the same day. A deploy without `--trial` returned `a11y-worker-7` to worker code `e0750baae1d7c498` and core
`2a28350620173137039f80cdb2a3bda012704d5a` and cleared its trial record. `fleet:status` then showed all 10 boxes that
answered on the manifest, with no trial. A smoke run of 18100 and 18114 on the box (`fj-20261224T214830Z-0838ec`) was
done, both with status 200, no error, that worker code and structure found.

Our NVDA was taken off with `own-nvda.yml -e own_nvda_state=absent`. The first two runs failed with access denied on
`IAccessible2proxy.dll`, while the trial worker was still up; the run after the put-back deploy removed it. Why the file
was held was not looked at.
