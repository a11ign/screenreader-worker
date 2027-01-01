The measurement of step 1's fix on a fleet box, written down. Step 2 of 2 of [A11-1220](https://linear.app/a11ign/issue/A11-1220/guidepups-tab-walk-on-page-18662-goes-round-a-few-stops-in-some).

All 4 captures of page 18662 made on 0.46.3 reloaded before the walk, confirmed their start and walked 150 distinct stops from the top. In each, the first try landed in the middle of the page. **Why the first cursor key does not take the reader to the top is not found**; the fix does not depend on knowing it.

## What changed

- `docs/walk-start-after-reload-a11-1220.md`: the earlier records, the Chromium check, every capture of this run with its job ID, and what the tries show.

## Verification

- Box `a11y-worker-8` on a trial of 0.46.3. Smoke `fj-20270101T025220Z-32f7fb`: both `done`, `CORRECTNESS: ok` (whole output in the report). Box put back and read back on the manifest; no lease held.
- 18662, guidepup: `fj-20270101T025226Z-34fe1c`, `fj-20270101T025239Z-3e087e`, `fj-20270101T025253Z-36660e`, `fj-20270101T025307Z-36c45a`. All pass.
- Fixture: 3 guidepup and 2 own-reader captures, all pass. **Unchecked by them:** the fixture does not reproduce the bad start, so they show only that the confirmation accepts a good one.
- `layout-check`, build, lint, typecheck and `pnpm test` (3416 tests in 314 files, 13 skipped) pass locally.
- No review agent or Clean Code pass: the diff holds no code.

## Decisions made without a person

From the plan (written by an unattended run):
- Technical: it still happens (job `fj-20261230T181137Z-02dd04`, 150 stops, 10 distinct).
- Technical: the worker causes the wrong start and the page's dialog then keeps the walk.
- Technical: NVDA's remembered cursor is named as the likely cause only; the report says what this run showed, which does not prove or rule it out.
- Technical: the fix is in the walk's start, in `screenreader-worker`.
- Technical: an unconfirmable start fails `focusOrder` alone.
- Technical: two steps, because the box check needs a published release.
- Technical: no ADR.

Made in this run:
- Technical: six jobs of one capture each for 18662, because the passes of one job may not share a box, and so the stop rule could cancel the rest. Two were cancelled; the fourth was already on the box and was kept.
- Technical: the fixture was captured in full although 18662 had already passed.
- Technical: the one-box smoke in `CLAUDE.md` was run first.
- Technical: the trial branch `trial/a11-1220-worker-0.46.3` in `a11ign/a11ign` is left in place, as earlier trial branches are; it holds the core commit the box ran.

## Break check

break-check: no fault to try in what changed since origin/main, so nothing was run.

## Found on the path

Nothing new in this step. Step 1 filed its two through found-on-path.json.

## Scope

Outside-Region: .acceptance/admin~a11-1220-guidepups-tab-walk-on-page-18662-goes-round-a.md — the acceptance block

no-release: a report under docs/; the code shipped with step 1

Acceptance:

```bash
grep -q 'fj-20270101T025226Z-34fe1c' docs/walk-start-after-reload-a11-1220.md
grep -q 'fj-20270101T025239Z-3e087e' docs/walk-start-after-reload-a11-1220.md
grep -q 'fj-20270101T025253Z-36660e' docs/walk-start-after-reload-a11-1220.md
grep -q 'fj-20270101T025307Z-36c45a' docs/walk-start-after-reload-a11-1220.md
pnpm exec rstest run walk-start
```

## After merge: how and by whom

None — the ticket has no After-merge line.

Closes A11-1220

Worked against the ticket as updated 2027-01-01T01:38:24.819Z

🤖 Generated with [Claude Code](https://claude.com/claude-code)
