`docs/budget-sweeps-a11-804.md` records, in counts only, which records the old walk after a `budget` stop affected (by fleet job), why the capture protocol rose to 39, and the check of release 0.23.14 on two boxes, including the one link it did not record (18706's first).

Acceptance:

```bash
bash -c 'set -euo pipefail; f=docs/budget-sweeps-a11-804.md; grep -q "| \*\*total\*\* | | | | 584 | 431 | 214 | 119 | 423 | 70 |" $f; grep -q "first link is not recorded" $f; grep -q "fj-20261221T201448Z-280e59" $f; grep -q "fj-20261221T201126Z-1ced5e" $f'
```
