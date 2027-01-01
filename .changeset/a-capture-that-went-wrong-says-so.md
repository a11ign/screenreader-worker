---
"@a11ign/screenreader-worker": minor
---

A capture that went wrong says so (A11-1244). Capture protocol 70.

- `focusContext` no longer records the browser's own control as the page's.
- A renderer crash on the reload is named, not "the document did not hold the keyboard".
- The structure self-check fails an empty capture of a page an `aria-modal` dialog seals, as it does a native modal's.
- The line read asks NVDA whether repeated lines are the bottom, and ends `repeatUnconfirmed` where it gets no answer.
- The `sealedModal` mark says whether the page was still sealed after the entry (`sealedAfter`).
- Tab stops in open shadow roots are counted.
