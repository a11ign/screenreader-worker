/**
 * WHERE NVDA'S OWN THREADS WERE WHEN IT STOOD STILL. The first recorded freeze of Edge (30 December 2026, 18506, a11y-worker-12) was Edge's
 * window thread waiting for NVDA, whose main thread had stopped answering, and nothing said what that thread was doing.
 *
 * NVDA says it itself: its watchdog logs `Core frozen in stack! (N seconds)` every 15 s while the main thread is dead, and then a stack of
 * every Python thread (`watchdog.py` `waitForFreezeRecovery`, `logHandler.py` `getFormattedStacksForAllThreads`). The log is replaced by
 * the next NVDA, so it is read at the verdict.
 *
 * Only module names, line numbers and function names leave the file: no source line, path or message.
 */
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What is read from the log's end. One listing is about 10 KB. */
const TAIL_BYTES = 256 * 1024;
const MAX_THREADS = 24;
/** The innermost frames of one thread. */
const MAX_FRAMES = 30;

export type FrozenThread = { name: string; frames: string[] };
export type FrozenStack =
  | { found: true; frozenSeconds: number; threads: FrozenThread[] }
  | { found: false; reason: "no-log" | "log-off" | "not-frozen" | "unreadable" };

const FROZEN = /Core frozen in stack! \((\d+(?:\.\d+)?) seconds\)/g;
const THREAD = /^Python stack for thread \d+ \((.*)\):$/;
const FRAME = /^ {2}File "([^"]+)", line (\d+), in ([\w<>.]+)\s*$/;
/** NVDA's log entries start with their level. */
const NEXT_ENTRY = /^(?:DEBUG|DEBUGWARNING|IO|INFO|WARNING|ERROR|CRITICAL) - /;
const THREAD_NAME = /^[\w .<>()-]{1,60}$/;

/** `C:\\x\\globalPlugins\\nvdaSpeechStream\\stream.py` is `nvdaSpeechStream/stream.py`: enough to find it, and no path. */
const moduleOf = (path: string) => path.split(/[\\/]/).slice(-2).join("/");

/**
 * Did the configuration turn the log off? `core.py` `main` logs its first lines at INFO, reads the configuration, takes its level from there,
 * and logs the versions of Windows and Python: a log from the start of NVDA without them says nothing of what came after.
 */
const isLogOff = (log: string) => log.includes("Starting NVDA version") && !log.includes("Using Python version");

/** The stacks of the last freeze that `log` tells, innermost frame last. PURE. */
export function frozenStackIn(log: string): FrozenStack {
  const last = [...log.matchAll(FROZEN)].at(-1);
  if (!last) return { found: false, reason: isLogOff(log) ? "log-off" : "not-frozen" };
  const threads: FrozenThread[] = [];
  let listing = false;
  for (const line of log.slice(last.index).split(/\r?\n/)) {
    const thread = THREAD.exec(line);
    if (thread) {
      listing = true;
      threads.push({ name: THREAD_NAME.test(thread[1]!) ? thread[1]! : "unnamed", frames: [] });
    } else if (listing && NEXT_ENTRY.test(line)) break;
    const frame = FRAME.exec(line);
    if (frame) threads.at(-1)?.frames.push(`${moduleOf(frame[1]!)}:${frame[2]} ${frame[3]}`);
  }
  if (!threads.length) return { found: false, reason: "unreadable" };
  return {
    found: true,
    frozenSeconds: Number(last[1]),
    threads: threads.slice(0, MAX_THREADS).map(({ name, frames }) => ({ name, frames: frames.slice(-MAX_FRAMES) })),
  };
}

/** NVDA's default log, which guidepup's NVDA and ours both write. */
export const nvdaLog = () => join(tmpdir(), "nvda.log");

const isMissing = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/** What the running NVDA's log says of a freeze. It never throws: a log that is not there, or that cannot be read, is an answer. */
export function readFrozenStack(path = nvdaLog()): FrozenStack {
  let file: number | undefined;
  try {
    file = openSync(path, "r");
    const { size } = fstatSync(file);
    const bytes = Buffer.alloc(Math.min(size, TAIL_BYTES));
    const read = readSync(file, bytes, 0, bytes.length, size - bytes.length);
    return frozenStackIn(bytes.toString("utf8", 0, read));
  } catch (error) {
    return { found: false, reason: isMissing(error) ? "no-log" : "unreadable" };
  } finally {
    if (file !== undefined) closeSync(file);
  }
}
