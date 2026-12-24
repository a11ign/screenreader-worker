# A11-933: the heading probe records guidepup's heading again

0.30.9 recorded `headingBefore` and `headingAfter` as `""` for guidepup: `firstHeadingFromTop` kept the array
`spokenPhraseLog()` returned, which guidepup goes on appending to, and read its length after `h`. It now takes a copy.
The test's fake hands out its live array, as guidepup does, and fails without the fix.

Acceptance:

```bash
pnpm exec rstest run src/heading-from-top.test.ts
```
