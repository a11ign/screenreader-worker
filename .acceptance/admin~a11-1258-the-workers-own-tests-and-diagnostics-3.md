# Step 4 of 4 of A11-1258: `ownTreeRecording` on one box

The record only: no code changes. The captures hold page text and stay on the agents host, so what a reviewer can run is
the reader's test and a check that the record names the jobs and the node.

Acceptance:

```bash
npx rstest run scripts/last-line-nodes.test.ts
grep -q fj-20270102T153744Z-0eec3a docs/worker-small-parts-a11-1258.md
grep -q fj-20270102T153751Z-02a39b docs/worker-small-parts-a11-1258.md
grep -q 'child 4 of 4 of the document' docs/worker-small-parts-a11-1258.md
```
