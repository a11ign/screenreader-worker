The report of the box measurement of the confirmed walk start, with the captures' job IDs and what they show of the cause (A11-1220, step 2 of 2).

Acceptance:

```bash
test "$(grep -oE 'fj-20270101T[0-9]{6}Z-[0-9a-f]{6}' docs/walk-start-after-reload-a11-1220.md | sort -u | wc -l)" -eq 10
```
