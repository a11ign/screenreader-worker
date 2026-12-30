/**
 * What each part of a capture's start costs, and the waits that were the worker's own (A11-1046, step 1).
 *
 * Marks and signals only: nothing here changes what a capture reads. No Windows call is made from this file, so a
 * test runs every function of it anywhere.
 */
import type { CaptureDiagnostics } from "./capture-pure.ts";
import { errorText } from "./error-text.ts";

type Mark = CaptureDiagnostics["mark"];

/** `asked` before the work, `done` after it: written on success and on failure, so a part that failed is still timed. */
export async function timed<T>(mark: Mark, [asked, done]: [string, string], work: () => Promise<T>): Promise<T> {
  mark(asked);
  try {
    const result = await work();
    mark(done, { ok: true });
    return result;
  } catch (error) {
    mark(done, { ok: false, error: errorText(error) });
    throw error;
  }
}

/** The time between the last answer this worker sent and the request it is serving now. */
export function answerClock(now: () => number = () => performance.now()) {
  let answeredAt: number | null = null;
  return {
    answered() { answeredAt = now(); },
    /** `null` for the first request a worker serves: there is no answer to count from. */
    msSinceAnswer: (): number | null => (answeredAt === null ? null : Math.round(now() - answeredAt)),
  };
}

export const NVDA_GONE_POLL_MS = 100;

/** `tasklist` for NVDA's image: its CSV row names the image, its "no tasks" notice does not. */
export const NVDA_LIST_ARGS: readonly string[] = ["/FI", "IMAGENAME eq nvda.exe", "/FO", "CSV", "/NH"];
export const listsNvda = (stdout: string): boolean => /"nvda\.exe"/i.test(stdout);

export type NvdaGoneSeams = {
  /** Is an NVDA process running? Rejects when that cannot be read, which is never "gone". */
  running: () => Promise<boolean>;
  sleep: (ms: number) => Promise<unknown>;
  now: () => number;
};

/**
 * Wait until a failed NVDA's process has gone, at most `limitMs`. An unreadable process list leaves the limit as the
 * wait, which is the set pause this replaces.
 */
export async function untilNvdaGone(seams: NvdaGoneSeams, limitMs: number): Promise<{ gone: boolean; waitedMs: number; listError?: string }> {
  const started = seams.now();
  const deadline = started + limitMs;
  let listError: string | undefined;
  for (;;) {
    try {
      const running = await seams.running();
      listError = undefined;
      if (!running) return { gone: true, waitedMs: seams.now() - started };
    } catch (error) {
      listError = errorText(error);
    }
    const left = deadline - seams.now();
    if (left <= 0) return { gone: false, waitedMs: seams.now() - started, ...(listError ? { listError } : {}) };
    await seams.sleep(Math.min(NVDA_GONE_POLL_MS, left));
  }
}

/** NVDA's own level name for its log, and the number its command line takes for it. */
export const DEBUG_LEVEL = { name: "DEBUG", number: 10 } as const;
export const INFO_LEVEL = { name: "INFO", number: 20 } as const;

/** `LEVEL - codepath (HH:MM:SS.mmm) - thread (id):`, NVDA's `logHandler.py` formatter; the message is the next line. */
const LOG_HEADER = /^\S+ - .*\((\d{2}):(\d{2}):(\d{2})\.(\d{3})\) - /;
/** `nvda.pyw` logs the first; `core.py` logs an "Initializing ..." line per part and "NVDA initialized" last. */
const STAGE_LINE = /^(Starting NVDA version|Initializing |NVDA initialized)/;
const DAY_MS = 86_400_000;

export type NvdaStage = { stage: string; atMs: number };

/**
 * NVDA's start-up stages from its own log, each timed from the first one found. The log holds a time of day only, so
 * a stage earlier than the first crossed midnight.
 */
export function nvdaStartStages(log: string): NvdaStage[] {
  const lines = log.split(/\r?\n/);
  const stages: NvdaStage[] = [];
  let first: number | null = null;
  for (let i = 0; i + 1 < lines.length; i++) {
    const header = LOG_HEADER.exec(lines[i]!);
    const message = lines[i + 1]!;
    if (!header || !STAGE_LINE.test(message)) continue;
    const [hours, minutes, seconds, ms] = header.slice(1).map(Number) as [number, number, number, number];
    const at = ((hours * 60 + minutes) * 60 + seconds) * 1000 + ms;
    first ??= at;
    stages.push({ stage: message.trim(), atMs: (at - first + DAY_MS) % DAY_MS });
  }
  return stages;
}

/** Mark the stages of the start just made. A log that cannot be read is said, and never fails the capture. */
export async function markNvdaStartStages(mark: Mark, readLog: () => Promise<string>): Promise<void> {
  try {
    mark("nvdaStartStages", { stages: nvdaStartStages(await readLog()) });
  } catch (error) {
    mark("nvdaStartStages", { stages: null, error: errorText(error) });
  }
}
