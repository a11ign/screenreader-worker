# Where does the first Tab after the walk's focus reset land, under NVDA? (A11-746)

**Verdict: it lands on the first control (`Alpha`).** Both counted captures, one per box, started with focus on a mid-page control (`Charlie`), and the walk's first `focusOrder` entry named `Alpha`. The reset needed no fix in the walk. Chromium's half is proved separately by `src/focus-reset-mid-page-cdp.test.ts` (no screen reader).

## The capture

- Fixture: `src/fixtures/focus-reset-mid-page/nvda-mid-page.html`: five buttons `Alpha` to `Echo` with a paragraph before each, and a load script that calls `focus()` on `Charlie`. Served from the agents host's LAN address on port 8746 for the job, then stopped.
- Job `fj-20261220T001601Z-17b2db` (label A11-746), `fleet capture submit --boxes 2 --passes 2`, default body (`probeFocus`, `probeFocusContext`, `probeFocusReveal`), no trial. State `done`, both captures `status: done`.
- Manifest pins: worker `0.15.0` (as `manifest.json` `pins.pins.worker` prints it; the plan expected `0.22.13`, so the worker version is as the manifest says, not as the plan assumed), capture protocol 32, worker code `2d23761c8586acb1` on both boxes.

| Box | Windows | Edge | NVDA | Worker code | Pass |
|---|---|---|---|---|---|
| a11y-worker-11 | 26300.9711 | 156.0.4314.42 | 2026.1.1 | 2d23761c8586acb1 | 1 |
| a11y-worker-12 | 26300.9711 | 156.0.4314.42 | 2026.1.1 | 2d23761c8586acb1 | 2 |

The manifest's `agreement` lists two differences between the boxes (`provisionRevision`, `displayMode` 1024x768 vs 1920x1080). Neither bears on the reading.

## Each capture

Fields are quoted from the capture's `diagnostics` `focusOrder` / `focusContext` / `focusReveal` events and its `interaction.focusOrder`. Both captures read the same:

- `startedFrom`: `"Charlie, button, focused"` (so it counts: the walk began mid-page).
- `focusReset`: `{ applied: true, logSuppressed: true, why: "a control held focus from an earlier probe and was blurred; the resulting focusout was kept out of the focus-event log" }`.
- `startCheck`: `{ inPage: true, retried: false }`. `heldAtWalk`: `"button #c Charlie"`.
- First three `focusOrder` entries: `"Alpha, button, focused"`, `"Bravo, button, focused"`, `"Charlie, button, focused"` (the list continues `Delta`, `Echo`; `cycled: true`, 5 stops).
- The focus-event log's first events are `focusin` on `c` (initial) then `focusin` on `a`.

## Limits of this reading

- Two captures on one Windows/Edge/NVDA build, one page. It answers "does the first Tab land on the top from a mid-page start" for this build, not for every page.
- The check on the base is the Chromium test, not an NVDA capture: this run did not capture NVDA with the anchor step removed, so the NVDA result shows the reset works, not that NVDA would have failed without it.
- `focusReveal` for the same page reports `revealed: null`, `tabs: 8`, `revealedAt: -1`, with `why` "a control held focus from an earlier probe, so the baseline was not the untouched document". That is the existing honest "baseline unknown" mark, not a walk start failure.
- No capture record is committed. The quoted fields are the evidence.
