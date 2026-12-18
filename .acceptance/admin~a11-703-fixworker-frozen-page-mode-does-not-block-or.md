Frozen-page mode guards every target, counts every block, and keeps the top window on the frozen page (A11-703).

Acceptance:
```bash
npx rstest run src/frozen-page
node scripts/frozen-guard-check.mjs --expect-blocked http://192.168.1.108:18150/ http://192.168.1.108:18149/
```

Pass: 19 tests; the script prints `"ok":true` for both pages (18150: no error-page frame, blockedCount 2; 18149: ends on 192.168.1.108:18149, one top navigation blocked).
