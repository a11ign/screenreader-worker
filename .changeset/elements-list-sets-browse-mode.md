---
"@a11ign/screenreader-worker": patch
---

The Elements List cross-check now sets browse mode before it opens the list (A11-747), so a focus-order walk that ended on an editable no longer leaves NVDA+F7 to run in focus mode when the dialog, arrow and typing probes are off. No `CAPTURE_PROTOCOL_VERSION` change.
