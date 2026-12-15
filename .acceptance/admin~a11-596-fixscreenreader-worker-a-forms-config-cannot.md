A capture with a configured form presses nothing during the sweep, so it cannot open a disclosure and close it again
before the configured pass looks for its fields. One line in `capture-probes.ts` does that, and no test held it. This
change adds the test and changes no behaviour. It reads the source: no capture is run on a screen reader.

Acceptance:

```bash
pnpm install --frozen-lockfile
# the guard comes first, the sweep is handed it unwrapped, and no probe or fill has a second way in
pnpm exec rstest run src/configured-form-presses-nothing-in-the-sweep.test.ts
pnpm run typecheck
pnpm run lint
# the whole suite is the `gate` check's `checks` job
```
