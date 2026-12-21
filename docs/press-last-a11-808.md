# A capture reads the whole page before it presses anything (A11-808)

## The decision

The form-field sweep pressed disclosures, submits and toggles as it walked past them, so the sweeps and the Tab walk
after it could read a page the worker had changed. On 13 of exam 5's 38 pages that evidence had to be set aside. From
capture protocol 40, every press runs in its own `press` step after all sweeps and the Tab walk, whichever of those
two goes first.

Considered:

- **A fresh load between the presses and the later readings.** As good for the evidence, but it needs a load inside the
  sweeps as well, on every page with something to press (27 of the 38).
- **The same order with better proof that a control closed.** Cheapest, but a menu that really stays open still spoils
  the readings, and the sweeps after the form fields are still read between presses.

Consequences:

- When a capture runs out of time, it loses presses rather than readings. `activationBudget.skipped` says how many.
  The one reading after the presses is the route change, and `observed.routeChange` says when it was not run.
- A press that leaves the site ends the presses. `leftSite.phase: "press"` says so; the fields not pressed are not
  counted in `activationBudget.skipped`, as before.
- The contents of a panel only a press opens are no longer in the structure lists or the Tab walk.
  `stateChanges[].after` still says what the press exposed.
- Captures from before and after this protocol are not comparable on pages with a disclosure, so a corpus has to be
  recaptured before the two are mixed.

## The 91 rows

Counted from `announcement-emulator:middleware/results/production-exam-5/fleet-records.tar.gz` (76 records, capture
protocol 38): `stateChanges[].restored` is `true` 137 times, `null` 61 and `false` 30. "Rows" are over both passes.

| Class | Rows | `restored` | Pages (rows) | What the record shows, and what is a guess |
|---|---|---|---|---|
| Never opened: a combo box that Enter only focuses, read `collapsed` | 24 | `null` | 18602 (4), 18604 (2), 18606 (6), 18607 (2), 18609 (2), 18659 (4), 18704 (2), 18710 (2) | Read from the record. `leftOpenBeforeWalk` already leaves these out |
| Read `collapsed` straight after the press, never proved | 20 | `null` | 18602 (12), 18660 (2), 18676 (2), 18678 (2), 18688 (2) | The read is recorded. Never opened, opened late or opened without saying so is a **guess** |
| Opened, and focus moved inside, so no closing press was allowed | 14 | `null` | 18627 (2), 18633 (4), 18634 (2), 18654 (2), 18663 (2), 18705 (2) | That focus moved is recorded ("Search WKU, edit", "Close cart, button"). That it stayed open is a **guess** |
| Pressed twice, and still read `expanded` or not shown closed | 30 | `false` | 18600 (2), 18626 (2), 18653 (2), 18705 (24) | Not shown closed is recorded. Still open at the walk is **not** shown: on 18626 and 18653 the walk reads the same control `collapsed` |
| Page moved or drawn again: focus read the document | 3 | `null` | 18600 (1), 18704 (2) | Focus on the document is recorded. The cause is a **guess** |

Also in the records: on 18705 the walk was of a reloaded page (`walkStartReload` 207, 214, 207), yet
`observed.focusOrder.leftOpen` still lists 13 controls, so its Tab stops were set aside without need. 18628, one of the
3 pages left out whole, has no disclosure press at all: all 3 are out because the cookie banner was `dismissed` for the
fleet and `open` for the passive browser.

## The designs

| | (a) Press last (built) | (b) Fresh load between presses and readings | (c) Better proof, same order |
|---|---|---|---|
| Evidence | Every sweep and the Tab walk are of a page nobody has pressed | Good after the load. It needs one inside the sweeps too | The sweeps after the form fields are still read between presses |
| Time per capture | One more form-field walk, and one reload when a probe changed the page. **Estimate** 10 to 20 s on pages with something to press, plus a second load after a submit (or with `probeNavigation`, a control left open); 0 s on the rest | One or two loads on each page with a press | A browser read for each press: about nothing |
| Coverage, of the 16 pages | 13 **expected** to be compared in full. 18628, 18660 and 18663 keep their banner reason | The same 13 | At most 18602, 18676, 18678, 18688, and perhaps 18626 and 18653 |
| A menu the page never closes | No reading is affected | No reading is affected | Set aside, as before |
| Probes that rely on something being open | `dialogEscape`, `arrowNavigation` and `typedFeedback` act where the Tab walk left focus, not on a pressed panel. The post-submit re-read moves with the presses | The same, if the load is placed after them | Unchanged |
| Rules that read these records | `stateChanges` and `formChanges` are read by content. Rules on lists, links, graphics and Tab stops now see the loaded page | As (a) | Unchanged |

