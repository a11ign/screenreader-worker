/**
 * What the box's programs and the capture browser's processes hold in memory, and what to do about it (A11-650).
 *
 * On 2026-12-17 one Edge renderer of the capture profile reached 5.3 GB on a 8 GB guest, outlived the
 * capture that grew it, and the box went on reporting `ready: true` with 480 MB free. Nothing in the worker
 * read how much memory its browser held. This module is that reader, and the two decisions that follow from
 * it: which processes are over a limit, and what a sample's age says about how far to trust it.
 *
 * ## The process list never runs on `/health`'s request path
 *
 * Listing processes is a PowerShell call. `createBrowserMemoryWatch` holds the LAST sample and says how old
 * it is, as `displaySampler` does; only `os.freemem()` (a syscall) is read live. No guidepup here, so a Linux
 * test can import it.
 *
 * ## Only the capture profile
 *
 * A guest's other Edge processes (a person's own browsing, the updater) are not ours to end. A process counts
 * only when it is the browser's image and its command line names the capture profile directory.
 *
 * ## Every program, for the record only (A11-1095)
 *
 * The same listing gives each image name's working set, so a capture record can say what held the box's memory.
 * Nothing is ended for it.
 */
import { powershell } from "./powershell.ts";

const MB = 1024 * 1024;

/** A single browser process of the capture profile. `type` is Chromium's `--type=`, "browser" for the main one. */
export type BrowserProcess = { pid: number; type: string; mb: number };

/** A process list entry as PowerShell reports it: `Win32_Process`'s fields, before any filtering. */
export type RawProcess = { ProcessId?: unknown; Name?: unknown; WorkingSetSize?: unknown; CommandLine?: unknown };

/** All processes of one image name: their summed working set and how many there are. */
export type Program = { name: string; mb: number; count: number };

/**
 * One reading: every capture-profile process, which of them were over the limit when it was taken, and every
 * program on the box, largest first.
 */
export type MemorySample = {
  at: number; processes: BrowserProcess[]; over: BrowserProcess[]; programs: Program[]; error: string | null;
};

/** 2 GB, the ticket's own example. On an 8 GB guest measured at 6.1 GB free at rest, a normal capture is well clear. */
export const DEFAULT_RENDERER_LIMIT_MB = 2048;
/** 1.5 GB, the ticket's own example. */
export const DEFAULT_FREE_MEMORY_FLOOR_MB = 1536;

