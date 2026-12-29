# guidepup's NVDA is asked for its mode with NVDA+Space, and answers with its sound (A11-1117, step 1)

The proof of browse mode presses NVDA+Space without waiting for speech and reads NVDA's mode sound from the socket
(`src/mode-sound.ts`). NVDA+F5 is left only to the refresh of a reused window. A failure says `focus-mode`, `no-buffer`,
`not-asked` or `answer-outdated`. No NVDA ran this change: the boxes are step 2.

Acceptance:

```bash
pnpm exec rstest run src/mode-sound src/browse-mode-proof src/browse-buffer-refresh src/guidepup-queue src/start-dialog-stays-open src/press-last src/sealed-modal-capture
pnpm run typecheck
```
