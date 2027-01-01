/** A11-1161: what the look keeps of what its script prints, and that it ends in time and never throws. The script runs on Windows: see the Windows test. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { lookAtEdgeThread, lookScript, proveEdgeLook, readLook } from "./edge-thread-look.ts";

const printed = (value: unknown) => async () => ({ ok: true as const, stdout: `${JSON.stringify(value)}\r\n` });
const windows = { platform: "win32" as const };

test("the mark holds closed words and process names only, whatever the script prints beside them", () => {
  const look = readLook(JSON.stringify({
    hung: true, cycle: false, title: "Secret - Edge",
    chain: [
      { type: 8, status: 3, process: "msedge", pid: 41, thread: 42 },
      { type: 2, status: 3, process: "My Page Title", objectName: "\\BaseNamedObjects\\https://secret.example" },
      { type: 8, status: 2, process: "nvda", url: "https://secret.example" },
      { type: 99, status: 0, process: "x" },
      { type: 8, status: 2, process: "https://secret.example/page" },
    ],
  }), 12);
  assert.deepEqual(look, {
    ok: true, ms: 12, hung: true, cycle: false, endsAt: null,
    chain: [
      { kind: "thread", status: "blocked", process: "msedge" },
      { kind: "send-message", status: "blocked" },
      { kind: "thread", status: "running", process: "nvda" },
      { kind: "unknown", status: "unknown" },
      { kind: "thread", status: "running" },
    ],
  });
});

test("the wait ends at the last thread beyond Edge's own, and at null when there is none", () => {
  const ends = (chain: unknown[]) => { const look = readLook(JSON.stringify({ hung: false, cycle: false, chain }), 0); return look.ok ? look.endsAt : "failed"; };
  const edge = { type: 8, status: 3, process: "msedge" };
  assert.equal(ends([edge, { type: 2, status: 3 }, { type: 8, status: 2, process: "helper" }]), "helper");
  assert.equal(ends([edge, { type: 6, status: 3 }]), null);
  assert.equal(ends([edge]), null);
});

test("a chain is cut at Windows' 16 links", () => {
  const look = readLook(JSON.stringify({ hung: false, cycle: true, chain: Array.from({ length: 30 }, () => ({ type: 1, status: 6 })) }), 0);
  assert.equal(look.ok && look.chain.length, 16);
});

test("a script that fails, hangs, prints rubbish or finds no window is a value with its word", async () => {
  const word = async (run: NonNullable<Parameters<typeof lookAtEdgeThread>[1]>["run"], timeoutMs?: number) => {
    const look = await lookAtEdgeThread(1, { run, timeoutMs, ...windows });
    return look.ok ? "ok" : look.reason;
  };
  assert.equal(await word(async () => ({ ok: false, reason: "C# did not compile at secret", stdout: "" })), "failed");
  assert.equal(await word(async () => ({ ok: false, reason: "timed out after 5000ms", stdout: "" })), "timed-out");
  assert.equal(await word(() => new Promise(() => undefined), 20), "timed-out");
  assert.equal(await word(async () => { throw new Error("no"); }), "failed");
  assert.equal(await word(async () => ({ ok: true, stdout: "Add-Type : secret" })), "unreadable");
  assert.equal(await word(printed({ hung: "yes" })), "unreadable");
  assert.equal(await word(printed({ hung: true, chain: [] })), "unreadable");
  assert.equal(await word(printed(null)), "unreadable");
  assert.equal(await word(printed({ reason: "no-window" })), "no-window");
  assert.equal(await word(printed({ reason: "anything else" })), "unreadable");
});

test("off Windows nothing is run", async () => {
  let ran = 0;
  const look = await lookAtEdgeThread(1, { platform: "linux", run: async () => { ran += 1; return { ok: true, stdout: "" }; } });
  assert.deepEqual([look.ok, look.ok ? null : look.reason, ran], [false, "not-windows", 0]);
});

test("the script looks for the browser asked for, within the 5 s limit", async () => {
  let asked: unknown[] = [];
  await lookAtEdgeThread(4321, { ...windows, run: async (command, options) => { asked = [command, options]; return { ok: true, stdout: "" }; } });
  assert.deepEqual(asked, [lookScript(4321), { timeoutMs: 5_000 }]);
  assert.match(lookScript(4321), /::Look\(4321\)\n$/);
});

test("the start-up run says it is ready when the script runs and finds no window, and why when it does not", async () => {
  const lines: string[] = [];
  await proveEdgeLook((line) => lines.push(line), { ...windows, run: printed({ reason: "no-window" }) });
  await proveEdgeLook((line) => lines.push(line), { ...windows, run: async () => ({ ok: false, reason: "x", stdout: "" }) });
  assert.match(lines[0]!, /^edge thread look: ready, \d+ ms$/);
  assert.match(lines[1]!, /^edge thread look: failed after \d+ ms$/);
});
