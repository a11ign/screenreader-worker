# Why media, a counter and the focus differ between the two readers on four pages (A11-1135)

- A generated page copies the four pages' own rules, and a Chromium test runs them with and without a bare Control.
- `docs/reader-keys-a11-1135.md` gives each cause, its source line, the box log that shows it, and the eight units.
- Nothing of the reader or the worker changes.

Acceptance:

```bash
pnpm exec tsc --noEmit && pnpm exec rstest run src/fixtures/reader-keys/page.test.ts && grep -q "fj-20261229T220223Z-08aed7" docs/reader-keys-a11-1135.md
```
