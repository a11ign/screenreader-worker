/**
 * `CAPTURE_PROTOCOL_VERSION`, on its own with NO imports — architecture-audit.md §5, item 3.
 *
 * MOVED HERE from `capture-core.ts`, which imports guidepup and therefore cannot be loaded from any
 * PORTABLE tree (the lab, the CLI, `worker-fleet`) — `no-win32-imports.test.ts` forbids exactly that,
 * because guidepup constructs a `ScreenReader` at import time that throws on Linux, where the lab runs.
 * So four host-side modules that need this ONE number read it by regex-scraping `capture-core.ts`'s
 * source text instead: `deploy-worker.mjs`, `check-worker-code.mjs`, `protocol-guard.mjs`'s callers, and
 * `control/src/fleet-playbook.mjs`. That has teeth now, not just tidiness: this value moved 14 -> 15 on
 * 2026-09-05 for a real cache-key reason (below), and a scraper whose regex or path has quietly drifted
 * reports the OLD number as though nothing changed.
 *
 * This file is the same shape as `worker-files.ts`, `code-version.ts` and `capture-pure.ts` — a bare
 * constant, safe to import from anywhere, so the number can be READ rather than parsed out of prose.
 * `capture-core.ts` imports and re-exports it, so every existing importer of `CAPTURE_PROTOCOL_VERSION`
 * from `capture-core.ts` or `@a11ign/screenreader-worker` is unchanged; `deploy-worker.mjs` and
 * `check-worker-code.mjs` (in `@a11ign/screenreader-fleet`, which already depends on this package) now
 * import it directly for the WORKING-TREE value. The git-HEAD comparison both scripts also make cannot
 * become an import — `git show HEAD:<path>` returns historical file TEXT, not a loadable module — so that
 * half stays a regex by necessity, not by omission.
 *
 * `packages/control/src/fleet-playbook.mjs` keeps its own regex-scrape permanently: ADR 0012 makes that
 * package deliberately dependency-free (`dependencies: {}`, enforced by its own test) to keep the
 * credential that can reconfigure the whole fleet off npm's transitive surface, so it cannot import this
 * subpath — or anything else — regardless of how safe the imported code is. That is not a defect to close.
 */

/**
 * 14 -> 15 on 2026-09-05, because THREE NEW EVIDENCE CHANNELS SHIPPED AND THE CACHE COULD NOT SEE THEM.
 *
 * `focusEvents` (2.4.7's F55 detector), `focusReveal` (1.4.13) and `candidates` on the census/focus marks
 * are all new fields that a RULE reads, which is this constant's own stated trigger — *"a new field a
 * signal reads"*. None of them bumped it, and `workerCode` is deliberately outside the cache key, so
 * every case whose PAGE did not change kept its pre-probe capture.
 *
 * MEASURED, not reasoned. `rules:coverage` in the 2026-09-05 chain reported
 * **`2.4.7 partial 0 0 NEVER FIRED ANYWHERE — the claim rests on nothing`**, and the F55 cases exist:
 * nine `focus-removed-on-receipt-*` cases, built specifically to exercise it. Fetching
 * `focus-removed-on-receipt-order.bad` explains it in one line — captured `07:01:11Z`, hours before the
 * probe existed, with `focusOrder` and `focusConfinement` in its marks and no `focusEventLog` at all, and
 * carrying the OLD `formProbe` mark name rather than `formFill`. The rule was silent because the evidence
 * was never collected, not because the page does not exhibit the failure.
 *
 * WHY NEW CASES HID IT. A case with no cache entry captures fresh, so 1.4.13's cases — added the same day
 * — got the new probe and the rule fired 15 times. The F55 cases are OLDER, their pages did not change,
 * and they were served from cache. So the corpus looked partly working, which is the worst way for this
 * to present: a probe that reaches only the cases nobody had captured before is indistinguishable from a
 * probe that works.
 *
 * This is what the bump is FOR and the cost is the point: a full recapture, ~4 hours of fleet time. The
 * alternative was downgrading 2.4.7's claim in `criterion-coverage.ts` while the rule, the probe and nine
 * corpus cases all sat there working — paying nothing and knowing nothing.
 *
 * The three channels are bundled deliberately, per this repo's own rule that the cheap moment to pay a
 * recapture is alongside any other pending bump rather than twice.
 */
