---
"@a11ign/screenreader-worker": patch
---

A page that gives no reply after the 30 s load limit now fails at the load with a new fault, `page-never-answered`, and is tried once more on a new browser and NVDA (A11-1120). Before, the capture went on for about 80 s and ended `page-not-calmed`, which was not retried.
