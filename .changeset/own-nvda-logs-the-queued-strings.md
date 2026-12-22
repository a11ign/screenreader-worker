---
"@a11ign/screenreader-worker": patch
---

A capture by our own NVDA logs each phrase as NVDA queued it, after its symbol processing ("U dot S."), as guidepup does. It logged what NVDA was asked to say ("U.S."), so the two backends' lists differed wherever a symbol was spoken. It needs a build of our NVDA whose add-on sends `strings`; an older one fails the capture.
