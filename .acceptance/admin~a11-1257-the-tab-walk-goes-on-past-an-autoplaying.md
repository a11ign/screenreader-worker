The Tab walk names a stop inside a media, date or time control, or a closed component, by the part that has the focus, so it goes past the control where it ended `stalled` after three stops: `src/browser-session.ts`, capture protocol 71 (A11-1257, step 2 of 2).

Acceptance:

```bash
npx rstest run src/tab-walk-inner-parts-chromium.test.ts
npx rstest run src/focused-identity.test.ts
```

The first drives real Tab presses in a real Chromium and skips, saying so, where none can start.