/**
 * 16 -> 17 on 2026-09-11, because `formInputs` (#170) is a new field a RULE AND A SIGNAL READ.
 *
 * 1.3.5's `addUnidentifiedInputPurpose` (`packages/judge/src/rules.ts`) and the `inputPurposeInvalid`
 * signal have read `capture.formInputs` since #869, and until #170 no worker populated it: every capture on
 * disk lacks it, which both readers correctly treat as NOT CHECKED. #170's census fills it from the DOM.
 *
 * WITHOUT A BUMP IT WOULD PRESENT AS 14 -> 15 DID, partly working. #869's five 1.3.5 cases were captured
 * fresh under 16 on 2026-09-11 (#957, product-manager's reading on #170), before the census existed, so the cache would keep serving them
 * without `formInputs` and they would stay BLIND while any case captured later fired -- "a probe that
 * reaches only the cases nobody had captured before is indistinguishable from a probe that works". And a
 * corpus half on one shape and half on another is the mixed-dataset rule in another currency. ceo's ruling,
 * via product-manager on #170.
 *
 * The cost is a full recapture, paid in orchestrator's fleet window alongside #953's half 2, and deployed
 * with `--allow-protocol-change` there and nowhere else.
 *
 * #972 RIDES THE SAME 17, by ceo's ruling: the 17 deploy was held until 09:00Z for it, so one recapture covers
 * both. It changes what a capture DOES -- focus is returned to the top document before the sweeps when #953's
 * `focusInFrame` shows it inside a frame nothing of ours put it in (6 of 6 on #951's page) -- and marks a sweep
 * that still starts inside a frame incomplete (`heldBy`). Had it missed the window it would have been 18.
 */
/**
 * 17 -> 18 on 2026-09-13, because #1363 CHANGES WHAT A CAPTURE DOES -- #972's reason for riding 17.
 *
 * Rehearsal 2 (#915): on `https://www.w3.org/WAI` the probe activated the W3C's embedded YouTube player, the tab
 * became youtube.com, and every probe after it read Google's page under w3.org's key. Under 18 the probe refuses a
 * control announced inside a frame or embedded object, and an activation that leaves the page's site ends the
 * capture there (`interaction.leftSite`): nothing more is pressed, the sweep stops, and the later probes are skipped.
 *
 * A v17 capture whose probe pressed an embed carries ANOTHER SITE'S evidence under this page's key. Served beside
 * v18 captures it would not be a mixed corpus but wrong data kept valid -- `ceo`'s ruling for the bump on #1376.
 * The recapture rides orchestrator's #914 fleet batch, deployed with `--allow-protocol-change` there only. The
 * Action path never reads the capture cache, so rehearsal 3 is unaffected.
 */
/**
 * 18 -> 19 on 2026-09-19, `ceo`'s ruling (a) on #1506 -- ONE bump carrying FOUR meaning changes rather
 * than two full cache misses for one change of meaning (rejecting option (c)).
 *
 * - **#1506 (focus-reveal probe):** `interaction.focusReveal.revealed` stops crediting focus for content
 *   that arrived on its own. A page that read `revealed: true` from late content now reads `false`.
 *   1.4.13's `addFocusRevealFindings`, outcomes and coverage all read the field.
 * - **#1561 (window pin):** the capture window's width joins `environmentKey` and `MUST_MATCH`. #1561
 *   keeps that code; the bump moved here so it lands once, at the same time as the other three.
 * - **#1575 (skipped-focus channels):** a live excursion's `observed` block now records `focusReveal` and
 *   `focusEvents` as not run -- the record `outcomes` and `coverage` read to say "examined and clean"
 *   versus "not examined" for 1.4.13 and 2.4.7 on a left-site capture.
 * - **#1549 (DOM census hidden headings):** `dom.heading` stops counting headings `checkVisibility()`
 *   reports hidden -- merged 2026-09-14 (935d51879) and inert until this bump, the same mixed-dataset
 *   shape as 16 -> 17. `check-real-page-findings.ts` reads the field.
 * - **#1467 (formChanges own-context fragment), the conditional fifth, on main when this row was
 *   claimed (`1247cacf`):** `interaction.formChanges[].after` stops recording the pressed control's own
 *   landmark, name or role fragment. Capture-side, not a reading-side strip -- it changes what
 *   `pageSpeechAfter` records, so a v18 capture is not byte-identical under the new code, and the
 *   exception `ceo` named for a no-op strip does not apply.
 *
 * **Why it is safe.** No v18 capture on disk changes meaning: nothing is written under the old key. The
 * dispatch constraint on #914 -- no capture dispatched at code including #1506 until this bump is on main
 * and deployed -- is content-keyed on #1506, not on this row's position in merge order; a later ruling
 * on this row's own done-when 3 (#1573, `ceo`) confirmed that explicitly after 13 unrelated PRs merged
 * between the post-transfer publish (`b373d1d7d0f8`, 2026-09-19T09:44:24Z) and this one, none of them
 * touching this file, `.changeset/`, or otherwise affecting capture-protocol-relevant code.
 *
 * The cost is a full recapture, paid once for all five reasons, in orchestrator's fleet window after
 * this merges and redeploys.
 */
