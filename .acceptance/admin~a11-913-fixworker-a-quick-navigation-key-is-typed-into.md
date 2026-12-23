# A11-913 step 2: NVDA proves browse mode after the probes, and a key waits for a smooth scroll to rest

After the dialog, arrow and typing probes NVDA is asked for browse mode, and a capture without the proof fails before any
further key. The focus read before a key waits until the scroll is at rest. `docs/focus-taken-mid-sweep-a11-913.md`.

Acceptance:
```bash
pnpm exec rstest run src/browse-mode-proof src/focus-taken-by-scroll src/start-dialog-stays-open src/probe-browse-mode-restore src/sealed-modal-capture src/press-last src/elements-list-browse-mode
```
