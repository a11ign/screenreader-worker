/**
 * Test files run side by side, each in a process of its own, and several give their Chromium a DevTools port made from that
 * process's id. One rule keeps two live processes on two ports. With a rule per file (an offset, another base) two processes
 * whose ids differed by the offset got the SAME port, and a test drove, stopped or waited on another test's browser (A11-1250:
 * `edge-freeze` answered a capture it had frozen, and a Tab walk went unanswered, in the merge queue).
 */
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { test } from "@rstest/core";

const SHARED = "10_000 + (process.pid % 20_000)";
const PORT_FROM_PID = /(const port =|A11Y_CDP_PORT = ).*process\.pid/;

test("every test file that makes a DevTools port from its process id uses the one rule", () => {
  const lines = globSync("**/*.test.ts", { cwd: import.meta.dirname }).flatMap((file) =>
    readFileSync(join(import.meta.dirname, file), "utf8").split("\n")
      .filter((line) => PORT_FROM_PID.test(line))
      .map((line) => ({ file, line: line.trim() })));
  assert.ok(lines.length > 10, "the ports made from process ids were found");
  assert.deepEqual(lines.filter(({ line }) => !line.includes(SHARED)), []);
});
