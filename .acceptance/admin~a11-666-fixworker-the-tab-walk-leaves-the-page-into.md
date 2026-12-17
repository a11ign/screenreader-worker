Closes A11-666

The Tab walk ends where focus leaves the page, ends a lap by element identity, starts from the document start, and says why an empty walk is empty. The pure decisions are in `src/tab-walk.ts`; the CDP reads and the reset script are in `src/browser-session.ts`; `probeFocusOrder` and `walkTabOrder` in `src/capture-probes.ts` call them. The fleet job over the 61 dev pages is an After-merge check.

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm exec rstest run src/tab-walk.test.ts src/focus-walk-document.test.ts src/tab-probe-start-position.test.ts src/disclosure-restore.test.ts
pnpm exec tsc --noEmit
pnpm exec eslint src/tab-walk.ts src/tab-walk.test.ts src/browser-session.ts src/capture-probes.ts src/capture-pure.ts
grep -q 'CAPTURE_PROTOCOL_VERSION = 26' src/protocol-version.ts
grep -q '"tab-walk.ts"' src/worker-files.ts
```
