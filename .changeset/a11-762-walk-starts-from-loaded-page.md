---
"@a11ign/screenreader-worker": patch
---

The Tab walk starts from the page as it loaded (A11-762). A capture marks `tabbableAtLoad` once the page has settled; when the page's tab-stop count at the walk's start differs, the page is loaded again, calmed, and given its focus-event listener and dialog watch back before the walk. `walkStartReload` (`atLoad`, `atWalk`, `afterReload`, `reloaded`, `error`) is marked and repeated on `focusOrder`. Captures whose counts match are unchanged. `CAPTURE_PROTOCOL_VERSION` 35 -> 36.
