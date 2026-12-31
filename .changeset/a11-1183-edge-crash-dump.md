---
"@a11ign/screenreader-worker": patch
---

A crashed Edge now says which module ended it: before the profile is removed, the exception code, the faulting module, its version and the offset are read from Edge's own dump, into `earlierAttempts[].crash` and the box's `browser-crashed` entry. Every step of the keyboard's return after a Tab walk leaves a `keyboardReturnStep` mark, and a request field `walkReturnLoop`, for finding causes only, repeats the walk and that return alone (A11-1183).
