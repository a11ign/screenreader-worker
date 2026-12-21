---
"@a11ign/screenreader-worker": patch
---

After a `budget` stop, a heading, graphic or link sweep's forward walk now starts at the page's top, as after `cap`, instead of re-reading the rows the backward walk had just read (A11-804). A walk from the top stops where it meets the backward walk (`nextStop: "met"`), decided from a run of announcements in exact reverse order and the page's census count, never from one matching name; when unsure it keeps the rows and marks them. The `sweep` mark carries `meeting` (`met`, `run`, `rowsRemoved`, `maybeRepeated`) on a walk from the top. Form-field sweeps keep the walk from where they stopped. The most steps a sweep may take does not rise. `CAPTURE_PROTOCOL_VERSION` 38 to 39: a 38 record after `budget` is a walk from here and must not be read as a 39 one.
