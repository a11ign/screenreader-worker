---
"@a11ign/screenreader-worker": patch
---

A modal dialog open as the capture begins is no longer closed by the worker's own Escape presses before the page is read (A11-820). The first anchor's Escape closed a `showModal()` dialog, so the transcript, sweeps and Tab walk described the page behind it. The anchors, the browse-mode check, the sweeps, the Tab walk and the probes now hold the press while that dialog is open and focus reads `clear`, and mark `escapeHeld` (`{ where, dialog, held }`). The recovery anchors of a one-phrase or slow-loading page are not yet held. `CAPTURE_PROTOCOL_VERSION` is 42.