/**
 * 19 -> 20 on 2026-09-20, #1105: `activateAndCaptureDelta` no longer settles for NVDA's own "unknown"
 * placeholder for a still-resolving document title, on a submit that navigated. `waitPastUnresolvedTitle`'s
 * retry can now capture the REAL title where v19 recorded `"unknown"`, and `formChanges[].after` also
 * gains a new field, `afterUnresolved`, set `true` when the placeholder survives that retry -- so a v19
 * capture is not byte-identical under the new code even on the fraction where the retry catches nothing,
 * and the new field is exactly the shape #170's bump comment warns about: read by nothing on any capture
 * already on disk, which reads as "resolved" rather than "not yet asked".
 *
 * The cost is the repeat-capture round this row's own Acceptance already asked for -- the four named
 * populations (`focus-removed-on-receipt-{claim,order,booking}`, `acceptance-button-off-the-tab-order`),
 * orchestrator's to run post-merge and post-deploy, confirming the rate against the pre-fix 11/32 (34.4%)
 * baseline measured on v19.
 */
/**
 * 20 -> 21 on 2026-09-22, #1918: `formChanges[].submitted`, whether the activation dispatched a `submit`
 * event. `kind` is the button's announced NAME (`probeKindFor`), so a real submit named for its task
 * ("Apply for a berth") is recorded `taskButton`, and every consumer asking "was a form submitted?" said no.
 * 3.3.1 read 0 on 3 of 14 held-out positives in each acceptance repeat. The consumers now also accept a
 * measured `submitted: true` (`isSubmitActivation`, `packages/evidence`; `_is_submit`,
 * `screenreader_features.py`).
 *
 * #170's shape, and the reason this is a bump and not a quiet addition: a v20 capture lacks the field, and
 * a reader treats that as "not asked", which is correct. But the cache would keep serving v20 acceptance
 * captures, so the three cases stay blind while any case captured later reads it. That is a probe reaching
 * only the pages nobody had captured before.
 * The training corpus has no task-named submit (143 of 143 3.3.1 positives are `kind: "submit"`), so the
 * feature's values on it do not change whichever protocol it was captured under.
 */
/**
 * 21 -> 22 on 2026-09-26, #2587 (#2550 half 2, `known-gaps.md` §42): the focus-event log's install records
 * `document.activeElement` as its own first entry (`type: "focusin"`, `initial: true`) when focus is not on
 * the body. A v21 log opens on a bare `focusout` on 8 of 100 real pages, which 2.4.7's rule can only call
 * `unpairable`; a v22 log of the same page opens on the control that held focus. Two captures of one page
 * must never disagree about whether the first event was witnessed, so this is a bump and not an additive
 * field. Why, and the cost: docs/capture-protocol-version-history.md.
 */
/**
 * 22 -> 23 on 2026-10-09, #4314 (follows #4259): `formInputs[].pasteCancelled`, whether a cancelable `paste`
 * event dispatched at a password field was cancelled. 3.3.8's `addPasteCancelledPassword` reads it, and with
 * no capture carrying it the rule reads `untested` on every real page. Present on password fields only.
 *
 * #170's shape again: a v22 capture lacks the field and a reader takes that as "not asked", which is
 * correct, but the cache would keep serving v22 captures so a page captured before reads blind while any
 * captured later reads the field. The recapture is `orchestrator`'s window and rides any other pending bump.
 */
/**
 * 23 -> 24 on 2026-10-09, #4361 (follows #4355): `formInputs[].form`, `.required` on every control and
 * `.populatedFromEarlier` on an email field with an earlier email in its form. 3.3.7's `addRedundantEntry` reads
 * all three, and with no capture carrying them the rule reads `untested` on every real page. `populatedFromEarlier`
 * is the first census key that WRITES to the page (a sentinel in the earlier field, restored).
 *
 * #170's shape again: a v23 capture lacks the keys and a reader takes that as "not asked", which is correct, but
 * the cache would keep serving v23 captures so a page captured before reads blind while any captured later reads
 * them. The recapture is `orchestrator`'s window and rides any other pending bump.
 */
