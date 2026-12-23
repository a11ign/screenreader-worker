---
"@a11ign/screenreader-worker": patch
---

The page census counts the headings and links the browser's accessibility tree holds: a `display: contents` one (and one in `<canvas>` fallback content) is now counted, and a `visibility: hidden` or `collapse` one is not. Tab stops leave out both, and `opacity: 0` is still counted. Capture protocol 48.
