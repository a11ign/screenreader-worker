The Tab walk's word fallback (used when no exact element identity can be read) now ends a lap when the returning stop
has the first stop's control name, though its state words differ (crates.io: `required, parser` then `required, selected
parser`), and it also runs when only the first stop had no identity. A fallback-ended walk records its first lap only.
`CAPTURE_PROTOCOL_VERSION` moves to 28. NVDA and Edge on the fleet are unchecked here; the fix is a pure function tested
on phrases copied from round two's records.

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm exec rstest run src/focus-order-cycle.test.ts src/tab-walk.test.ts src/focus-walk-document.test.ts
pnpm run lint
pnpm run typecheck
```
