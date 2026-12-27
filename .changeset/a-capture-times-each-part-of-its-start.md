---
"@a11ign/screenreader-worker": minor
---

A capture marks each part of its start (NVDA quit, gone, start asked, answering; browser close, answering; the gap
since the last answer), and a request with `timeStart: true` adds NVDA's own start-up stages from its debug log, for
measuring only. The worker's own waits are replaced by signals: the browser is closed with `Browser.close` and its
process's exit, a clean start no longer asks PowerShell for processes it saw exit, and a second NVDA start waits only
until the failed one has gone (A11-1046, step 1). What a capture reads is unchanged.
