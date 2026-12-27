# A11-1038, step 2: four held guidepup captures of 18114 with the longer bound

Adds the four rows to the reading of the saved captures. No code changes. The command fails unless the document holds
exactly four held 0.30.28 rows, two empty and two "Loading page".

Acceptance:

```bash
node -e 'const r=require("fs").readFileSync("docs/held-activation-bound-a11-1038.md","utf8").split("\n").filter(l=>l.includes("| 0.30.28 | held |"));process.exit(r.length===4&&r.filter(l=>l.includes("(empty)")).length===2&&r.filter(l=>l.includes("Loading page")).length===2?0:1)'
```
