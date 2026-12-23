---
"@a11ign/screenreader-worker": patch
---

Edge opens no "Restore pages" window over a capture (A11-910): a clean start records a clean exit in the profile, and
the launch passes `--hide-crash-restore-bubble` in place of a switch Edge no longer reads. A browser window that is not
the page's, at the start of a capture, now refuses it at once as `foreign-window`, naming the window; the worker does
not retake it. `CAPTURE_PROTOCOL_VERSION` moves from 50 to 51.
