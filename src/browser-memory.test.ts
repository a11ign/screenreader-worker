/**
 * The browser memory reader (A11-650): the parser, the capture-profile filter and `overLimit`.
 *
 * Fed canned `Win32_Process` output, so no Edge or PowerShell is needed. The profile filter is the part that
 * must not be wrong: a guest's other Edge is not ours to end.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import {
  captureProfileProcesses, createBrowserMemoryWatch, describeOver, limitFromEnv, overLimit, parseProcessList,
  programsByName, readBrowserProcesses,
} from "./browser-memory.ts";

const PROFILE = "C:\\Users\\a11y\\AppData\\Local\\a11y-witness\\edge-profile";
const MB = 1024 * 1024;
const raw = (ProcessId: number, mb: number, CommandLine: string) => ({ ProcessId, WorkingSetSize: mb * MB, CommandLine });
const ours = (type: string) => `"msedge.exe" --type=${type} --user-data-dir="${PROFILE}" --lang=en-US`;
/** An entry as the listing gives it: with its image name, and a command line for the browser's image only. */
const named = (Name: string, ProcessId: number, mb: number, CommandLine: string | null = null) =>
  ({ ProcessId, Name, WorkingSetSize: mb * MB, CommandLine });

test("one process, several, and none are all read: ConvertTo-Json writes three shapes", () => {
  assert.deepEqual(parseProcessList(""), []);
  assert.deepEqual(parseProcessList(JSON.stringify(raw(1, 10, "a"))).length, 1);
  assert.equal(parseProcessList(JSON.stringify([raw(1, 10, "a"), raw(2, 20, "b")])).length, 2);
});

test("only the capture profile's processes are kept, with their type, PID and MB", () => {
  const list = [
    raw(10, 5300, ours("renderer")),
    raw(11, 300, `"msedge.exe" --user-data-dir="${PROFILE}" --remote-debugging-port=9222`),
    raw(12, 900, `"msedge.exe" --type=renderer --user-data-dir="C:\\Users\\someone\\Edge Default"`),
    raw(13, 100, ""),
  ];
  assert.deepEqual(captureProfileProcesses(list, PROFILE), [
    { pid: 10, type: "renderer", mb: 5300 },
    { pid: 11, type: "browser", mb: 300 },
  ]);
});

test("the profile match ignores case and slash direction, as Windows paths do", () => {
  const list = [raw(1, 50, `"msedge.exe" --user-data-dir="${PROFILE.toLowerCase().replace(/\\/g, "/")}"`)];
  assert.equal(captureProfileProcesses(list, PROFILE).length, 1);
});

test("overLimit returns what is over, largest first, of any type", () => {
  const processes = [
    { pid: 1, type: "renderer", mb: 2048 }, { pid: 2, type: "gpu-process", mb: 3000 },
    { pid: 3, type: "renderer", mb: 5300 }, { pid: 4, type: "browser", mb: 200 },
  ];
  assert.deepEqual(overLimit(processes, 2048).map((p) => p.pid), [3, 2], "the limit itself is not over it");
  assert.equal(describeOver(overLimit(processes, 2048), 2048),
    "renderer process 3 at 5300 MB, gpu-process process 2 at 3000 MB (limit 2048 MB)");
});

test("the reader asks for the preset's image and reports instead of throwing", async () => {
  const commands: string[] = [];
  const ok = await readBrowserProcesses({
    image: "msedge.exe", profileDir: PROFILE,
    run: async (command) => { commands.push(command); return { ok: true, stdout: JSON.stringify([named("msedge.exe", 10, 5300, ours("renderer"))]) }; },
  });
  assert.deepEqual(ok, { ok: true, processes: [{ pid: 10, type: "renderer", mb: 5300 }], programs: [{ name: "msedge.exe", mb: 5300, count: 1 }] });
  assert.equal(commands.length, 1, "one PowerShell call");
  assert.match(commands[0], /^Get-CimInstance Win32_Process \| /, "every process is listed: no name filter");
  assert.match(commands[0], /if\(\$_\.Name -eq 'msedge\.exe'\)\{\$_\.CommandLine\}/, "only the browser's command lines are carried");

  const failed = await readBrowserProcesses({ image: "msedge.exe", profileDir: PROFILE, run: async () => ({ ok: false, reason: "timed out", stdout: "" }) });
  assert.deepEqual(failed, { ok: false, reason: "timed out" });
  const garbled = await readBrowserProcesses({ image: "msedge.exe", profileDir: PROFILE, run: async () => ({ ok: true, stdout: "{not json" }) });
  assert.equal(garbled.ok, false);
  const refused = await readBrowserProcesses({ image: "x'; calc; '", profileDir: PROFILE, run: async () => assert.fail("must not run") });
  assert.equal(refused.ok, false, "an image name is interpolated into a command, so an odd one is refused");
});

