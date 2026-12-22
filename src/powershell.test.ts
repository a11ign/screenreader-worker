/**
 * The shared PowerShell helper asks for UTF-8 output (A11-860).
 *
 * WHICH HALF EACH TEST PROVES. A stub `powershell.exe` shows what the helper sends, on any platform but Windows. Only real
 * Windows PowerShell 5.1 writes redirected output in the console's code page, so the round trip runs on Windows alone
 * (`pwsh` on Linux already writes UTF-8 and cannot show the defect).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { powershell } from "./powershell.ts";

const onWindows = process.platform === "win32";
const needsStub = { skip: onWindows ? "a shell script cannot stand in for powershell.exe on Windows" : false };
const needsWindows = { skip: onWindows ? false : "needs Windows PowerShell 5.1" };

/** Runs `body` with a `powershell.exe` first on `PATH` that is this shell script. */
async function withStubPowershell(script: string, body: () => Promise<void>): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "stub-powershell-"));
  const stub = join(folder, "powershell.exe");
  writeFileSync(stub, `#!/bin/sh\n${script}\n`);
  chmodSync(stub, 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${folder}${delimiter}${path}`;
  try {
    await body();
  } finally {
    process.env.PATH = path;
    rmSync(folder, { recursive: true, force: true });
  }
}

test("the command sent asks for UTF-8 without a byte order mark first, then runs the caller's unchanged", needsStub, async () => {
  const command = "$a = 'é'\n$a; exit 0";
  // Echoes the last argument, which is what followed `-Command`.
  await withStubPowershell('for last; do :; done\nprintf %s "$last"', async () => {
    assert.deepEqual(await powershell(command), {
      ok: true,
      stdout: `try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }\n${command}`,
    });
  });
});

test("a failing PowerShell is reported with its stderr, not thrown", needsStub, async () => {
  await withStubPowershell("echo 'the thing broke' >&2\nexit 1", async () => {
    assert.deepEqual(await powershell("anything"), { ok: false, reason: "the thing broke", stdout: "" });
  });
});

test("a silent failure is reported by the caller's command, not by what the helper put in front", needsStub, async () => {
  await withStubPowershell("exit 1", async () => {
    const result = await powershell("the-callers-command");
    assert.match(result.ok ? "" : result.reason, /^Command failed: powershell\.exe -NoProfile -NonInteractive -Command the-callers-command/);
  });
});

/** A cold `powershell.exe` on a hosted runner can take longer than the worker's own bound. */
const COLD_START_MS = 30_000;

test("real Windows PowerShell returns non-ASCII text as it was written", needsWindows, async () => {
  // Built inside PowerShell from code points, so the command line itself is ASCII. U+65E5 is in no OEM code page.
  const result = await powershell('"$([char]0x00E9)$([char]0x2014)$([char]0x65E5)"', { timeoutMs: COLD_START_MS });
  assert.equal(result.ok, true, result.ok ? "" : result.reason);
  assert.equal(result.stdout.replace(/\r?\n$/, ""), "\u00e9\u2014\u65e5");
});

test("a command that throws on real Windows PowerShell is still a failure", needsWindows, async () => {
  const result = await powershell("throw 'the thing broke'", { timeoutMs: COLD_START_MS });
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.reason, /the thing broke/);
});
