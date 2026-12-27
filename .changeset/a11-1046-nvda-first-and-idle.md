---
"@a11ign/screenreader-worker": patch
---

NVDA now starts before Edge, in the capture and in the pair made ahead, as it does for a person (A11-1046): an Edge that NVDA
found already running was read through UIA in 4 of 54 trial captures, with other lines and lists. The trial mode
`browser-ahead` is gone. A frozen-page capture of a page with a worker or a stream no longer waits the whole idle limit on
every load: the guard matches a worker script's end to its request, ignores `EventSource` streams, and does not wait again
for a request that outlasted a whole wait. `CAPTURE_PROTOCOL_VERSION` 58 -> 59.
