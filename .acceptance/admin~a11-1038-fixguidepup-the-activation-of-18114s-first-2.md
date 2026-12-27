# A11-1038, step 2: four held guidepup captures of 18114 with the longer bound

Adds the four rows to the reading of the saved captures. No code changes.

Acceptance:

```bash
test "$(grep -c '| 0.30.28 | held |' docs/held-activation-bound-a11-1038.md)" -eq 4
```