/** A positive number from the environment, else the default. A typo must not silently disable a guard. */
export function limitFromEnv(name: string, fallback: number, env: Record<string, string | undefined> = process.env): number {
  const value = Number(env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * `Get-CimInstance` output as the entries it holds. `ConvertTo-Json` writes ONE process as an object and
 * several as an array, and none as nothing at all, so all three shapes are read the same.
 */
export function parseProcessList(stdout: string): RawProcess[] {
  const text = stdout.trim();
  if (!text) return [];
  const parsed: unknown = JSON.parse(text);
  const entries = Array.isArray(parsed) ? parsed : [parsed];
  return entries.filter((entry): entry is RawProcess => typeof entry === "object" && entry !== null);
}

const normalise = (path: string) => path.replace(/\//g, "\\").toLowerCase();

/**
 * Keep the processes of the capture profile, with their type, PID and size in MB.
 *
 * Matched on the profile directory in the command line, the one thing every process of a Chromium browser
 * (its renderers, GPU and utility processes included) inherits from the main one.
 */
export function captureProfileProcesses(raw: RawProcess[], profileDir: string): BrowserProcess[] {
  const wanted = normalise(profileDir);
  return raw.flatMap((entry) => {
    const commandLine = typeof entry.CommandLine === "string" ? entry.CommandLine : "";
    const pid = Number(entry.ProcessId);
    const bytes = Number(entry.WorkingSetSize);
    if (!commandLine || !Number.isFinite(pid) || !Number.isFinite(bytes)) return [];
    if (!normalise(commandLine).includes(wanted)) return [];
    const type = /--type=([\w-]+)/.exec(commandLine)?.[1] ?? "browser";
    return [{ pid, type, mb: Math.round(bytes / MB) }];
  });
}

/**
 * Every program on the box by image name, its processes summed, largest first.
 *
 * A working set counts shared pages, so a sum over processes counts those more than once.
 */
export function programsByName(raw: RawProcess[]): Program[] {
  const byName = new Map<string, { bytes: number; count: number }>();
  for (const entry of raw) {
    const bytes = Number(entry.WorkingSetSize);
    if (typeof entry.Name !== "string" || !entry.Name || !Number.isFinite(bytes)) continue;
    const held = byName.get(entry.Name) ?? { bytes: 0, count: 0 };
    byName.set(entry.Name, { bytes: held.bytes + bytes, count: held.count + 1 });
  }
  return [...byName]
    .map(([name, { bytes, count }]) => ({ name, mb: Math.round(bytes / MB), count }))
    .sort((a, b) => b.mb - a.mb);
}

/**
 * The processes over the limit, largest first.
 *
 * ANY process type, not only renderers: a GPU or utility process that big takes the box just the same.
 */
export function overLimit(processes: BrowserProcess[], limitMb: number): BrowserProcess[] {
  return processes.filter((p) => p.mb > limitMb).sort((a, b) => b.mb - a.mb);
}

/** One line naming what was over the limit, for a log, a diagnostic mark and a fault message. */
export function describeOver(over: BrowserProcess[], limitMb: number): string {
  return over.map((p) => `${p.type} process ${p.pid} at ${p.mb} MB`).join(", ") + ` (limit ${limitMb} MB)`;
}

type Run = (command: string, options?: { timeoutMs?: number }) => ReturnType<typeof powershell>;

/**
 * List the box's processes once: the capture profile's, and every program's size. Reports instead of throwing:
 * a broken enquiry is not a broken page.
 *
 * The command line is asked for the browser's image only, which is all the profile filter reads, and keeps the
 * output well under the runner's buffer.
 *
 * @param image the browser's image name from the PRESET (`msedge.exe`), never a literal here.
 */
export async function readBrowserProcesses(
  { image, profileDir, run = powershell, timeoutMs = 8_000 }: { image: string; profileDir: string; run?: Run; timeoutMs?: number },
): Promise<{ ok: true; processes: BrowserProcess[]; programs: Program[] } | { ok: false; reason: string }> {
  if (!/^[\w.-]+$/.test(image)) return { ok: false, reason: `refusing an unexpected image name: ${image}` };
  const result = await run(
    "Get-CimInstance Win32_Process | Select-Object ProcessId,Name,WorkingSetSize,"
    + `@{n='CommandLine';e={if($_.Name -eq '${image}'){$_.CommandLine}}} | ConvertTo-Json -Compress`,
    { timeoutMs },
  );
  if (!result.ok) return { ok: false, reason: result.reason };
  try {
    const listed = parseProcessList(result.stdout);
    const browser = listed.filter((entry) => String(entry.Name).toLowerCase() === image.toLowerCase());
    return { ok: true, processes: captureProfileProcesses(browser, profileDir), programs: programsByName(listed) };
  } catch (error) {
    return { ok: false, reason: `unreadable process list: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * Holds the last sample of the browser's memory and says how old it is.
 *
 * Never two samples at once: a loaded guest must not stack PowerShell children, which is the load this exists
 * to relieve.
 */
export function createBrowserMemoryWatch(
  { read, limitMb, now = Date.now }: {
    read: () => ReturnType<typeof readBrowserProcesses>; limitMb: number; now?: () => number;
  },
) {
  let last: MemorySample | null = null;
  let running: Promise<MemorySample> | null = null;

  async function sampleOnce(): Promise<MemorySample> {
    const reading = await read().catch((error): { ok: false; reason: string } =>
      ({ ok: false, reason: error instanceof Error ? error.message : String(error) }));
    // A failed reading keeps the previous processes out of the answer: an unreadable list is "unknown", and
    // reporting the old one as current is how a stale check reads as a fresh one.
    last = reading.ok
      ? { at: now(), processes: reading.processes, over: overLimit(reading.processes, limitMb), programs: reading.programs, error: null }
      : { at: now(), processes: [], over: [], programs: [], error: reading.reason };
    return last;
  }

  return {
    limitMb,
    sample: () => (running ??= sampleOnce().finally(() => { running = null; })),
    /** The last sample with its age, or null before the first. Reads memory only. */
    current: () => (last ? {
      checkedMsAgo: now() - last.at,
      largestProcessMb: last.processes.reduce((most, p) => Math.max(most, p.mb), 0),
      processCount: last.processes.length,
      largestProgram: last.programs[0] ? { name: last.programs[0].name, mb: last.programs[0].mb } : null,
      error: last.error,
    } : null),
  };
}
