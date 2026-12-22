Step 3 of A11-819, the closing pass: the record of the one-box check of release 0.28.0 (capture protocol 47), which passed
on all four pages (job `fj-20261222T231231Z-2d27cd`). Documentation only.

Acceptance:

```bash
bash -c 'set -euo pipefail; f=docs/sealed-modal-a11-819.md; grep -q "fj-20261222T231231Z-2d27cd" "$f"; grep -q "All four pages passed" "$f"; ! grep -q "Still to check on a box" "$f"'
```
