# A11-933, step 1: a silent Enter or Tab waits for its speech, and the heading probe says where it started

In our own NVDA backend a Tab, Enter or Space that saw its browser event and an empty speech queue, but heard nothing,
now waits for a first phrase until 500 ms after `scriptDone`. For both backends the route-change probe marks
`headingFromTop`: what the anchor read, what `h` said, and the page's own first link.

Acceptance:

```bash
pnpm exec rstest run src/own-nvda/session.test.ts src/heading-from-top.test.ts
```
