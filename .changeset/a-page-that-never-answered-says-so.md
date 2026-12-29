---
"@a11ign/screenreader-worker": patch
---

A page whose renderer crashes while it loads now fails at once with a new fault, `page-never-answered`, and is tried once more on a new browser and NVDA (A11-1120). So does a page that gives no reply after the 30 s load limit. Before, the capture went on for about 80 s and ended `page-not-calmed`, which was not retried.
