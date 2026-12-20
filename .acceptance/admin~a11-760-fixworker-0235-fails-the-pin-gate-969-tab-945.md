Refs A11-760

Step 1 of 3 (screenreader-worker): the end-of-capture error-page check (A11-750) runs right before the route probe instead of after every probe, so the route probe's own 404 or blocked navigation no longer refuses a capture; `focusReveal` is skipped (`skipped: "dialogAtStart"`) on a capture that began with a modal open, decided before its deadline, so two passes of one build walk the same page.

Acceptance:

```bash
set -e
pnpm install --frozen-lockfile
pnpm exec rstest run src/ended-on-error-page src/ended-on-error-page-is-wired src/pre-walk-dialog-state src/pre-walk-probes-hold src/focus-reveal-held-for-dialog-at-start
pnpm run typecheck
pnpm run lint
test -f docs/gate-0-23-5-a11-760.md
```