/**
 * 25 -> 26 on 2026-12-17, A11-666: the Tab walk ends where focus leaves the page, so `interaction.focusOrder` holds
 * no browser-UI stop (Search tabs, New Tab, Address bar ...) and ends at the page boundary; it ends on the first
 * element's identity rather than the spoken words; it starts from the document start; and an empty walk is retried
 * once and says why. A new stop reason `left-page`, and `leftPageBy`, `startCheck`, `emptyReason` on the mark.
 *
 * A bump: a v25 capture's walk may run into the toolbar or round to the 150-stop cap. Two captures of one page must
 * not disagree about what a walk is.
 */
/**
 * 24 -> 25 on 2026-12-14, A11-589: the disclosure probe presses an opened button a second time, so the rest of the
 * sweep and the Tab walk are of the page as loaded. `stateChanges[]` gains `restored`, and `observed.focusOrder`
 * gains `leftOpen`.
 *
 * A bump and not a quiet addition: a v24 capture of a page with a disclosure carries a `focusOrder` walked with the
 * disclosure open, which 2.1.1, 2.1.2, 2.4.1, 2.4.3 and 2.1.4 read, and its sweep lists what was inside. Two
 * captures of one page must not disagree about which page was walked.
 */
/**
 * 26 -> 27 on 2026-12-17, A11-667: each capture starts with no history, cookies, storage or cache (the browser is
 * launched fresh and its page-state stores are cleared first), the page is read with reduced motion, animations
 * paused and smooth scrolling off, and the Tab walk waits for scrolling to settle before NVDA is asked.
 *
 * A bump: a v26 capture may say `visited` because an earlier capture opened the link, and may read a control
 * `off screen` mid-scroll. Two captures of one page must not disagree about what they heard.
 */
/**
 * 27 -> 28 on 2026-12-18, A11-682: a Tab walk that ends on the word fallback (no exact element identity) now ends
 * when the returning stop has the first stop's control name and the stops after it match word for word, even if the
 * returning stop's state words differ (crates.io: `required, parser` then `required, selected parser`), and it
 * records the first lap only. Before, such a walk ran to the 150-stop cap.
 *
 * A bump: a fallback walk changes length. Two captures of one page must not disagree about what a walk is.
 */
/**
 * 28 -> 29 on 2026-12-18, A11-693: the structure sweep now starts with the caret at the document's end on every capture
 * (`Control+End` before the first probe), so a page whose read-through did not end at the bottom lists its rows in another
 * order than before. Two passes of a page now list their headings, links and other rows in the same order.
 *
 * A bump: a v28 capture of a page whose read-through ended `wrap`, `deadline` or `maxSteps` has its sweep lists rotated
 * around wherever the caret stopped. Two captures of one page must not disagree about the order of its rows.
 *
 * Same version (A11-693, page 18107): a step's element is no longer replaced by the text of a live region that updated
 * during it. The sweep took the last entry of a step's speech, and a polite live region (`aria-live="polite"`, rotating
 * "research + innovation. / arts + culture. / ...") speaks after the link's own speech, so the link was recorded as the
 * region's text and found again later by the other direction, in another place: 145 order-only link units on one page.
 */
/**
 * 29 -> 30 on 2026-12-18, A11-695: the heading, form field, graphic and link sweeps start at the document's end and walk
 * backwards once, so their rows are in reverse document order on every page; the forward walk is a tail check (one to
 * three steps) when the backward walk reached the top, and a walk from the top when it hit its cap, so a page with more
 * than 150 elements of a type records its first and last 150. A sweep that hears nothing at its first step presses
 * Escape and tries once more.
 *
 * A bump: leaf rows change order and a capped page records other rows than a v29 capture did.
 */
/**
 * 30 -> 31 on 2026-12-18, A11-698: a page with an open modal
 * dialog at walk start (shopbop's email sign-up, which holds Tab) is now walked from inside it, where it used to be
 * walked from `document.body`'s first child, outside the dialog, so the first Tab landed on the skip link and every
 * stop after it was one place off. `dialogAtStart` is a new mark on every capture, and `focusOrder` carries
 * `dialogAtStart: { open, name, walkBeganInside }` and `focusReset.scope`.
 *
 * A bump: a v30 `focusOrder` of such a page starts in the wrong place. Pages with no open modal are walked as before.
 */
/**
 * 31 -> 32 on 2026-12-19, A11-710: the Tab walk ends on the page or at its cap, never on the clock. The structure sweeps stop
 * 150 s before the capture's deadline (or half of what remains) when a walk follows them, so the walk starts with time; a walk
 * that reaches its safety limit fails the capture instead of recording `stop: "deadline"`; a CDP `left-page` with tabbable
 * elements ahead is retried once from the last stop; `focusOrder` carries `lastPhrase`, `tabbableAtStart`, `walkMs`,
 * `msPerStop` and the left-page evidence.
 *
 * A bump: a long page's sweeps record fewer rows than a v31 capture did, and its walk now records the stops a v31 capture lost.
 */
