---
"@a11ign/screenreader-worker": patch
---

The structure sweeps run in the order of their value and each takes its own share of what is left of the sweep budget (A11-724): heading, landmark, link, formField, list, frame, then graphic last. On v0.22.11 the form-field and graphic sweeps spent the budget and the link, list and frame sweeps each ended on the deadline with nothing found, on every capture. A sweep cut at its own share carries `cutByShare: true`; `cutByReserve` now means the walk's reserve cut it. The focus reset puts the walk at the document start on every pass, whether or not a modal is open: it no longer anchors inside an open dialog (`scope` is always `"document"`; `dialogAtStart` still records the dialog). No change to the walk's reserve, the budgets, `MAX_TAB_STOPS` or `CAPTURE_PROTOCOL_VERSION`.
