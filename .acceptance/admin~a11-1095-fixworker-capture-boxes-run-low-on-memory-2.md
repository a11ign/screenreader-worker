# A11-1095, step 3: two boxes were measured, and no memory is lost from capture to capture

`docs/box-memory-a11-1095.md` holds the figures. No code changes. The block below reads the own-reader job's fetched
records, which are on the agents host, and fails unless free memory after the 60th capture is within 10% of after the 5th.

Acceptance:

```bash
node scripts/box-memory-report.ts "$HOME/.local/share/a11ign/fleet-records/a11-1095/jobs/fj-20261228T222907Z-39ed05" | grep -F "free after the 60th is 3320 MB against 3238 MB after the 5th, +2.5%: within 10%"
```
