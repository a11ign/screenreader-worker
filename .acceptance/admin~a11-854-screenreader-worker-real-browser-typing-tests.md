# A11-854: the browse-mode guard's real-Chromium tests wait for the page and for each input report

`src/browse-mode-guard-cdp.test.ts` started reading before the page had loaded, and judged typed input after fixed sleeps,
so it failed on a loaded host. It now waits for the load event, fails when an evaluated script throws, and waits for each
input report before closing the typing window, navigating or asserting. Tests only; no production code changes.

The run must report 6 tests passed or failed with 1 skipped (the opt-in `LIVE` case). More skips mean there was no
Chromium, and the block fails.

Acceptance:

```bash
pnpm install --frozen-lockfile
out=$(pnpm exec rstest run src/browse-mode-guard-cdp.test.ts 2>&1); status=$?
echo "$out"
[ "$status" -eq 0 ] && echo "$out" | grep -q "6 tests in 1 file (1 skipped)"
```