/**
 * 32 -> 33 on 2026-12-19, A11-737: a page that opens a JavaScript dialog fails the capture at once (`page-js-dialog`, with a
 * `jsDialog` mark naming the type and message) instead of recording NVDA reading the dialog or running to the hard timeout.
 *
 * A bump: a v32 `done` capture of such a page is a capture of the dialog, and the host must not reuse it.
 */
/**
 * 33 -> 34 on 2026-12-19, A11-743: every capture carries `dialogEvents`, the page dialogs that opened or closed while it ran
 * (`dialogOpened`/`dialogClosed` with `step`, `atMs`, `role`, `name`, `modal`, `focusMovedIn`, `trigger`), in the shape
 * `@a11ign/screenreader-worker/capture-events` defines for the capture and for Foresay.
 *
 * A bump: a v33 capture of a page that opened a dialog mid-walk shows a trapped walk with no reason, and the host must not reuse it as if it had none.
 */
/**
 * 34 -> 35 on 2026-12-20, A11-749: the configured form's walks (the fill, the `open:` control, the `submit:` control) end on
 * NVDA's "no next form field", on silence, or on 25 identical announcements in a row, not on the first repeated announcement.
 * The submit presses a button of the submit's name before any other control of it. `formFill.stopped` can be `silent` or
 * `repeat`, and the `configuredForm` mark of a submit carries `submitRole` (`button` or `not-a-button`).
 *
 * A bump: a v34 configured capture of a form with two identically announced controls ahead of a field reports that field
 * unbound, and one with a box and a button of the submit's name records the box as its submit.
 */
/**
 * 35 -> 36 on 2026-12-20, A11-762: the Tab walk starts from the page as it loaded. When the page's tab-stop count at the walk's start
 * differs from the count marked at load (`tabbableAtLoad`), the page is loaded again and calmed first. The capture carries a
 * `walkStartReload` mark (`atLoad`, `atWalk`, `afterReload`, `reloaded`, `error`), repeated on `focusOrder`.
 *
 * A bump: a v35 walk of a page that a probe had changed ran over the changed page, and the host must not reuse it as the walk of the loaded page.
 */
/**
 * 36 -> 37 on 2026-12-20, A11-763: the structure sweeps end on a step plan from the page's census, not on the clock. A sweep that reaches its plan's cap
 * stops `budget` (a new stop reason, recorded incomplete), the capture carries a `sweepStepPlan` mark (`census`, `demand`, `caps`, `activations`, `overrun`),
 * and `activationBudget` carries `cap`. A page with no readable census keeps A11-724's time shares.
 *
 * A bump: a v36 capture of a page whose sweeps ended on the clock read different rows on each pass, and the host must not reuse it as the page's sweep.
 */
/**
 * 37 -> 38 on 2026-12-21, A11-782: the walk's reload prepares the page as the first load did. On a frozen-page capture the load runs the guard's
 * preparation (network idle, a scroll pass, idle), which takes an infinite feed from 10 results to 20; the reload before the walk loaded and calmed
 * but did not prepare, so the walk began at 10 (18135: `afterReload` 157 against `atLoad` 244). The capture also carries a `sweepGrowth` mark: one
 * entry per sweep whose `link` or `tabbable` count differs before and after it (`{ sweep, link: [before, after], tabbable: [before, after] }`),
 * `[]` when none did. A second `frozenPage` mark can follow the first when the reload prepared the page again.
 *
 * A bump: a v37 walk of a page that needed the reload ran over an unprepared page, and the host must not reuse it as the walk of the loaded page.
 */
/**
 * 38 -> 39 on 2026-12-21, A11-804: after a `budget` stop, a heading, graphic or link sweep's forward walk starts at the top (`sweep` mark `forward: "fromTop"`), as it
 * does after `cap`, where v38 re-read the rows the backward walk had just read (`forward: "fromHere"`) and never recorded the page's first elements. Every `fromTop`
 * walk (after `cap` too) stops where it meets the backward walk: `nextStop` can be `met`, and the mark carries `meeting` (`{ met, run, rowsRemoved, maybeRepeated }`):
 * `run` the steps that proved the meeting or 0, `rowsRemoved` the rows the run had recorded and the list dropped, `maybeRepeated` indexes into `phrases` of forward rows that
 * match a backward step (empty when `met`). `prevCount` is unchanged; with `fromTop` any gap lies between the last row and row `prevCount - 1`. A `budget` list stays
 * `complete: false` even when the walks met. A form-field sweep keeps `fromHere` after `budget`, by decision.
 *
 * A bump: a v38 record whose backward stop is `budget` has `forward: "fromHere"` and re-read rows; a reader must not treat a 38 record as a 39 one.
 */
