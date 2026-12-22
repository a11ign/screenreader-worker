Refs A11-814

Step 8 of 13, first pass: the timed comparison's one-box smoke found that a capture by our NVDA logged what NVDA was asked to say ("U.S."), and guidepup's logs it as queued, after symbol processing ("U dot S."). The session now reads the add-on's `strings`. The add-on is a fake here; the matching add-on change is in `a11ign/nvda-speech-stream`.

Acceptance:

```bash
pnpm exec rstest src/own-nvda
pnpm run typecheck
pnpm exec eslint .
```
