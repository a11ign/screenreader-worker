After `open:`, a panel that stays open leaves focus in its field, and a later walk's quick-navigation key landing on that field turned NVDA's focus mode on, so every later `f` was typed into it (152 keys in A11-748's job). The configured pass's walks now press through a guarded advance (`src/configured-walk-focus.ts`): on landing on the focused text field it sends NVDA's Escape, and a walk stops at the first typed key. The fake-NVDA tests prove which presses are sent; real NVDA proof needs a released worker and is a follow-up.

Acceptance:

```bash
pnpm exec rstest run src/configured-walk-focus.test.ts src/configured-walk-leaves-focus-mode.test.ts src/configured-form-keeps-the-panel-open.test.ts src/code-version.test.ts
```