/**
 * 39 -> 40, A11-808: nothing is pressed until every sweep and the Tab walk have read the page. The form-field sweep only reads, and a
 * `press` step, last in both probe orders, makes every disclosure, submit, task and toggle press and the post-submit re-read; `probeOrder`
 * names it (`sweep,focus,press`). The step loads the page again first when a probe may have changed it (`pressStartReload`), presses
 * nothing when that fails, and records an excursion as `leftSite.phase: "press"`. `observed.postSubmitFields.leftOpen` is new.
 *
 * A bump: on a page with a control to press, a v39 record's lists and Tab walk could be of a page the presses had changed, and the
 * contents of a panel only a press opens are now in neither.
 */
/**
 * 40 -> 41, A11-810: a walk from the top (`sweep` mark `forward: "fromTop"`) records the page's first element. After `Control+Home` the
 * caret is on it and quick navigation never reaches it, so one step forward and one back read it. The mark carries `head`
 * (`read`, `notFirst` or `unknown`) and, with `unknown`, `headStop`. The row counts as one of the forward walk's steps.
 *
 * A bump: a v40 `fromTop` list of a page that starts with an element of the swept type lacks that element.
 */
/**
 * 41 -> 42, A11-820: a modal dialog open as the capture begins is no longer closed by the worker's own housekeeping Escapes.
 * The first anchor, the browse-mode check, the sweeps, the walk and the probes hold the press while that dialog is open and focus
 * reads `clear`, marking `escapeHeld` (`{ where, dialog, held }`); `browseModeCheck.escaped` is then `false`. A sweep that must
 * re-check mid-walk refuses its keys when the re-check held. The recovery anchors were not yet held (42 -> 43).
 *
 * A bump: a v41 capture of a page that opens with a dialog Escape closes read the page behind it: transcript, lists and Tab walk.
 */
/**
 * 42 -> 43, A11-820: the three recovery anchors (while waiting for the document, returning from a foreign window, and the re-read
 * after a one-phrase transcript) hold their Escape for the dialog the capture began in, whatever focus reads.
 *
 * A bump: a v42 capture of a dialog that reads as one phrase closed it on the re-read and read the page behind it.
 */
/**
 * 43 -> 44, A11-820: getting focus out of a field inside an open modal leaves it in that modal (on the dialog, else its first
 * button or link), not on `body`.
 *
 * A bump: a v43 capture of a dialog that opens with a field focused swept from outside it and failed with an empty structure.
 */
/**
 * 44 -> 45, A11-848: the census's `link` (and the page extent's) leaves out links the browser does not render or that are
 * `[inert]`, as `heading` does; `linkHidden` says how many, and `behindModal.linkCounted` how many of the links behind a
 * modal `link` includes.
 *
 * A bump: the sweep step budget is shared out by `link`, so a v44 capture of a page with hidden links may have swept
 * fewer elements of another type.
 */
/**
 * 45 -> 46, A11-819: a page a modal SEALS (a native modal, or an `aria-modal` one with every link outside it inert) is read
 * from inside it. Focus is moved in before the read-through and each sweep, nothing in the dialog is pressed, the steps that
 * press are not run, and `observed` names the modal (`insideModal`, `complete: false`, `heldBy`). Every capture marks `sealedModal`.
 *
 * A bump: a v45 capture of such a page failed with an empty structure, or read it without saying where it read.
 */
/**
 * 46 -> 47, A11-819: a heading, graphic or link sweep whose backward walk records nothing, on a page the census
 * says holds one, walks again from the top (a link that ends the page was never recorded). On a page a modal seals, focus
 * leaving a text field goes to a button or link before the dialog itself (NVDA went silent on the dialog).
 *
 * A bump: a v46 capture may lack the only element of a type, or have failed with a silent screen reader.
 */
/**
 * 47 -> 48, A11-892: the census counts the headings and links the browser's tree holds: a `display: contents` or `<canvas>` fallback one is in,
 * a `visibility: hidden` one is out. `tabbable` and the empty walk's "no-tabbable" reason leave out both, and `opacity: 0`
 * stays counted.
 *
 * A bump: these counts share out the sweep step budget and the structure self-check reads them, so a v47 capture of such a
 * page may have swept differently, failed, or passed with an empty structure.
 */
/**
 * 48 -> 49, A11-879: a cold launch opens a blank page and navigates once the dialog watch is attached, then NVDA's
 * buffer is refreshed; a redirect's landing address is now known on a cold capture.
 *
 * A bump: a v48 cold capture of a page with a dialog on load may be a reading of the dialog.
 */
