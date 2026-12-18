---
"@a11ign/screenreader-worker": patch
---

A capture whose first read is a console, the taskbar or the desktop fails as `screen-reader-mute` (the worker retakes it once) whatever the length of the transcript, instead of recording the console as the page. The published launcher minimises its own console window before serving, and the `taskkill` calls the worker spawns run hidden.
