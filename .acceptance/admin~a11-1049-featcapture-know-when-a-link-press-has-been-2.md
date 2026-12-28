# A11-1049, step 2: the fleet trial's figures

The released step 1 (`screenreader-worker` 0.36.0) was tried on a11y-worker-7: 48 captures, with the signals and with
today's wait. `docs/end-of-speech-a11-1049.md` holds the figures, how they were made, what they do not show, and what
switching production would take. Production is not switched.

Not checked by a command here: the captures themselves. They are fleet jobs `fj-20261228T103008Z-2c9c9a` to
`fj-20261228T103617Z-283dad`, label `A11-1049`.

Acceptance:
```bash
grep -q 'The pass line is met' docs/end-of-speech-a11-1049.md
grep -q '^## What switching production would take' docs/end-of-speech-a11-1049.md
test "$(grep -c 'Not yet measured' docs/end-of-speech-a11-1049.md)" = 0
```
