---
"@a11ign/screenreader-worker": patch
---

A Tab-walk stop NVDA does not answer within the read's 6 s is recorded as unread, with its reason, and the walk goes on, instead of failing the whole capture with `reportFocus timed out after 6000ms` (A11-726, dev page 18116). `focusOrder` always carries `unread` (each `{ after, identity, reason }`) and `unreadCount`; an unread stop is never a phrase, and three in a row end the walk with the new stop `unanswered` (a walk with stops that ends so is `truncated`). `startedFrom` is read the same way (`startedFromUnread`). A page whose own blocked navigation cancelled its load event (dev page 18149, answered 204 by the frozen-page guard) now opens once its frame has stopped loading with a `complete` document at the requested URL; `pageLoaded` and `browserReused` carry `loadedBy` (`load-event` or `stopped-complete`). No `CAPTURE_PROTOCOL_VERSION` change: the new fields are additive.
