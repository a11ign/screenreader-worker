# The tree recorded whole on real pages, and what recording changes

Step 3 of 3 of A11-1296. `docs/tree-recording-a11-1296.md` holds the completeness table and the on/off comparison, in counts
only, and the README says that recording changes what a capture reads. The measurement itself can not be re-run by a reviewer:
its captures hold page text and stay on the agents host.

Acceptance:

```bash
test -f docs/tree-recording-a11-1296.md
grep -q 'tree-recording-a11-1296.md' README.md
grep -q 'stays off for figures' docs/tree-recording-a11-1296.md README.md
```
