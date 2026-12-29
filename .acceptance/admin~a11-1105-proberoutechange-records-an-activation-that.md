# A timed-out link press is recorded as not measured (A11-1105, step 3 of 4)

- A press on the followed link, or a read after it, that times out or throws records `announced: null` with why, for both readers. Titles, headings and `nextFocusAfter` are kept.
- A silent page is still `""`.
- Wherever `announced` is `null`, `observed.routeChange.failed` is set. Capture protocol 67.
- No speech claim: no wait, key or limit changes. The box run is step 4.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/held-activation-bound src/press-end-request src/walk-errors src/frozen-page.test src/dialog-watch-wiring
```
