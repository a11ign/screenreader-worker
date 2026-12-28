# A key of our reader waits until the page has caught up (A11-1091)

The rule, and the NVDA 2026.3.2 and Chromium sources it rests on, are stated at the head of
[`src/page-caught-up.ts`](../src/page-caught-up.ts). The page is watched by [`src/page-changes.ts`](../src/page-changes.ts),
and NVDA says where its next key reads through the add-on's `near` (`a11ign/nvda-speech-stream`, `docs/protocol.md`).

## What the pages do, seen before the rule was wired in

Plain headless Chromium at 1920x960 on the served development pages, no screen reader (2026-12-28). Not a speech claim.

| Page | Seen |
|---|---|
| 18141 (`/savings`) | The "FSCS Protected logo" images are not in the document before the section is scrolled to. After the scroll the watch reports a change there at once, and the third logo is 367 px wide. So the logo is put in by a script on scroll, as A11-1091 had inferred |
| 18133 | Read, scrolled to the end and reloaded: the focused link is at the top when `load` fires, and 24 ms later the old scroll position is restored (2278 px), which leaves the link at -2267 px, off screen. Nothing moves it back |
| 18182 | The same: the scroll position is restored just before `load` (5133 px), with the focused frame at -4769 px |

So on 18133 and 18182 the rule waits for the state the page settles in, which after that restore is still scrolled. Whether
guidepup's answer, 6 s after the reload, is the same is not known from these; step 3's captures say.

## What it costs a still page

One question of the page a key (an evaluate in an isolated world), and no question of NVDA. The one exception is the first
key in a document, which waits for the load: at least 500 ms. `near` is asked only where the page changed or NVDA's buffer
was updated since the last key, so a page whose text stands directly in `<body>` (where `near` answers with the whole
document's rectangle) pays nothing while it is still.

On the generated still page, 60 lines read over many screens, the keys waited at no step but the first and NVDA was asked nothing after it
(`src/page-caught-up-chromium.test.ts`, which prints the total time of its questions). The times on the boxes are step 3's.

## What it does not see

- A frame's own document and a closed shadow root. Where an element that may hold one touches the place the key reads, and
  NVDA's buffer was updated since the last key, the buffer's quiet is waited for.
- A change that starts later than the question before the key that reads it: the rule waits for what has begun.
- An element that was hidden or removed has no place left; a removal is placed at its neighbours.
