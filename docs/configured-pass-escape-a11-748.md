# The configured pass's Escape presses on real NVDA (A11-748)

Fleet job `fj-20261220T021712Z-2a020f`, label `A11-748`, 2026-12-20, boxes running worker code `2d23761c8586acb1`
(before the anchor change of PR 159 was released; no `configuredEscape` marks exist in these records). Pages: the four
`src/fixtures/escape-closes-panel/` files, config `open: "Show search"`, fields `Search the site` (type) and
`Exact match` (check), `submit: "Search"`, two passes each.

| Page | Status | What the record shows |
| --- | --- | --- |
| `overlay-escape` (p1, p2) | 200 | `formFill.open.state: "expanded"`, `filled: []`, `unbound: ["Search the site", "Exact match"]`, `submitted: false` |
| `dialog-escape` (p1, p2) | 200 | `formFill.open.state: null`, `filled: []`, `unbound: [both]`, `submitted: false` |
| `overlay-control`, `dialog-control` (p1, p2) | 500 | fault `page-typed-into`: `typed "f" into input[text] q (and 151 more)` |

Certain: on real NVDA the ticket's hypothesis reproduces on both Escape-closing pages, in both passes: the panel was
opened and then nothing could be filled. Unknown: which of the five Escapes closed it (the old records carry no
`configuredEscape` marks), so the post-fill exit of `applyFill` is left unchanged.

Not understood: the control twins (same pages, no Escape handler) fail `page-typed-into` on the old worker, so with the
panel left open the old configured pass typed quick-navigation keys into the text field. That is the reverse failure and
is the first thing the after-fix capture must read.
