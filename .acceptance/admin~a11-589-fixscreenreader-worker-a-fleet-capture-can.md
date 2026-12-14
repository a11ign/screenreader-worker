A fleet capture now reads the page as loaded (a11ign, A11-589). The disclosure probe presses a button it opened a second
time, so the Tab walk is of the page a visitor was shown, and `observed.focusOrder.leftOpen` names what could not be
shown closed. A capture whose foreground another window took is retaken on arrival, and ends `foreign-window` if it
cannot be. `CAPTURE_PROTOCOL_VERSION` moves to 25. What NVDA and Edge do on a real desktop is unchecked here: it needs
the released worker on the fleet.

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm run build
# the disclosure is closed or named, and the foreign window is retaken or refused
pnpm exec rstest run src/disclosure-restore.test.ts src/foreign-window.test.ts src/window-focus.test.ts src/record-what-was-asked.test.ts
pnpm run lint
pnpm run typecheck
# the whole suite is the `gate` check's `checks` job
```
