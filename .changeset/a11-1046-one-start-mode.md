---
"@a11ign/screenreader-worker": patch
---

The trial request field `cleanStartMode` is removed (A11-1046). The trial chose `both-ahead` for both screen readers, which was already
the default, so a request without the field is unchanged; a request that sends it is accepted and the field does nothing.
