---
"@a11ign/screenreader-worker": patch
---

A held page's clock (`frozenPage.holdTimers`, experimental) now stands while the page is loading something it can act on:
for up to 10 s a load and 10 s in all for one preparation or input. A page therefore acts on a load at the same page time
on every load. The `timersHeld` mark gains `loads` (`waitedMs`, `givenUp`, `endless`), and a key call of a held capture is
given at least 37 s (was 17 s). **Held captures made before and after this change are not to be compared.** Nothing
changes without `holdTimers`.
