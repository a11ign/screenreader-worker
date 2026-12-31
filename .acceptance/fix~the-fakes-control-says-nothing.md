# A test's stand-in for NVDA says nothing to the bare Control

In `session.test.ts`, "is the step's utterances and what was late after it": the stand-in answers the bare Control that goes before an activation with silence, so the words of the test come from the Enter alone.

Acceptance:

```bash
npx rstest run src/own-nvda/session.test.ts
```
