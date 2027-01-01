/** A11-801: the server sets a failed attempt aside before the retry and answers with the field, success and failure. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { WORKER_FILES } from "./worker-files.ts";

const server = readFileSync(resolve(import.meta.dirname, "server.ts"), "utf8");

test("the failed attempt's marks are moved only once the retry has ended, success or failure", () => {
  assert.match(server, /try \{\n\s+return await attemptCapture[\s\S]{0,200}\} finally \{[\s\S]{0,200}setAsideFailedAttempt\(opts\.diagnosticsSink, \{ from: failed\.firstMark, to: retryStart \}/);
  assert.match(server, /const result = await retryAndSetAside\(url, opts, \{ firstMark, startedAtMs, error, earlier \}\)/);
});
test("both answers carry earlierAttempts", () => {
  assert.match(server, /\.\.\.earlierAttemptsField\(earlierAttempts\),\n\s+\.\.\.result|\.\.\.result,\n\s+\.\.\.earlierAttemptsField\(earlierAttempts\)/);
  assert.match(server, /answer\(500, \{ \.\.\.failureAnswer\(e, marks\), \.\.\.earlierAttemptsField\(earlierAttempts\) \}\)/);
});
test("the guest runs both new files", () => {
  for (const file of ["stale-screen-reader.ts", "earlier-attempts.ts"]) assert.ok((WORKER_FILES as readonly string[]).includes(file), file);
});
