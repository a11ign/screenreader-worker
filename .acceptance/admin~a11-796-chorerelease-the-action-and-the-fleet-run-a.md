Closes A11-796

Adds `docs/configured-open-a11-796.md`: the record of fleet job `fj-20261221T153453Z-0d1ab7`, showing `formFill.open.pressed: true` on real NVDA on the worker the fleet runs now, with the pins read from main. A document only, no code.

Acceptance:

```bash
# the document names the job and carries the pressed readings
grep -q 'fj-20261221T153453Z-0d1ab7' docs/configured-open-a11-796.md
grep -q 'pressed: true' docs/configured-open-a11-796.md
# the pins on GitHub main are at or above 0.14.4 (needs gh)
gh api repos/a11ign/a11ign/contents/package.json --jq .content | base64 -d | grep -q '"@a11ign/screenreader-worker": "\^0\.\(1[4-9]\|[2-9][0-9]\)'
gh api repos/a11ign/control/contents/deploy-pins.json --jq .content | base64 -d | grep -A2 '"package": "@a11ign/screenreader-worker"' | grep -q '"version": "0\.\(1[4-9]\|[2-9][0-9]\)'
```
