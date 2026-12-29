Step 1 of A11-1133. Our NVDA's phrase log takes for a key what NVDA says before the next key, however late, and a press
that cannot be settled is not measured. `docs/late-speech-a11-1133.md` holds the rule, the cause on 18182 and the count
over the kept captures. The add-on in the tests is a fake; the proof on a box is step 2.

Acceptance:

```bash
pnpm exec rstest run src/press-answer.test.ts
pnpm exec rstest run src/own-nvda/late-answer.test.ts
pnpm exec rstest run src/own-nvda/session.test.ts src/own-nvda/client.test.ts src/own-nvda/activation-replay.test.ts src/press-end-request.test.ts
```