test("programs are summed by image name, largest first, and an entry with no name or size is left out", () => {
  const list = [
    named("node.exe", 1, 120), named("msedge.exe", 2, 300), named("nvda.exe", 3, 200), named("msedge.exe", 4, 500),
    { ProcessId: 5, WorkingSetSize: MB }, { ProcessId: 6, Name: "x.exe" }, named("", 7, 50), { Name: 8, WorkingSetSize: MB },
  ];
  assert.deepEqual(programsByName(list), [
    { name: "msedge.exe", mb: 800, count: 2 }, { name: "nvda.exe", mb: 200, count: 1 }, { name: "node.exe", mb: 120, count: 1 },
  ]);
});

test("another person's Edge is in programs and never in processes, nor is another program naming the profile", async () => {
  const reading = await readBrowserProcesses({ image: "msedge.exe", profileDir: PROFILE, run: async () => ({ ok: true, stdout: JSON.stringify([
    named("MSEdge.exe", 10, 300, ours("renderer")),
    named("msedge.exe", 11, 900, `"msedge.exe" --type=renderer --user-data-dir="C:\\Users\\someone\\Edge Default"`),
    named("tool.exe", 12, 4000, `tool.exe ${PROFILE}`),
  ]) }) });
  assert.ok(reading.ok);
  assert.deepEqual(reading.processes.map((p) => p.pid), [10]);
  assert.deepEqual(reading.programs.map((p) => [p.name, p.mb]), [["tool.exe", 4000], ["msedge.exe", 900], ["MSEdge.exe", 300]]);
});

test("the watch holds the last sample with its age, never two reads at once, and an unreadable list is unknown", async () => {
  let at = 1_000;
  let reads = 0;
  let next: Awaited<ReturnType<typeof readBrowserProcesses>> = { ok: true, processes: [{ pid: 3, type: "renderer", mb: 5300 }],
    programs: [{ name: "msedge.exe", mb: 6000, count: 8 }, { name: "nvda.exe", mb: 200, count: 1 }] };
  const watch = createBrowserMemoryWatch({ limitMb: 2048, now: () => at, read: async () => { reads += 1; return next; } });
  assert.equal(watch.current(), null, "no sample yet is null, not zero");

  const [a, b] = await Promise.all([watch.sample(), watch.sample()]);
  assert.equal(reads, 1, "two callers share one PowerShell call");
  assert.equal(a, b);
  assert.deepEqual(a.over, [{ pid: 3, type: "renderer", mb: 5300 }]);

  at += 4_000;
  assert.deepEqual(watch.current(), {
    checkedMsAgo: 4_000, largestProcessMb: 5300, processCount: 1, largestProgram: { name: "msedge.exe", mb: 6000 }, error: null,
  });

  next = { ok: false, reason: "timed out" };
  const unreadable = await watch.sample();
  assert.deepEqual(unreadable.over, [], "an unreadable list names nothing over the limit");
  assert.equal(watch.current()?.error, "timed out");
  assert.equal(watch.current()?.largestProgram, null, "a failed reading names no program, not the last one");
});

test("a limit from the environment must be a positive number, else the default holds", () => {
  assert.equal(limitFromEnv("X", 2048, { X: "1024" }), 1024);
  for (const bad of ["", "abc", "0", "-5"]) assert.equal(limitFromEnv("X", 2048, { X: bad }), 2048, bad);
  assert.equal(limitFromEnv("X", 2048, {}), 2048);
});
