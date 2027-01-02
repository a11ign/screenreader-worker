Step 2 of A11-1245: `docs/waits-and-marks-a11-1245.md` gains the figures read from one box on worker 0.56.0 (the release gate, the worker's memory, the 18685 timeline window and 18170's Escape count). No source changes.

Acceptance:

```bash
grep -n -F 'CORRECTNESS: ok' docs/waits-and-marks-a11-1245.md
grep -n -F '| 18170 | not in that set | 15 (7.3 s)' docs/waits-and-marks-a11-1245.md
grep -n -F 'Read from the box' docs/waits-and-marks-a11-1245.md
grep -n -F 'fj-20270102T160733Z-0019a9' docs/waits-and-marks-a11-1245.md
```
