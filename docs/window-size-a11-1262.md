# The window has its last size before the page is opened (A11-1262)

## What gave a page several sizes

Job `fj-20270101T135743Z-3a53db` (worker 0.46.0, a11y-worker-9 and -16), page times in ms:

| Size | Pass 1 | Pass 2 | Cause |
|---|---|---|---|
| 1896x954 | start 275, load 277 | start 46, load 49 | The window as launched, not maximised |
| 1896x988 | 299 | 66 | The navigation itself: 34 px of browser UI goes away when the window leaves `about:blank` |
| 1912x946 | 1607 | not seen | The maximising (`windowsActivate`) |
| 1912x948 | 1627 | 1968 | The same, at rest |

There are two causes, and mending one leaves a `resize` on the page. That the 34 px is the favourites bar of a new tab is not
proven, and the code does not depend on it: it waits for the size the holding page comes to rest at.

## What the worker does

As soon as the browser offers a page, before the dialog watch, the frozen guard, the recorder and the page (`capture-window.ts`):

1. Maximise the window (`Browser.setWindowBounds`) and read its state back.
2. Navigate to the holding page, `data:text/html,`: it asks no server for anything and has no host for the frozen mode to block.
3. Wait until the holding page has had no `resize` for 200 ms. 2 s is the last guard, and reaching it is recorded.
4. Mark `windowSized`. A window that cannot be sized does not fail the capture: `ok: false` and `why` say so.

A prepared start does this ahead, so its capture only reads the window (`already: true`). One that did not see the window
come to rest leaves no such note, and the capture sizes it again, so the record says how that went. An address under test is opened once.
`focusBrowserWindow` is unchanged; its `SW_MAXIMIZE` stays as the guard for a window that was not sized.

## What the record says

- `windowSized`: `ok`, `innerWidth`, `innerHeight`, `windowState`, `beforeMaximising`, `afterMaximising`, `limitReached`, `already`, `tookMs`.
- `viewport`: as before, and still what `environment` holds.
- `viewportAtEnd`: the same three values after the last probe, with `same`: `true`, `false`, or `null` when either reading failed.
- `viewportChanged`: both sizes, `between` `"opening and start"` or `"start and end"`. Only when they differ.

Protocol 73. An older capture may hold a page opened at 1896x954 and resized two or three times, with a `viewport` mark of 1896x988.

## Checked, and not yet

- A real headless Chromium: the generated page (`src/fixtures/capture-window/size-log.html`) is requested once and hears no `resize`.
  A headless browser has no new-tab UI, so the 34 px is not reproduced there.
- Not checked: Edge on a box, NVDA's focus, the time a capture takes, and the release gate. They need the released version (step 2 of 2).
