---
"@a11ign/screenreader-worker": minor
---

Each capture starts clean and reads a calmed page (A11-667). The browser is launched fresh for every capture and the durable profile's page-state stores (history, visited links, cookies, storage, cache, session files) are deleted first, so a second pass no longer reads links as `visited`; `A11Y_REUSE_BROWSER` now defaults to off (`reuseBrowser: true` still opts in). Edge launches with `--force-prefers-reduced-motion` and `--disable-smooth-scrolling`, the page's CSS animations are paused and its transitions stopped once it settles and again before the Tab walk, and the walk waits for scrolling to settle (stable for 100 ms, at most 1 s) after each Tab before NVDA is asked. New marks: `browserStateCleared`, `pageCalmed`, and `scrollSettle` on `focusOrder`.

A capture whose page cannot be calmed fails with `page-not-calmed`. A capture whose page-state stores cannot be deleted fails with `browser-state-not-cleared` rather than launching with history.

`CAPTURE_PROTOCOL_VERSION` moves from 26 to 27. Captures cached at 26 are not reused.