**Prediction, not a measurement:** of the 16 pages, 13 would now be compared. Only a capture on a release shows it.

## The order now

1. The sweeps and the focus pass, in either `probeOrder`, pressing nothing.
2. The Elements List comparison.
3. `press` (`src/press-last.ts`): load the page again if a probe may have changed it (`pressStartReload`), put NVDA in
   browse mode, walk the form fields again and offer each to the guarded callback, then re-read the fields after a
   submit. `probeOrder` reads `sweep,focus,press`. A capture with a `formState` has no such step.
4. The configured form and the end-of-capture checks. The page is loaded again first (`afterPressReload`) when a
   press submitted or toggled something, or left a control open with `probeNavigation` on.
5. The route-change probe.

Each load keeps the dialog log the document before it had collected (`dialogWatchCarried`), so `dialogEvents` still
covers the sweeps and the Tab walk. The press walk marks `pressWalk`, not `sweep`: it is no reading of the page.

`restored` keeps its meaning. `leftOpenBeforeWalk` is unchanged: it reads `[]` because nothing was pressed, and
`observed.postSubmitFields.leftOpen` carries the same list for the one reading that follows a press.

## Readers of the protocol change (39 to 40)

| Reader | What changes for it |
|---|---|
| `a11ign:packages/evidence/src/left-site.ts` | Learns the `press` step, in its own pull request, which has to be released before a worker writes it |
| `a11ign:packages/evidence/src/index.ts` | `leftOpen` is documented on `postSubmitFields` too |
| `a11ign:packages/evidence/src/conformance.ts` (`activationBudget`) | Same fields and meaning |
| `a11ign:packages/judge`, `packages/scorer/python` | Read `stateChanges` and `formChanges` by content, not order |
| `announcement-emulator:middleware/agreement/measure.py` | Reads `leftOpen: []`: no change |
| `lab` (capture cache, `evidence-diff.ts`, corpus) | The protocol is a cache key, so old captures are not reused. The corpus needs a recapture first |

## The box check (after merge, on a published release)

This changes capture timing, so the released version is first smoked on one box (`CLAUDE.md`, A11-707). Then
4 pages, 2 passes, at most 2 boxes and 45 minutes: exam 5's 18600, 18602, 18634, and 18632, whose 5 presses a pass all
read `restored: true`. Serve exam 5's frozen pages again first if they no longer answer
(`announcement-emulator:middleware/results/production-exam-5/rule.md`, timers stopped). On the control plane, with
`<release>` the published version and `<core sha>` the `a11ign` commit whose lockfile resolves it:

```bash
pnpm run fleet:deploy -- --limit=<box>,<box> --trial=nvda-worker@<release> --trial-core=<core sha> --owner=A11-808 --allow-protocol-change
pnpm run fleet -- capture submit --pages <the 4 pages> --boxes <box>,<box> --passes 2 --steps 600 --probe typing,dialog --freeze <freeze.json> --trial nvda-worker@<release> --label A11-808
# afterwards, also when the check fails: put both boxes back on the manifest
pnpm run fleet:deploy -- --limit=<box>,<box>
```

A record passes when `probeOrder` ends in `press`, `observed.focusOrder.leftOpen` is `[]`, its presses are recorded in
`interaction.stateChanges`, and no list or Tab stop holds what only a press opens. Stop at the first reading taken after
a press. Note the seconds a capture takes against exam 5's, and how many of the 16 pages would now be compared; for the
12 not captured, say that the count is still the prediction above.
