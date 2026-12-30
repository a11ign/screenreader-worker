# A11-1160, step 1 of 2: the release says which fields a capture request may hold

`dist/request-fields.mjs` gives the list. The test sends one request to the real `POST /capture` and holds the list to the fields it reads.
Nothing refuses a request by it yet: that is step 2, in `a11ign/control`.

Acceptance:

```bash
pnpm exec rstest run src/request-fields.test.ts
pnpm run typecheck
pnpm run build
node -e 'import("./dist/request-fields.mjs").then((m) => process.exit(m.CAPTURE_REQUEST_FIELDS.includes("steps") && !m.CAPTURE_REQUEST_FIELDS.includes("maxMs") ? 0 : 1))'
```
