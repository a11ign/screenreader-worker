Closes A11-790

This adds `docs/guidepup-speech-witness-a11-790.md`: the verdict, the per-page table, examples, the DEBUG effect and the Foresay misses for the eight pages. Docs only.

Acceptance:

```bash
f=docs/guidepup-speech-witness-a11-790.md
# a row for each of the eight ports
for p in 18135 18103 18117 18118 18182 18174 18501 18181; do grep -q "^| $p " "$f"; done
# the verdict line
grep -q 'guidepup matches NVDA within' "$f"
# no IP address
! grep -Eq '[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}' "$f"
# only the note and this file changed
git diff --name-only origin/main...HEAD | awk '$0 !~ /^(\.acceptance\/|docs\/guidepup-speech-witness-a11-790\.md$)/ { bad = 1 } END { exit bad }'
```
