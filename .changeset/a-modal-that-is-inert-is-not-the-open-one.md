---
"@a11ign/screenreader-worker": patch
---

An `aria-modal` element that is itself inert (a closed off-canvas drawer, say) is no longer read as the open modal dialog, so it does not hide the live one after it from `dialogAtStart`, the census's `openDialog` and `behindModal` (A11-819). Also in this release, not yet used by a capture: the entry that puts focus inside a modal that seals the page.
