# `open:` on real NVDA, on the worker the fleet runs now (A11-796)

Fleet job `fj-20261221T153453Z-0d1ab7`, label `A11-796`, 2026-12-21 (captured about 15:35Z). Eight cases: the four
`src/fixtures/escape-closes-panel/` pages, two cases each in groups of their own, so the two land on different boxes.
Every case has the body of A11-748: `probeForms`, `formState` with `open: "Show search"`, `submit: "Search"`, fields
`Search the site` (value `kites`) and `Exact match` (check). The pages were served from a copy of those four files only,
bound to the agents host's LAN address on port 18190; the server was stopped after the job ended and the port is closed.

## Pins read on 2026-12-21

- `a11ign` `origin/main:package.json`: `"@a11ign/screenreader-worker": "^0.23.11"`.
- `control` `origin/main:deploy-pins.json`: `@a11ign/screenreader-worker` `0.23.11`.

Both are at or above the ticket's 0.14.4. The ticket's 0.14.0 and 0.13.4 were stale by the time of this run; no pin
moved here.

## Boxes

| Box | Windows | Edge | NVDA | Worker code |
| --- | --- | --- | --- | --- |
| a11y-worker-12 | 26300.9711 | 156.0.4314.42 | 2026.1.1 | `d27e9c0806f878a2` |
| a11y-worker-13 | 26300.9711 | 156.0.4314.42 | 2026.1.1 | `d27e9c0806f878a2` |

The release behind `d27e9c0806f878a2` is **not established by this run**. The job manifest's `pins.worker` prints
`0.22.13` (A11-746 found that field to disagree with the code on the boxes too), `deploy-pins.json` on main says
0.23.11, and A11-793 reports the fleet converged on this code at 15:31Z. Every one of those is above 0.14.4, and
`formFill.open` is read off the capture, so the bar below does not depend on which it is.

## Records

| Case | Box | Status | `formFill.open` | `filled` | `unbound` | `submitted` |
| --- | --- | --- | --- | --- | --- | --- |
| `overlay-escape.p1` | 12 | 200 | found, **pressed: true**, state `expanded` | `Search the site` (type) | `Exact match` | false |
| `overlay-escape.p2` | 13 | 200 | found, **pressed: true**, state `expanded` | `Search the site` (type) | `Exact match` | false |
| `dialog-escape.p1` | 12 | 200 | found, **pressed: true**, state `null` | none | both | false |
| `dialog-escape.p2` | 13 | 200 | found, **pressed: true**, state `null` | none | both | false |
| `overlay-control.p1`, `.p2` | 12, 13 | 500 | no record | - | - | - |
| `dialog-control.p1`, `.p2` | 12, 13 | 500 | no record | - | - | - |

All four 500s are fault `page-typed-into`.

## What is certain, and what is not

Certain: on real NVDA, with a form behind a collapsed "Show search" button, `interaction.formFill.open.pressed` is
`true` in all four Escape-closing captures, and on both `overlay-escape` ones it also reads `state: "expanded"`.
This is the ticket's Done-when line, and it holds on the worker the fleet runs now. A11-748's job
`fj-20261220T021712Z-2a020f` read the same `pressed: true` on older worker code `2d23761c8586acb1`.

Not met, so reported and not hidden:

- `dialog-escape` still fills nothing (`unbound` both fields) and `overlay-escape` fills one of two (`Exact match`
  unbound). The panel opens, but the configured pass does not complete the form. That is not a bar of this ticket.
- The `*-control` pages still fail `page-typed-into` on this code, in both passes on both boxes. A11-773 asked for a
  re-capture on a release carrying its fix; this job does **not** show A11-773's bars (two fields `filled`,
  `submitted: true`, no `page-typed-into`), so either the fix is not in this worker code or it does not hold on these
  pages. Which one is not read here. It is reported through `found-on-path.json`.
- Not read: the release number of the worker code (above), and anything about a user of a published Action release,
  who still gets worker 0.13.13 (the newest release, 0.10.22, predates `open:`).
