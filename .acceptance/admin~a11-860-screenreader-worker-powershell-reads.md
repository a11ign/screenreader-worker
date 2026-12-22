Records the one-box smoke (A11-707) of `@a11ign/screenreader-worker@0.26.8`, which holds the UTF-8 PowerShell helper of A11-860 step 1. Documentation only.

The smoke ran on a real box before this file was written; its records live on the control plane (`fleet job fetch fj-20261222T174619Z-0e0458 --to <dir>`). The block below checks that the document records what the plan asks for.

Acceptance:

```bash
bash -c 'set -euo pipefail; f=docs/powershell-utf8-a11-860.md; for s in fj-20261222T174619Z-0e0458 a11y-worker-6 0.26.8 "CORRECTNESS: ok" "withStructure            2" "It does not show the encoding fix"; do grep -qF -- "$s" "$f"; done; test "$(grep -cF "Microsoft Windows 11 Pro 10.0.26300" "$f")" -eq 3'
# the released version holds step 1's fix
git merge-base --is-ancestor 9f2a6d8 v0.26.8
```
