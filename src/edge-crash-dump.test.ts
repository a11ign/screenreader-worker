/** A11-1183: what is read from a crashed Edge's dump, over dumps built here and real folders. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dumpFolder, NO_DUMP, parseMinidump, readEdgeDump, UNREADABLE_DUMP } from "./edge-crash-dump.ts";
import { EDGE_DLL, STAND_IN_FACTS, standInDump } from "./edge-crash-dump-stand-in.ts";
import { WORKER_FILES } from "./worker-files.ts";

function profile(dumps: Record<string, Buffer>) {
  const dir = mkdtempSync(join(tmpdir(), "edge-dump-"));
  mkdirSync(dumpFolder(dir), { recursive: true });
  for (const [name, bytes] of Object.entries(dumps)) writeFileSync(join(dumpFolder(dir), name), bytes);
  return dir;
}
const readOf = async (dumps: Record<string, Buffer>) => {
  const profileDir = profile(dumps);
  try { return await readEdgeDump({ profileDir, pid: 9, appearMs: 0 }); } finally { rmSync(profileDir, { recursive: true, force: true }); }
};

test("an address in a module gives its base name, its version and the offset, and nothing of its path", async () => {
  assert.deepEqual(await readOf({ "a.dmp": standInDump() }), STAND_IN_FACTS);
  assert.ok(WORKER_FILES.includes("edge-crash-dump.ts"), "deployed with the worker");
});

test("the dumps are Crashpad's, under the profile", () => {
  assert.equal(dumpFolder("p"), join("p", "Crashpad", "reports"));
});

test("an address in no module is read, with no module", async () => {
  for (const address of [EDGE_DLL.base - 1n, EDGE_DLL.base + BigInt(EDGE_DLL.size)]) {
    assert.deepEqual(await readOf({ "a.dmp": standInDump({ address }) }),
      { dump: "read", exceptionCode: "0xc0000005", module: null, moduleVersion: null, offset: null });
  }
  assert.equal((await readOf({ "a.dmp": standInDump({ address: EDGE_DLL.base }) })).offset, "0x0");
});

test("a module list that ends where the file does is read", () => {
  assert.equal(parseMinidump(standInDump({ modules: [] }), 9).crash!.dump, "read");
});

test("a value of another shape, or a module with no version, is not known", async () => {
  const odd = { ...EDGE_DLL, path: "C:\\x\\a module with spaces.dll", version: undefined };
  assert.deepEqual(await readOf({ "a.dmp": standInDump({ modules: [odd] }) }), { ...STAND_IN_FACTS, module: null, moduleVersion: null });
});

test("another process's dump is never taken for the browser's", async () => {
  const renderer = standInDump({ pid: 10, code: 0x80000003 });
  assert.deepEqual(await readOf({ "a.dmp": renderer }), NO_DUMP);
  assert.deepEqual(await readOf({ "a.dmp": renderer, "b.dmp": standInDump() }), STAND_IN_FACTS);
  assert.deepEqual(await readOf({ "a.dmp": standInDump({ pid: null }) }), UNREADABLE_DUMP, "a dump that names no process cannot be told from it");
});

test("a dump the browser asked for and ran on from is not its crash", async () => {
  const asked = standInDump({ code: 0x0517a7ed });
  assert.deepEqual(await readOf({ "a.dmp": asked }), NO_DUMP);
  assert.deepEqual(await readOf({ "a.dmp": asked, "b.dmp": standInDump() }), STAND_IN_FACTS);
});

test("no folder, no dump and no process ID are all 'none'", async () => {
  assert.deepEqual(await readOf({}), NO_DUMP);
  assert.deepEqual(await readOf({ "a.txt": standInDump() }), NO_DUMP);
  assert.deepEqual(await readEdgeDump({ profileDir: join(tmpdir(), "no-such-profile"), pid: 9, appearMs: 0 }), NO_DUMP);
  let looked = 0;
  const counted = { list: async (): Promise<string[]> => { looked += 1; return []; }, read: async () => Buffer.alloc(0) };
  assert.deepEqual(await readEdgeDump({ profileDir: "x", pid: undefined, files: counted, appearMs: 0 }), NO_DUMP);
  assert.equal(looked, 0, "no process to look for");
});

test("a dump cut at any length never throws, and is read only when whole enough", async () => {
  const whole = standInDump();
  for (let length = 0; length < whole.length; length += 1) {
    const { crash } = parseMinidump(whole.subarray(0, length), 9);
    if (crash && crash.dump === "read") assert.equal(crash.exceptionCode, "0xc0000005", `cut at ${length}`);
  }
  assert.deepEqual(await readOf({ "a.dmp": whole.subarray(0, 40) }), UNREADABLE_DUMP);
});

test("a count or an offset that points outside the file is unreadable", () => {
  const broken = (change: (file: Buffer) => void) => {
    const file = standInDump();
    change(file);
    return parseMinidump(file, 9).crash;
  };
  const moduleList = standInDump().readUInt32LE(32 + 24 + 8);
  assert.equal(broken((f) => f.writeUInt32LE(0xffffffff, 8)), null, "the stream count: whose dump it is cannot be said");
  assert.deepEqual(broken((f) => f.writeUInt32LE(0xfffff, moduleList)), UNREADABLE_DUMP);
  assert.deepEqual(broken((f) => f.writeUInt32LE(0xfffffff0, moduleList + 4 + 20)), UNREADABLE_DUMP, "where a module's name is");
  assert.deepEqual(broken((f) => f.writeUInt32LE(0xfffffff0, f.readUInt32LE(moduleList + 4 + 20))), UNREADABLE_DUMP, "how long a module's name is");
  assert.deepEqual(broken((f) => f.writeUInt32LE(0xfffffff0, 32 + 12 + 8)), UNREADABLE_DUMP, "the exception stream");
});

test("a dump that appears after the process has ended is waited for", async () => {
  const profileDir = profile({});
  const reading = readEdgeDump({ profileDir, pid: 9, appearMs: 2_000 });
  setTimeout(() => writeFileSync(join(dumpFolder(profileDir), "late.dmp"), standInDump()), 50);
  assert.deepEqual(await reading, STAND_IN_FACTS);
  rmSync(profileDir, { recursive: true, force: true });
});

test("a read that hangs ends at its limit, and one that fails is not thrown", async () => {
  const hung = { list: () => new Promise<string[]>(() => undefined), read: async () => Buffer.alloc(0) };
  assert.deepEqual(await readEdgeDump({ profileDir: "x", pid: 9, files: hung, limitMs: 20 }), UNREADABLE_DUMP);
  const refused = { list: async () => ["a.dmp"], read: async (): Promise<Buffer> => { throw new Error("locked"); } };
  assert.deepEqual(await readEdgeDump({ profileDir: "x", pid: 9, files: refused, appearMs: 0 }), UNREADABLE_DUMP);
});
