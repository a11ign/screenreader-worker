/**
 * WHAT ENDED EDGE (A11-1183). Edge's crash handler writes a minidump under the profile it runs on, and the profile is removed with it. Before that,
 * four facts are read from the dump of the BROWSER process: the exception code, the module that holds the exception's address, that module's version
 * and the offset in it. A dump holds page content, so nothing else is read out, kept or logged: no stack, no memory and no path.
 *
 * The layout is Microsoft's minidump format (`MINIDUMP_HEADER`, a stream directory, and the exception, module list and misc info streams). Every
 * offset and count comes from the file, so each is checked against its length: a cut or malformed dump is "unreadable" and never throws.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export type DumpReading = "read" | "none" | "unreadable";
/** The five values the box's entry and the capture's `browserCrash` mark say. A `null` is a value not known. */
export type CrashDump = { dump: DumpReading; exceptionCode: string | null; module: string | null; moduleVersion: string | null; offset: string | null };

const without = (dump: DumpReading): CrashDump => Object.freeze({ dump, exceptionCode: null, module: null, moduleVersion: null, offset: null });
/** No dump of the browser's process: a browser that hangs, say, writes none. */
export const NO_DUMP = without("none");
export const UNREADABLE_DUMP = without("unreadable");

/** The same shapes `control` checks (`src/fleet-figures/kinds.ts`, `DUMP_SHAPES`): a value of another shape is said as not known. */
const SHAPES = {
  exceptionCode: /^0x[0-9a-f]{8}$/,
  module: /^[\w.+-]{1,64}$/,
  moduleVersion: /^[0-9.]{1,40}$/,
  offset: /^0x[0-9a-f]{1,16}$/,
} as const;
const shaped = (fact: keyof typeof SHAPES, value: string | null) => (value !== null && SHAPES[fact].test(value) ? value : null);

const SIGNATURE = 0x504d444d; // "MDMP"
const STREAM = { moduleList: 4, exception: 6, miscInfo: 15 } as const;
const HEADER_BYTES = 32;
const DIRECTORY_ENTRY_BYTES = 12;
const MODULE_BYTES = 108;
const FIXED_FILE_INFO_SIGNATURE = 0xfeef04bd;
const MISC1_PROCESS_ID = 0x1;
/** Crashpad's code for a dump a process asked for and ran on from (`DumpWithoutCrashing`): it says nothing of how the browser ended. */
const DUMP_WITHOUT_CRASH = 0x0517a7ed;

/** A read outside the file throws here, and `parseMinidump` answers it as unreadable. */
function streamDirectory(file: Buffer): Map<number, number> {
  if (file.length < HEADER_BYTES || file.readUInt32LE(0) !== SIGNATURE) throw new RangeError("not a minidump");
  const count = file.readUInt32LE(8);
  const at = file.readUInt32LE(12);
  if (at + count * DIRECTORY_ENTRY_BYTES > file.length) throw new RangeError("the stream directory is outside the file");
  const streams = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const entry = at + i * DIRECTORY_ENTRY_BYTES;
    streams.set(file.readUInt32LE(entry), file.readUInt32LE(entry + 8));
  }
  return streams;
}

function processId(file: Buffer, streams: Map<number, number>): number | null {
  const at = streams.get(STREAM.miscInfo);
  if (at === undefined || !(file.readUInt32LE(at + 4) & MISC1_PROCESS_ID)) return null;
  return file.readUInt32LE(at + 8);
}

/** The module's base name: the file says its whole path, which names the user's folders. */
function moduleName(file: Buffer, at: number): string | null {
  const bytes = file.readUInt32LE(at);
  if (at + 4 + bytes > file.length) throw new RangeError("a module name is outside the file");
  return file.toString("utf16le", at + 4, at + 4 + bytes).split(/[\\/]/).at(-1) || null;
}

function moduleVersion(file: Buffer, at: number): string | null {
  const info = at + 24;
  if (file.readUInt32LE(info) !== FIXED_FILE_INFO_SIGNATURE) return null;
  const [high, low] = [file.readUInt32LE(info + 8), file.readUInt32LE(info + 12)];
  return [high >>> 16, high & 0xffff, low >>> 16, low & 0xffff].join(".");
}

/** The module whose range holds `address`, or nulls where none does. */
function moduleAt(file: Buffer, streams: Map<number, number>, address: bigint): Pick<CrashDump, "module" | "moduleVersion" | "offset"> {
  const list = streams.get(STREAM.moduleList);
  if (list === undefined) throw new RangeError("no module list");
  const count = file.readUInt32LE(list);
  if (list + 4 + count * MODULE_BYTES > file.length) throw new RangeError("the module list is outside the file");
  for (let i = 0; i < count; i++) {
    const at = list + 4 + i * MODULE_BYTES;
    const base = file.readBigUInt64LE(at);
    if (address < base || address >= base + BigInt(file.readUInt32LE(at + 8))) continue;
    return {
      module: shaped("module", moduleName(file, file.readUInt32LE(at + 20))),
      moduleVersion: shaped("moduleVersion", moduleVersion(file, at)),
      offset: shaped("offset", `0x${(address - base).toString(16)}`),
    };
  }
  return { module: null, moduleVersion: null, offset: null };
}

