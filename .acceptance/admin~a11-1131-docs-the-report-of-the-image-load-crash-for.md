# A11-1131: the Chromium load crash is known and fixed, so no report is written

`docs/page-never-answered-a11-1120.md` names the Chromium issue, the fix and the first versions that hold it. No report and
no crash page: the ticket says to stop when the issue is known. No code changes, and no network is needed below.

Acceptance:

```bash
D=docs/page-never-answered-a11-1120.md
grep -F 'issues.chromium.org/issues/597138692' "$D"
grep -F '162.0.8223.0' "$D"
grep -F '161.0.8219.15' "$D"
grep -F '160.0.8195.82' "$D"
test ! -e docs/chromium-report-a11-1120.md
```
