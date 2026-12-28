# A11-1049, step 1: the two-signal wait after a press, opt-in

`pressEnd: "signals"` ends the wait after a press when the browser is done (no navigation, loaded, no change for 500 ms) and
NVDA has answered two markers, and reads every utterance of the press. A 15 s guard is recorded and never read as silence.
`pressEndCheckMs` measures what came after. Without the fields the wait and the recorded values are as before.
The design is `docs/end-of-speech-a11-1049.md`.

Not proven here: the real NVDA. Step 2 tries the release on the fleet. `page-after-press-chromium.test.ts` skips where
there is no Chromium.

Acceptance:
```bash
pnpm exec tsc --noEmit
pnpm exec rstest run src/end-of-speech src/page-after-press src/press-end-request src/own-nvda/session
```
