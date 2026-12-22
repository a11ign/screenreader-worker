Refs A11-814

Step 4 of 13: our start and stop. `src/own-nvda/lifecycle.ts` starts our NVDA build by absolute path with no shell and a new configuration folder, is ready only on the add-on's `hello` for that session, and stops with a bounded quit and then a kill of the PID it started. Nothing imports it yet, so the worker's behaviour is unchanged. No box was used and no NVDA ran: the tests use a fake process and a fake add-on on a real loopback socket.

Acceptance:

```bash
pnpm install --frozen-lockfile
pnpm exec rstest src/own-nvda
# nothing that runs on a guest imports it yet, and guidepup is untouched
! grep -rn "own-nvda" src --include='*.ts' --exclude-dir=own-nvda
pnpm run typecheck
pnpm exec eslint src/own-nvda
```
