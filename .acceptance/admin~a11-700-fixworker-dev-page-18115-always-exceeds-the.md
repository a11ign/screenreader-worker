# A11-700: dev page 18115 no longer outgrows the renderer cap

The frozen prelude caps the live `setInterval`s of one callback (`src/page-memory-rule.ts`), and every watchdog tick adds a
`rendererMemory` mark. Page 18115 armed a new interval of its own function on every tick, so its timers doubled each
second and the renderer grew about 90 MB/s. See `docs/renderer-memory-a11-700.md`.

Acceptance:
```bash
pnpm exec rstest run src/page-memory-rule.test.ts src/renderer-watchdog.test.ts src/frozen-page.test.ts
```

A pass: every test passes. With the rule removed from the prelude, "the frozen prelude carries the rule" fails.
