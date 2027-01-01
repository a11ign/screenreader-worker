/** What is read from NVDA's own log at a freeze. The log's shape is NVDA 2026.3.2's (`watchdog.py`, `logHandler.py`). */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { frozenStackIn, readFrozenStack } from "./nvda-frozen-stack.ts";

const frozen = (seconds: string, main: string[]) => `ERROR - watchdog.waitForFreezeRecovery (16:09:01.000) - watchdog (6120):
Core frozen in stack! (${seconds} seconds)
INFO - watchdog.waitForFreezeRecovery (16:09:01.002) - watchdog (6120):
Listing stacks for Python threads:
Python stack for thread 6120 (watchdog):
  File "threading.pyc", line 1002, in _bootstrap
  File "watchdog.pyc", line 163, in _watcher

Python stack for thread 6992 (MainThread):
${main.join("\n")}

INFO - external:globalPlugins.x (16:09:01.010) - Dummy-1 (7000):
  File "after.pyc", line 1, in not_part_of_it
`;
const EARLIER = ['  File "core.pyc", line 10, in main', '  File "early.pyc", line 11, in before'];
const LATER = ['  File "core.pyc", line 1028, in main', String.raw`  File "C:\Users\someone\config\addons\x\globalPlugins\nvdaSpeechStream\__init__.py", line 700, in _read`, '    words = page.text("a secret of the page")',
  '  File "virtualBuffers\\__init__.pyc", line 90, in <lambda>'];

test("the last freeze is told: each thread by name, with modules, lines and functions alone", () => {
  const stack = frozenStackIn(frozen("15.5", EARLIER) + frozen("30.6", LATER));
  assert.deepEqual(stack, {
    found: true, frozenSeconds: 30.6,
    threads: [
      { name: "watchdog", frames: ["threading.pyc:1002 _bootstrap", "watchdog.pyc:163 _watcher"] },
      { name: "MainThread", frames: ["core.pyc:1028 main", "nvdaSpeechStream/__init__.py:700 _read", "virtualBuffers/__init__.pyc:90 <lambda>"] },
    ],
  });
  assert.doesNotMatch(JSON.stringify(stack), /secret|someone|Users/);
});

test("a deep stack keeps its innermost frames", () => {
  const deep = Array.from({ length: 80 }, (_, line) => `  File "deep.pyc", line ${line}, in step`);
  const stack = frozenStackIn(frozen("15.1", deep));
  assert.ok(stack.found);
  const { frames } = stack.threads[1]!;
  assert.equal(frames.length, 30);
  assert.equal(frames.at(-1), "deep.pyc:79 step");
});

test("a log with no freeze, a freeze with no stacks and no log at all are three answers", () => {
  assert.deepEqual(frozenStackIn("INFO - core.main (16:00:00.000) - MainThread (1):\nStarting\n"), { found: false, reason: "not-frozen" });
  assert.deepEqual(frozenStackIn("Core frozen in stack! (15.0 seconds)\n"), { found: false, reason: "unreadable" });
  assert.deepEqual(readFrozenStack(join(tmpdir(), "no-such-folder", "nvda.log")), { found: false, reason: "no-log" });
});

test("a log that the configuration turned off is not taken for an NVDA that was well", () => {
  // The whole log of a frozen NVDA of ours, a11y-worker-15, 30 December 2026: a level of OFF was read from nvda.ini at the last line.
  const off = `INFO - __main__ (17:30:00.936) - MainThread (4092):
Starting NVDA version 2026.3.2 AMD64
INFO - config.ConfigManager._loadConfig (17:30:01.007) - MainThread (4092):
Loading config: nvda.ini
`;
  const on = `${off}INFO - core.main (17:30:01.200) - MainThread (4092):\nUsing Python version 3.13.12\n`;
  assert.deepEqual(frozenStackIn(off), { found: false, reason: "log-off" });
  assert.deepEqual(frozenStackIn(on), { found: false, reason: "not-frozen" });
});

test("a log that is there and cannot be read is not said to be missing", () => {
  const folder = mkdtempSync(join(tmpdir(), "nvda-stack-")); // a folder in the log's place: opening or reading it fails on every system
  try {
    assert.deepEqual(readFrozenStack(folder), { found: false, reason: "unreadable" });
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("only the end of a long log is read", () => {
  const folder = mkdtempSync(join(tmpdir(), "nvda-stack-"));
  try {
    const path = join(folder, "nvda.log");
    writeFileSync(path, "IO - speech\n".repeat(60_000) + frozen("45.2", LATER));
    const stack = readFrozenStack(path);
    assert.ok(stack.found);
    assert.equal(stack.frozenSeconds, 45.2);
  } finally {
    rmSync(folder, { recursive: true });
  }
});
