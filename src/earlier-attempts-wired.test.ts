/** A11-801: the server sets a failed attempt aside before the retry and answers with the field, success and failure. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { WORKER_FILES } from "./worker-files.ts";

const server = readFileSync(resolve(import.meta.dirname, "server.ts"), "utf8");

test("the retry runs after the failed attempt's marks are moved", () => {
  assert.match(server, /setAsideFailedAttempt\(opts\.diagnosticsSink, firstMark, error, earlier\);[\s\S]{0,300}const result = await withHardTimeout/);
});
test("both answers carry earlierAttempts", () => {
  assert.match(server, /\.\.\.earlierAttemptsField\(earlierAttempts\),\n\s+\.\.\.result|\.\.\.result,\n\s+\.\.\.earlierAttemptsField\(earlierAttempts\)/);
  assert.match(server, /answer\(500, \{ \.\.\.failureAnswer\(e, marks\), \.\.\.earlierAttemptsField\(earlierAttempts\) \}\)/);
});
test("the guest runs both new files", () => {
  for (const file of ["stale-screen-reader.ts", "earlier-attempts.ts"]) assert.ok((WORKER_FILES as readonly string[]).includes(file), file);
});
