---
"@a11ign/screenreader-worker": patch
---

A capture request can ask for `screenReaderBackend: "own"`: our own build of NVDA, driven through its add-on's protocol 2. A key's step ends on NVDA's marker or on the browser events behind it, not on a timer alone. guidepup stays the default, and a capture's environment says which ran (A11-814).