/**
 * 49 -> 50, A11-867: `dialogEvents` holds the dialogs inside the page's frames, same-site and cross-site, as well as the top
 * document's, and its times come from the page's `performance` clock, so a frozen-page capture places them. The shape is unchanged.
 *
 * A bump: a v49 capture with `[]` may have had a dialog in a frame.
 */
/**
 * 50 -> 51, A11-910: the browser opens no "Restore pages" offer, and a browser window that is not the page's refuses
 * the capture at the start.
 *
 * A bump: a v50 capture may hold the browser's own window title as the page's.
 */
/**
 * 51 -> 52, A11-918: after a cancelled quick-navigation key a sweep reads its way back to the last item before it repeats the
 * key, sweeps the kind once more when it cannot, and else ends `placeLost`.
 *
 * A bump: a v51 capture whose sweep had a cancelled key may lack items and still say `complete`.
 */
/**
 * 52 -> 53. A11-918: a sweep goes back to its place after a field took the focus with no key cancelled, too. A11-903:
 * `dialogEvents` survives a route-change link that loads a new document, and a focus reveal out of time is `skipped`.
 * A11-913: a probe that ran out of time or threw is `asked: false` in `observed`.
 *
 * A bump: a v52 capture may lack items and say `complete`, have `dialogEvents: null`, or read a question never put as asked.
 */
/**
 * 53 -> 54, A11-943: NVDA+F5 is pressed only where NVDA can take it (outside, the browser reloaded the page), a reload
 * succeeds only with content that stands still, and a page that stayed empty is not walked or route-probed.
 *
 * A bump: a v53 capture may hold readings of an empty page as readings of the page.
 */
/**
 * 54 -> 55, A11-953: a frozen-page capture's window history no longer holds the blank page its launch opened on.
 *
 * A bump: a v54 frozen capture may have left the page through a Back control.
 */
/**
 * 55 -> 56, A11-980: a sweep goes back to its place after the focus read found a field with no key listener installed,
 * too, and after it found the focus in a cross-origin frame.
 *
 * A bump: a v55 capture whose sweep had either may lack items and still say `complete`.
 */
/**
 * 56 -> 57, A11-997: a capture whose first NVDA+F5 was not confirmed presses it again before the first sweep, so the sweeps
 * may read another buffer.
 *
 * A bump: a v56 capture of a page that focuses a field on load may hold the buffer built while the page loaded.
 *
 * 57 -> 58, A11-1046: every capture starts with a new NVDA and a new browser profile, presses no NVDA+F5 on that start,
 * and runs the `focusContext` and reveal probes after the Tab walk, each from its own reload.
 *
 * A bump: a v57 capture may carry what an earlier capture or an earlier probe left behind.
 */
/**
 * 58 -> 59, A11-1046: NVDA is started before Edge, so it is in Edge when the page is built, and a frozen page that runs
 * a worker or a stream goes idle instead of waiting the whole limit on every load.
 *
 * A bump: a v58 capture could be read through UIA, with other lines and lists, and read such a page after a longer wait.
 */
/**
 * 59 -> 60, A11-1046: after a Tab walk that left the page, `focusContext` starts on the load that gave the keyboard back
 * instead of loading the page a second time.
 *
 * A bump: a v59 capture read such a page with one load more behind NVDA than a v60 one.
 */
/**
 * 60 -> 61, A11-1076 / A11-1073: a read-through with nothing of the page, and a page that never drew, fail instead of
 * answering 200.
 *
 * A bump: a v60 capture may be of a page that never drew or was not read.
 *
 * 61 -> 62, A11-1049: a request may end the wait after a press on the browser's and NVDA's signals (`pressEnd`), which
 * reads every utterance of the press, not the first.
 */
/**
 * 62 -> 63, A11-1080: a sweep goes back to its place when the page moves the focus to any element, not only a field or a
 * frame, and reads again the row that move left in doubt.
 *
 * A bump: a v62 capture may lack items, or hold a row that is not of its kind, and say the list is complete.
 */
/**
 * 63 -> 64, A11-1046: after a Tab walk that left the page, the window is brought forward BEFORE the page is loaded again, so that
 * `focusContext` can start on that load in a capture's own window too, where the load alone never gave the keyboard back.
 *
 * A bump: a v63 capture of such a page read `focusContext` after one load more.
 */
