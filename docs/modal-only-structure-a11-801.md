# Page 18605 failed with an empty structure because a native modal held the page (A11-801)

Page 18605 failed in both passes of exam 5 (job `fj-20261221T163448Z-2f909f`) and in the recapture (`fj-20261221T174520Z-395876`): "the page has 1 headings and 82 links, but the structure is empty". **Read** means seen in the saved records or the code. **Measured** means a test ran it. **Guess** means not proved. The page host is `capture-host`.

## The three whys

1. *Why is the structure empty?* **Read:** every sweep ran and ended `exhausted` with 0 found, in established browse mode; the read-through got 2 entries. Browse mode worked. It had nothing to land on.
2. *Why did NVDA find nothing?* **Read:** a modal cookie dialog was open from the start (`dialogAtStart.open`, `content-presentation-title`), focus on `body`. The browser's accessibility tree held only the dialog: 1 heading, 1 link, 1 graphic, 2 form controls. The DOM census counted 82 links because it counts the whole document, including the page behind the dialog. Seven other pages with a dialog at the start kept their whole tree (18604, 18628, 18653, 18654, 18660, 18662, 18663). **Guess:** this dialog is a native `<dialog>` opened with `showModal()`, which makes the rest of the page inert. The saved records do not say which kind it is.
3. *Why not even the dialog's own heading?* **Guess:** NVDA's browse mode holds a dialog as one embedded object, so quick navigation in the outer document has nothing to land on until the user goes in. The Tab walk, which went round the dialog's 3 controls, is consistent with this but does not prove it.

## What this change does, and does not do

**Measured** (`src/dom-census-expression.test.ts`): the census now records `behindModal: { heading, link }`, the headings and links outside an open native modal, and `null` for an `aria-modal` dialog, which does not make the page inert, and for no dialog. `failIfStructureSweepsSkipped` names those counts in its message and mark. The capture still fails: the dialog's own heading and link are structure the page has, and nothing was found.

**Not done, and why.** The plan's second part, entering the dialog by NVDA's own route before the sweeps, depends on whether quick navigation works once inside the dialog. That needs a real NVDA on a Windows runner, which this run did not use (it may not run a workflow). ADR 0021 and ADR 0047 forbid filling evidence from the browser's tree, and a screen-reader claim needs real NVDA evidence. So the honest outcome stands: **the page is behind a modal dialog and NVDA's browse mode has no headings or links to reach.** That is the "stated reason there is none" for 18605. If a later run proves quick navigation works inside a dialog, entering it is a new change with that run cited.

Not checked live: that 18605's dialog is a native modal, and the census on a real box. The step-3 box check is the place for both.
