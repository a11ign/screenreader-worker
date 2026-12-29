# guidepup's NVDA is not pressed for its mode when it has said browse mode (A11-1117, step 2)

The last mode sound of an NVDA is the mode it last reported. Browse mode, or no sound since that NVDA started on a
connection that has carried speech, is the answer and no key is pressed. NVDA+Space is pressed when the last sound was
focus mode, or when the mode cannot be told. No NVDA ran this change: the boxes follow its release.

Acceptance:

```bash
pnpm exec rstest run src/mode-sound src/browse-mode-proof src/start-dialog-stays-open src/press-last src/sealed-modal-capture
pnpm run typecheck
```
