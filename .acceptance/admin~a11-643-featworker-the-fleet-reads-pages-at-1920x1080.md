The capture window is a maximised 1920x1080 window (was 1024x768), and focusing the browser keeps it maximised: the focus script called `SW_RESTORE`, which would have shrunk a maximised window before every capture. Step 1 of 3 of A11-643; the fleet's display, the worker pin and the fleet reading are steps 2 and 3, in `a11ign/control`.

Acceptance:
```bash
pnpm install --frozen-lockfile
pnpm exec rstest run src/browser-args.test.ts src/window-focus.test.ts
```

Result: both files pass. On `main`'s `src/browsers.ts` and `src/window-focus.ts`, 4 of their tests fail (the Edge command line, maximised in every browser, the pinned size, and the focus script).
