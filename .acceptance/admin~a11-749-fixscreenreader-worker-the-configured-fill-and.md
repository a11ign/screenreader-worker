The configured form's fill, `open:` and `submit:` walks no longer end on the first repeated announcement (they end on "no next form field", silence, or 25 identical announcements in a row), and the `submit:` walk presses a button of the submit's name before a text box of it. Verified against a fake NVDA only; no real-NVDA claim. Capture protocol 34 -> 35.

Acceptance:

```bash
bash -c 'set -euo pipefail; pnpm install --frozen-lockfile >/dev/null; pnpm exec rstest run src/form-walk-end.test.ts src/configured-form-walks-past-repeats.test.ts src/configured-form-opens-first.test.ts src/configured-form-fills-behind-a-disclosure.test.ts src/dialog-watch-wiring.test.ts'
```
