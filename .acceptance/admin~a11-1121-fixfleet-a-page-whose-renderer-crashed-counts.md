# The note says what one box saw of the renderer crash

- `docs/page-never-answered-a11-1120.md` replaces "not seen on a box" with the result of the look on one box (A11-1121): the smoke, the loads per page and the job ids.
- The note holds no host address.
- `CLAUDE.md`'s smoke step gives `a11ign-gate-report` its flags in the `=` form: the space form exits 2 without reading anything.

Acceptance:

```bash
f=docs/page-never-answered-a11-1120.md
grep -q 'fj-20261229T151652Z-1521c3' "$f" && grep -q 'fj-20261229T150233Z-2f85aa' "$f" && grep -q '| 19272 | 6 | 2 | 4 | 4 | 1.6 s |' "$f" && ! grep -q 'was \*\*not\*\* seen on a box' "$f" && ! grep -qE '([0-9]{1,3}\.){3}[0-9]{1,3}:' "$f" &&
grep -qF 'a11ign-gate-report --dir=<dir>/<id> --baseline=' CLAUDE.md
```
