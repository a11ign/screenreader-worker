---
"@a11ign/screenreader-worker": patch
---

Frozen-page mode no longer fails a capture because the one-pixel screenshot that nudges the browser to render a frame got no reply. On the fleet's Edge, page 18143 answered every `Runtime.evaluate` but never answered `Page.captureScreenshot`, so `prepare()` raised `page-unresponsive` after the dialog was already answered. The screenshot is now asked with a 3 s bound, given up on after the first miss (marked `frozenPageFrameMissed`), and never counts as an unanswered call. Any other unanswered call still fails the capture as `page-unresponsive`. A capture without `frozenPage` is unchanged. No `CAPTURE_PROTOCOL_VERSION` change.
