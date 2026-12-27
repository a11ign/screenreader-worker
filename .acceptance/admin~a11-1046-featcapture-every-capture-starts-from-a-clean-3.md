# A11-1046, part of step 3 of 4: NVDA before Edge, and a page with a worker goes idle

NVDA starts before Edge in the capture and in the pair made ahead; `browser-ahead` is gone. The frozen guard no longer holds
a worker's script or a stream in flight. The trial of the three modes is recorded in `docs/clean-start-a11-1046.md`. The
new start order is not yet proved on a box.

Acceptance:

```bash
pnpm exec rstest run src/clean-start src/prepared-start src/start-timing-capture src/buffer-quiet src/frozen-page
pnpm run typecheck
```
