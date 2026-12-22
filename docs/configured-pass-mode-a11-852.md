# The configured pass and NVDA's mode, read on real NVDA (A11-852)

The four `src/fixtures/escape-closes-panel/` pages, two captures each, on one box, before and after the fix of
[PR 188](https://github.com/a11ign/screenreader-worker/pull/188). Every case asks for `open: "Show search"`, fields
`Search the site` (type `kites`) and `Exact match` (check), and `submit: "Search"`. **Measured** means read in the saved
records of the jobs named here.

## Cause

The pass sent Escape without knowing NVDA's mode. NVDA's source (`release-2026.1.1` and `release-2026.3.2`) says:

- `globalCommands.py`, `script_toggleVirtualBufferPassThrough` (NVDA+Space): turning focus mode on by hand also sets
  `disableAutoPassThrough`.
- `browseMode.py`, `script_disablePassThrough` (Escape): with `disableAutoPassThrough` set, or in browse mode, the Escape
  goes to the page and the mode does not change.
- `browseMode.py`, `shouldPassThrough`: landing by quick navigation never turns focus mode on.

So the Escape after a fill left NVDA in focus mode and reached the page (the next `f` was typed, or the panel closed), and
a second Escape on a field that still had DOM focus closed the dialog. The fix leaves a fill by the same NVDA+Space that
entered it, sends Escape at most once per focus move, and sends none on landing.

## The runs, 2026-12-22

All on `a11y-worker-8`: Windows 26300.9711, Edge 156.0.4314.42, NVDA 2026.3.2.

| run | release | worker code | capture protocol | job |
| --- | --- | --- | --- | --- |
| baseline | 0.26.0 (the fleet's pin) | `5936b67530156a24` | 41 | `fj-20261222T171237Z-164d4b` |
| trial | 0.26.6 | `173b64aa4c308dfa` | 45 | `fj-20261222T174117Z-251487` |

The trial core was `d1fe84f0089445a3054d97bb41f7b729c614436d` (branch `trial/a11-852-core-worker-0.26.6` of
`a11ign/a11ign`). 0.26.6 also carries other changes than PR 188 (A11-814, A11-820, A11-848), so the two runs do not
differ in the fix alone. The marks below are what tie the result to it.

## Records (Measured)

`both` is `Search the site` and `Exact match`. "Typed" is the `pageTypedInto` entries.

| page, pass | baseline: status, filled, submitted, typed | trial: status, filled, unbound, submitted, typed |
| --- | --- | --- |
| `overlay-control` 1 | 500 `page-typed-into`, -, -, one `f` into `q` | 200, both, none, true, none |
| `overlay-control` 2 | 500 `page-typed-into`, -, -, one `f` into `q` | 200, both, none, true, none |
| `dialog-control` 1 | 500 `page-typed-into`, -, -, one `f` into `q` | 200, both, none, true, none |
| `dialog-control` 2 | 500 `page-typed-into`, -, -, one `f` into `q` | 200, both, none, true, none |
| `overlay-escape` 1 | 200, `Search the site`, false, none | 200, both, none, true, none |
| `overlay-escape` 2 | 200, `Search the site`, false, none | 200, both, none, true, none |
| `dialog-escape` 1 | 200, none, false, none | 200, both, none, true, none |
| `dialog-escape` 2 | 200, none, false, none | 200, both, none, true, none |

A11-773's bars (both fields filled, `submitted: true`, no `page-typed-into`) are met on all eight trial captures. The
baseline failed the same way as the ticket's job `fj-20261221T153453Z-0d1ab7` (NVDA 2026.1.1), so the check could fail.

Marks in the trial records:

- every fill left focus mode with `formFillFocusExit { via: "toggle" }`, twice per capture;
- on each page at least one anchor read `types` with `alreadyBrowse: true` and sent no Escape;
- on the two dialog pages one anchor read `types` with `alreadyBrowse: false` and sent one Escape;
- no capture carries `configuredWalkTyped`.

## How the runs differ from each other

The job service refuses `--cases` with `--trial`. The baseline was a cases job. The trial was a pages job of the same
eight captures in the same alternating order, with the cases' body given by `--body-json` and the pages job's own probe
defaults turned off; the pass number is a `?r=` query the page server ignores.
