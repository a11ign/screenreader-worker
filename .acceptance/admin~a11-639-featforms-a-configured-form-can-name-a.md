A `formState` can name `open:`, a button that shows the form. The configured pass presses it once before it looks for
the fields, so a field behind a closed disclosure can be filled. This proves the walk, the verdict, the record and the
whole configured pass against a fake screen reader and a fake page: no capture is run on NVDA here.

Acceptance:

```bash
pnpm install --frozen-lockfile
# the press and its record, the whole pass on a form behind a disclosure, and the sweep still pressing nothing (A11-639)
pnpm exec rstest run src/configured-form-opens-first.test.ts src/configured-form-fills-behind-a-disclosure.test.ts src/configured-form-presses-nothing-in-the-sweep.test.ts src/activation-gates.test.ts src/disclosure-restore.test.ts
pnpm run typecheck
pnpm run lint
# the whole suite is the `gate` check's `checks` job
```