/**
 * 65, A11-1046: `focusContext`, `focusReveal` and the press step no longer load the page every time. Before each, focus and
 * scroll are put back and the page is compared with its last load (`page-state-watch.ts`); it is loaded again only where
 * something differs or cannot be read. The mark of each load says which: `changed`, and `skipped: "pageAsLoaded"`.
 *
 * A bump: a v64 capture read the three from a new load, so what a page's script had kept was not there.
 */
/**
 * 65 -> 66, A11-1091: before each key of our NVDA the page near what it reads, and NVDA's buffer, are waited for where they are
 * still changing (`page-caught-up.ts`), and after a load the whole page. `ownNvdaRecord` carries what was waited.
 *
 * A bump: a v65 capture by our NVDA may hold a figure in the middle of its count, miss a graphic that arrived late, or say
 * "off screen" of an element the page was still scrolling to.
 */
/**
 * 66 -> 67, A11-1105: a followed link whose press, or a read after it, timed out or threw records `announced: null` with
 * why, for both readers, where it recorded `""`.
 *
 * A bump: a v66 capture may hold a press that was not measured as a page that said nothing.
 */
/**
 * 67 -> 68, A11-1133: our NVDA's phrase log takes for a key what NVDA said for it until the next key, however late, where
 * it recorded "" once the key's step had closed, or after 500 ms for an Enter. An answer that could not be settled is
 * recorded as not measured.
 *
 * A bump: a v67 capture by our NVDA may hold "" for a key that NVDA answered late.
 */
/**
 * 68 -> 69, A11-1220: a Tab walk after a reload confirms its start (the reader's cursor and the browser's focus start both at
 * the top) before it records a stop, and a start it cannot confirm makes `focusOrder` a failed observation.
 *
 * A bump: a v68 capture may hold a walk that began mid-page after a reload.
 */
/**
 * 69 -> 70, A11-1244: `focusContext` stops where focus leaves the page; the line read asks NVDA whether repeated lines are
 * the bottom; tab stops in open shadow roots are counted; a failed reload is the reason kept keys are blocked; a modal
 * entry records `sealedAfter`.
 *
 * A bump: a v69 capture may hold a browser control as `focusContext.control`, a read cut short at four equal lines, and a
 * tab-stop count without shadow roots.
 */
/**
 * 70 -> 71, A11-1257: the Tab walk names a stop by the part that has the focus, through closed and browser-made shadow roots
 * too, where every stop inside a media, date or time control or a closed component had the same name.
 *
 * A bump: a v70 capture may hold a walk cut short inside a control, marked `stalled`.
 *
 * 71 -> 72, A11-1243: a page is settled when its structure and tab-stop count have not changed for 1,500 ms (at most 12 s),
 * where two equal censuses 400 ms apart were enough; and a housekeeping Escape is not sent while our NVDA is in browse mode,
 * where NVDA passed it to the page (`docs/page-as-opened-a11-1243.md`).
 *
 * A bump: a v71 capture may have read a half-drawn page, or a page that had acted on an Escape no person pressed.
 */
/**
 * 72 -> 73, A11-1262: the window is maximised and moved off `about:blank` before the page is opened, so the page has one
 * size; `viewportAtEnd` and `viewportChanged` say whether it did.
 *
 * A bump: a v72 capture may hold a page opened at 1896x954 and resized two or three times, with a `viewport` mark of
 * 1896x988, a size it was not read at.
 */
/**
 * 73 -> 74, A11-1250: a form-field or landmark sweep that found nothing where the census says the page may hold one is
 * walked from the top; a page that is one heading, link or graphic lists it from the line NVDA reads; a
 * `visibility: hidden` `aria-modal` element is not an open modal, to the dialog watch either.
 *
 * A bump: a v73 capture may lack the page's only form field or landmark and say complete, or name a modal nobody sees.
 */
/**
 * 74 -> 75, A11-1302: Edge is started with `--test-type` in every capture, so no warning bar takes height from a
 * frozen capture's page, and the window is sized on `about:blank?held`.
 *
 * A bump: a v74 frozen capture was read in a page 47 px lower than an ordinary one.
 */
/**
 * 75 -> 76, A11-1272: `focusReveal` stops where focus leaves the page, as `focusContext` does.
 *
 * A bump: a v75 capture may hold a browser control as the reveal's focus, content credited to a Tab into the toolbar, or
 * "nothing appeared on focus" for a page whose first Tab left it.
 */
/**
 * 76 -> 77, A11-1275: the Tab walk follows the focus into every frame, cross-origin and inside closed shadow roots too, and
 * names the element there, where such a stop had no identity.
 *
 * A bump: a v76 capture may hold a failed `focusOrder` for a walk that began in such a frame, or a walk ended by its
 * phrases inside one.
 */
export const CAPTURE_PROTOCOL_VERSION = 77;
