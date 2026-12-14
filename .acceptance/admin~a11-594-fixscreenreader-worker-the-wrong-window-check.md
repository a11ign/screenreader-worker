A page with almost nothing to read is no longer refused as `screen-reader-mute` because NVDA says a symbol in its title
out loud ("GOV.UK" is spoken as "GOV dot UK"). The wrong-window check now looks for the page title's words in order, up
to 25 characters of them. This proves the pure verdict only: no fleet capture was seen to hit the fault, and none is run
here.

Acceptance:

```bash
pnpm install --frozen-lockfile
# the spoken title names the page, another window is still a fault, and the other title check is unchanged
pnpm exec rstest run src/capture-pure.test.ts src/foreign-window.test.ts
pnpm run lint
pnpm run typecheck
# the whole suite is the `gate` check's `checks` job
```
