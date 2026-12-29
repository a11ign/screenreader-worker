Step 2 of A11-1130. The release takes our NVDA's add-on build 52580393905, whose keys carry their physical key, and
`docs/physical-key-a11-1130.md` records what one box saw of it: a page reads the same `code` under our reader as a keyboard
gives, and 18633's eight "off screen" stops agree with guidepup's. The captures themselves need a box, so they are recorded
with their job ids; the block below checks the build's entry, what the recording page writes down of a key (in Chromium) and its server.

Acceptance:

```bash
pnpm exec rstest run src/own-nvda-build.test.ts
pnpm exec rstest run src/fixtures/physical-key/keys-page.test.ts
bash -c 'set -euo pipefail; d=$(mktemp -d); node src/fixtures/physical-key/serve.ts 18799 "$d" & s=$!; trap "kill $s; rm -rf \"${d:?}\"" EXIT; curl -sf --retry 20 --retry-connrefused --retry-delay 1 "http://127.0.0.1:18799/physical-key/keys.html?run=own" | grep -q "<title>"; curl -sf -X POST --data "{\"code\":\"Tab\"}" "http://127.0.0.1:18799/keys?run=own"; grep -qx "{\"code\":\"Tab\"}" "$d/own.jsonl"; curl -sf http://127.0.0.1:18799/focus-place/keyed-slider.html | grep -q "event.code"'
```