/** `MINIDUMP_EXCEPTION_STREAM`: a thread id and padding, then the record, whose code comes first and whose address is 16 bytes in. */
function faultOf(file: Buffer, streams: Map<number, number>): CrashDump {
  const at = streams.get(STREAM.exception);
  if (at === undefined) return UNREADABLE_DUMP;
  const code = file.readUInt32LE(at + 8);
  if (code === DUMP_WITHOUT_CRASH) return NO_DUMP;
  const exceptionCode = shaped("exceptionCode", `0x${code.toString(16).padStart(8, "0")}`);
  return { dump: "read", exceptionCode, ...moduleAt(file, streams, file.readBigUInt64LE(at + 24)) };
}

/**
 * Whose dump it is and what it says of the fault. PURE. `pid` is `null` where the file does not say; `crash` is read only for the process asked
 * for, so another process's dump is opened no further than its process ID.
 */
export function parseMinidump(file: Buffer, wanted: number): { pid: number | null; crash: CrashDump | null } {
  let pid: number | null = null;
  try {
    const streams = streamDirectory(file);
    pid = processId(file, streams);
    return { pid, crash: pid === wanted ? faultOf(file, streams) : null };
  } catch {
    return { pid, crash: pid === wanted ? UNREADABLE_DUMP : null };
  }
}

/** Where Crashpad keeps the dumps of a browser that has its own profile directory. */
export const dumpFolder = (profileDir: string) => join(profileDir, "Crashpad", "reports");

/** The whole read ends within this, whatever the disk does. */
export const DUMP_READ_LIMIT_MS = 5_000;
/** The handler may still be moving the file when the process has ended. */
export const DUMP_APPEAR_MS = 2_000;
const LOOK_AGAIN_MS = 100;
/** A browser's dump is a few megabytes; one far past that is not read into memory. */
const DUMP_LIMIT_BYTES = 128 * 1024 * 1024;

export type DumpFiles = { list: (folder: string) => Promise<string[]>; read: (path: string) => Promise<Buffer> };

const REAL_FILES: DumpFiles = {
  list: (folder) => readdir(folder),
  read: async (path) => {
    if ((await stat(path)).size > DUMP_LIMIT_BYTES) throw new RangeError("too large for a dump");
    return readFile(path);
  },
};

/** One pass over the folder: the browser's dump; else whether some file there could not be told from it. */
async function lookOnce(folder: string, pid: number, files: DumpFiles): Promise<CrashDump> {
  const names = await files.list(folder).catch(() => [] as string[]);
  let unreadable = false;
  for (const name of names.filter((n) => n.toLowerCase().endsWith(".dmp"))) {
    const found = await files.read(join(folder, name)).then((file) => parseMinidump(file, pid), () => null);
    if (found?.crash && found.crash !== NO_DUMP) return found.crash;
    // No process ID: a cut file, which may be the browser's still being written.
    if (!found || found.pid === null) unreadable = true;
  }
  return unreadable ? UNREADABLE_DUMP : NO_DUMP;
}

async function lookUntilRead(folder: string, pid: number, files: DumpFiles, appearMs: number): Promise<CrashDump> {
  const until = Date.now() + appearMs;
  for (;;) {
    const found = await lookOnce(folder, pid, files);
    if (found.dump === "read" || Date.now() >= until) return found;
    await sleep(LOOK_AGAIN_MS);
  }
}

/** What the dump of the browser process `pid` says, from the profile it ran on. Never rejects, and ends within `limitMs`. */
export async function readEdgeDump({ profileDir, pid, files = REAL_FILES, appearMs = DUMP_APPEAR_MS, limitMs = DUMP_READ_LIMIT_MS }: {
  profileDir: string; pid: number | undefined; files?: DumpFiles; appearMs?: number; limitMs?: number;
}): Promise<CrashDump> {
  if (pid === undefined) return NO_DUMP;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<CrashDump>((done) => { timer = setTimeout(() => done(UNREADABLE_DUMP), limitMs); });
  try {
    return await Promise.race([lookUntilRead(dumpFolder(profileDir), pid, files, appearMs), limit]);
  } catch {
    return UNREADABLE_DUMP;
  } finally {
    clearTimeout(timer);
  }
}
