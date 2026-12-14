---
"@a11ign/screenreader-worker": patch
---

A page with almost nothing to read is no longer refused as `screen-reader-mute` because NVDA says a symbol in its title out loud. "GOV.UK" is spoken as "GOV dot UK", and the wrong-window check looked for the exact title. It now looks for the title's words in order, up to 25 characters of them. A page title with no letters or digits is treated like an unreadable one: only shell windows are caught.
