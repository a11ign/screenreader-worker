Step 2 of A11-1133, the proof on one box of step 1's rule: documents only. `docs/late-speech-a11-1133.md` holds the jobs,
the seconds and the box time. The first command reads the box's records, which are on the agents host.

Acceptance:

```bash
node scripts/late-answers.ts ~/.local/share/a11ign/fleet-records/a11-1133/proof | grep -x none
pnpm exec rstest run src/press-answer.test.ts src/own-nvda/late-answer.test.ts
```
