/** A11-1183: a minidump built for a test: the three streams the reader reads, laid out as Microsoft's format has them. */
export type StandInModule = { path: string; base: bigint; size: number; version?: [number, number, number, number] | undefined };
export type StandInDump = { pid?: number | null; code?: number; address?: bigint; modules?: StandInModule[] };

export const EDGE_DLL: StandInModule = {
  path: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\155.0.4123.0\\msedge.dll", base: 0x7ff800000000n, size: 0x2000000, version: [155, 0, 4123, 0],
};
/** What `standInDump()` with no argument says. */
export const STAND_IN_FACTS = { dump: "read", exceptionCode: "0xc0000005", module: "msedge.dll", moduleVersion: "155.0.4123.0", offset: "0x1a2b3c" } as const;

const MODULE_BYTES = 108;

function miscInfo(pid: number | null): Buffer {
  const stream = Buffer.alloc(24);
  stream.writeUInt32LE(24, 0);
  stream.writeUInt32LE(pid === null ? 0 : 1, 4);
  stream.writeUInt32LE(pid ?? 0, 8);
  return stream;
}

function exception(code: number, address: bigint): Buffer {
  const stream = Buffer.alloc(168);
  stream.writeUInt32LE(code >>> 0, 8);
  stream.writeBigUInt64LE(address, 24);
  return stream;
}

/** The module list, whose names follow it at `at + its length`. */
function moduleList(modules: StandInModule[], at: number): Buffer {
  const list = Buffer.alloc(4 + modules.length * MODULE_BYTES);
  list.writeUInt32LE(modules.length, 0);
  const names: Buffer[] = [];
  let nameAt = at + list.length;
  modules.forEach((module, i) => {
    const entry = 4 + i * MODULE_BYTES;
    list.writeBigUInt64LE(module.base, entry);
    list.writeUInt32LE(module.size, entry + 8);
    list.writeUInt32LE(nameAt, entry + 20);
    if (module.version) {
      const [a, b, c, d] = module.version;
      list.writeUInt32LE(0xfeef04bd, entry + 24);
      list.writeUInt32LE(((a << 16) | b) >>> 0, entry + 32);
      list.writeUInt32LE(((c << 16) | d) >>> 0, entry + 36);
    }
    const text = Buffer.from(module.path, "utf16le");
    const name = Buffer.alloc(4 + text.length + 2);
    name.writeUInt32LE(text.length, 0);
    text.copy(name, 4);
    names.push(name);
    nameAt += name.length;
  });
  return Buffer.concat([list, ...names]);
}

export function standInDump({ pid = 9, code = 0xc0000005, address = EDGE_DLL.base + 0x1a2b3cn, modules = [EDGE_DLL] }: StandInDump = {}): Buffer {
  const header = Buffer.alloc(32);
  header.write("MDMP", 0);
  header.writeUInt32LE(3, 8);
  header.writeUInt32LE(32, 12);
  const misc = miscInfo(pid);
  const fault = exception(code, address);
  const directory = Buffer.alloc(36);
  let at = header.length + directory.length;
  const streams: [number, Buffer][] = [[15, misc], [6, fault], [4, moduleList(modules, at + misc.length + fault.length)]];
  streams.forEach(([type, stream], i) => {
    directory.writeUInt32LE(type, i * 12);
    directory.writeUInt32LE(stream.length, i * 12 + 4);
    directory.writeUInt32LE(at, i * 12 + 8);
    at += stream.length;
  });
  return Buffer.concat([header, directory, ...streams.map(([, stream]) => stream)]);
}
