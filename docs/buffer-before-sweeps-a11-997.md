# A second NVDA+F5 before the first sweep (A11-997)

On 18120 and 18124 no capture confirmed that NVDA rebuilt its buffer, so A11-992's rule could not judge their records.

## Evidence

Read on 26 December 2026 from the raw records of fleet jobs `fj-20261226T093516Z-06fcb1` and `fj-20261226T095205Z-1addbe` (worker 0.30.7). No capture was made for this note.

| evidence | reading |
|---|---|
| `sealedModal.focused` before the key | `input` in all 8 captures of 18120 and 18124; `body` in all 16 of the other pages in A11-992's jobs |
| the first `bufferReady` | `refreshed: false`, `sawLoading: false`, `waitedMs` 0 to 2 in all 8 |
| `browseModeCheck` at `beforeFirstSweep` | focus is still in the `input` in all 8; the worker then blurs it and presses Escape |
| later refreshes in the same captures, after browse mode is restored | `refreshed: true` for all 3 in each of the 8 |
| older protocol 52 captures of the two pages (24 December) | none of 15 confirms the first refresh |
| the worker's own notes (`capture-setup.ts`, `browse-mode-proof.ts`) | in focus mode NVDA has no script for the key, and the browser gets F5 |

**Likely cause:** these pages put the focus in their search field on load, so NVDA is in focus mode when the worker presses
NVDA+F5, and Edge gets the key instead.

- **Did the key reach NVDA?** Likely not as a refresh. That NVDA was in focus mode is inferred from the page's focus: guidepup cannot say its mode.
- **Was the document replaced?** Not known. Worker 0.30.7 has no `documentReplaced` mark.
- **Is only the confirmation missing?** Not likely on these two pages. Not known for other pages that missed once with the focus on `body`: guidepup logs only the first phrase within 500 ms.

An idle box does not explain it: the page had the focus in its `input`, and a second try on other boxes failed the same way.

## The rule

The first NVDA+F5 is as it was (A11-903). After the read-through, before the first sweep, the key is pressed again when the
first was not confirmed: `refreshed` is not true, `documentReplaced` is not `false`, or the key was skipped or failed.

- It is pressed only with browse mode established, no Escape held for a start dialog, and our NVDA not saying focus mode.
  The same holds after a focus restore. guidepup cannot say its mode.
- More than the first phrase of the answer is heard, and only speech said after the key counts. guidepup logs nothing
  between two of its actions, so a phrase said there is lost.
- Its mark is `browseBufferRefreshed` with `where: "beforeFirstSweep"`, the last buffer mark before the first sweep.
- A replaced document is waited for, its listeners are installed again, and it is not a confirmed rebuild.
- An unconfirmed second refresh does not fail the capture.

The code is [`refresh-before-sweeps.ts`](../src/refresh-before-sweeps.ts). The capture protocol is 57.

## Not shown

No real NVDA has run this. Whether it confirms a rebuild on 18120 and 18124 is for the captures that need the release.
