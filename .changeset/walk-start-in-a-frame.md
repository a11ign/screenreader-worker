---
"@a11ign/screenreader-worker": patch
---

The Tab walk follows the focus into every frame, so a walk after a reload whose first stop is in a cross-origin frame, or in
a frame inside a closed shadow root, confirms its start instead of failing `focusOrder` (A11-1275). Capture protocol 77.
