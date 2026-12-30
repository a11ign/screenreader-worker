/**
 * THE ERRORS ONLY THE BOX KNOWS (A11-1061). A reader or browser that dies or does not start, this server crashing and a full disk happen outside any job,
 * so the job service cannot see them. They are kept in a small file beside the log, so a restart does not lose them, and `/health` tells the newest as
 * `recentErrors`, which the control plane reads with the poll it already makes.
 *
 * An entry is closed words, a time, an id and, for a crashed browser, its exit code: never a message, a page address, page text or speech, which a message can quote.
 */
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { FAULT, faultCode } from "./capture-faults.ts";

/** The same list `control` accepts (`src/fleet-figures/kinds.ts`): it drops any other. */
export const BOX_ERROR_KINDS = ["reader-crashed", "reader-start-failed", "browser-crashed", "edge-frozen", "browser-start-failed", "capture-server-crashed", "disk-low"] as const;
export type BoxErrorKind = (typeof BOX_ERROR_KINDS)[number];
export type BoxErrorReader = "guidepup" | "own" | "none";
/** Where a browser was when it was lost: made ready ahead with no capture yet, in a capture, or asked by this worker to close. */
export type BrowserMoment = "waiting" | "capture" | "closing";
/** What a `browser-crashed` entry adds (A11-1151). `exitCode` is `null` where the process had not ended by itself, or gave no code. */
export type BrowserExit = { exitCode: string | null; during: BrowserMoment };
/** Entries a box kept from before A11-1151 have neither of `BrowserExit`'s fields. */
export type BoxError = { id: string; at: string; kind: BoxErrorKind; reader: BoxErrorReader } & Partial<BrowserExit>;

/** An exit code as Windows writes it: unsigned, 8 hex digits. */
export const exitCodeText = (code: number | null): string | null => (code === null ? null : `0x${(code >>> 0).toString(16).padStart(8, "0")}`);

export const KEPT_ERRORS = 200;
export const TOLD_ERRORS = 50;
export const DISK_LOW_BYTES = 5 * 1024 ** 3;

type Files = { read: (path: string) => string; write: (path: string, text: string) => void };

const REAL_FILES: Files = {
  read: (path) => readFileSync(path, "utf8"),
  // Renamed into place, so a box that loses power mid-write keeps the last whole list.
  write: (path, text) => {
    writeFileSync(`${path}.tmp`, text);
    renameSync(`${path}.tmp`, path);
  },
};

const isEntry = (value: unknown): value is BoxError => {
  const { id, at, kind, reader } = (value ?? {}) as Partial<BoxError>;
  return typeof id === "string" && typeof at === "string" && (BOX_ERROR_KINDS as readonly unknown[]).includes(kind)
    && (reader === "guidepup" || reader === "own" || reader === "none");
};

export type BrowserErrors = {
  /** A capture has it now. */
  taken: () => void;
  /** This worker is asking it to close. */
  closing: () => void;
  /** Its process ended, with this code. */
  exited: (code: number | null) => void;
  /** It stopped answering a capture. No crash when this worker is the one that ended it. */
  lost: (reader: BoxErrorReader) => void;
  didNotStart: () => void;
  /** This worker is ending it mid-capture, so a capture that loses it says nothing of the browser. */
  end: () => void;
};

export function createBoxErrors({ now = Date.now, files = REAL_FILES }: { now?: () => number; files?: Files } = {}) {
  let entries: BoxError[] = [];
  let file: { path: string; log: (line: string) => void } | null = null;
  let recorded = 0;

  function save() {
    if (!file) return;
    try {
      files.write(file.path, JSON.stringify(entries));
    } catch (error) {
      file.log(`could not keep the box's errors: ${(error as Error).message}`);
    }
  }

  function record(kind: BoxErrorKind, reader: BoxErrorReader = "none", id?: string, exit?: BrowserExit) {
    if (id !== undefined && entries.some((entry) => entry.id === id)) return;
    const at = now();
    entries = [...entries, { id: id ?? `${at}-${process.pid}-${++recorded}`, at: new Date(at).toISOString(), kind, reader, ...exit }].slice(-KEPT_ERRORS);
    save();
  }

  // One launched browser has at most one crash and one failed start, however many places see it, so each is named by the launch.
  const run = `${Math.round(performance.timeOrigin)}-${process.pid}`;
  let launches = 0;
  function browserErrors(launch: number): BrowserErrors {
    let holder: "waiting" | "capture" = "waiting";
    let asked = false;
    let ending = false;
    /** The exit that came before this worker asked the browser to close; one that came after is our own doing. */
    let byItself: BrowserExit | null = null;
    const crashed = (reader: BoxErrorReader, exit: BrowserExit) => record("browser-crashed", reader, `crash-${run}-${launch}`, exit);
    return {
      taken: () => { holder = "capture"; },
      closing: () => { asked = true; },
      exited: (code) => {
        const exit: BrowserExit = { exitCode: exitCodeText(code), during: asked ? "closing" : holder };
        if (!asked) byItself = exit;
        if (isCrashExit(code)) crashed("none", exit);
      },
      // Told after the capture's cleanup, so the moment is the one before this worker asked it to close.
      lost: (reader) => {
        if (byItself) crashed(reader, byItself);
        else if (!ending) crashed(reader, { exitCode: null, during: holder });
      },
      didNotStart: () => record("browser-start-failed", "none", `start-${run}-${launch}`),
      end: () => { asked = true; ending = true; },
    };
  }
  let browser = browserErrors(launches);

  return {
    record,
    /** The browser launched last. */
    browser: () => browser,
    browserLaunched: () => (browser = browserErrors(++launches)),
    /** Keep the list in `path` from here on, starting with what an earlier process left there. */
    keepIn(path: string, log: (line: string) => void) {
      file = { path, log };
      try {
        const left: unknown = JSON.parse(files.read(path));
        if (Array.isArray(left)) entries = [...left.filter(isEntry), ...entries].slice(-KEPT_ERRORS);
      } catch { /* none yet, or unreadable: the list starts again */ }
    },
    /** The newest, oldest first. */
    recent: (): BoxError[] => entries.slice(-TOLD_ERRORS),
  };
}

/** This process's list. `server.ts` gives it its file; without one (a test that imports a module) it is held in memory only. */
export const boxErrors = createBoxErrors();

type RecordError = (kind: BoxErrorKind, reader?: BoxErrorReader) => void;

const seenFaults = new WeakSet<object>();

/**
 * Record what a failed capture attempt says of the box, once for each error however many handlers see it. A browser that stopped answering, and our NVDA's
 * lost socket, and a frozen browser (A11-1161), are the faults that say something here: a reader that would not start is recorded where it is started.
 */
export function noteCaptureFault(error: unknown, reader: BoxErrorReader, errors: Pick<typeof boxErrors, "record" | "browser"> = boxErrors) {
  const code = faultCode(error);
  const says = code === FAULT.BROWSER_LOST || code === FAULT.OWN_NVDA_SOCKET_CLOSED || code === FAULT.EDGE_FROZEN;
  if (!says || seenFaults.has(error as object)) return;
  seenFaults.add(error as object);
  if (code === FAULT.BROWSER_LOST) errors.browser().lost(reader);
  // A11-1161: not a crash too, whatever code our own kill then gives it.
  else if (code === FAULT.EDGE_FROZEN) errors.record("edge-frozen", reader);
  else errors.record("reader-crashed", reader);
}

/** Windows ends a process it was asked to end with these, which are no crash: Ctrl+C or a closing console, and a shutdown. */
const ASKED_TO_END = new Set([0xc000013a, 0x40010004]);
/** `Stop-Process -Force`, which the deploy and recovery plays use. */
const FORCE_STOPPED = 0xffffffff;

/**
 * Did the browser die by a fault of its own? Only an exception code says so (an access violation, a failed check). Our own `taskkill` ends it with 1 and a
 * close with 0, and this worker ends its browser in many places, so no small code is taken for a crash.
 */
export function isCrashExit(code: number | null): boolean {
  if (code === null) return false;
  const unsigned = code >>> 0;
  return unsigned >= 0x80000000 && unsigned !== FORCE_STOPPED && !ASKED_TO_END.has(unsigned);
}

type Exits = { on(event: "exit", listener: (code: number | null) => void): unknown };

export function watchBrowserExit(child: Exits, browser: Pick<BrowserErrors, "exited">) {
  child.on("exit", (code) => browser.exited(code));
}

const STARTING = "[run-server] starting ";
const EXITED = /^\[run-server\] node exited with (-?\d+) at .*$/;

/**
 * The launcher's line for the run BEFORE this one, when it says this server crashed. PURE. Only an exit between the last two starts counts: an older one was
 * that older start's to tell, and a run that was killed with its launcher left no line.
 */
export function crashLineBefore(serverLog: string): string | null {
  const lines = serverLog.split(/\r?\n/);
  const starts = lines.flatMap((line, i) => (line.startsWith(STARTING) ? [i] : []));
  if (starts.length < 2) return null;
  for (const line of lines.slice(starts.at(-2)!, starts.at(-1)).reverse()) {
    const code = EXITED.exec(line.trim())?.[1];
    if (code === undefined) continue;
    const unsigned = Number(code) >>> 0;
    return unsigned === 0 || unsigned === FORCE_STOPPED || ASKED_TO_END.has(unsigned) ? null : line.trim();
  }
  return null;
}

/**
 * Read once at start. The line's own date is in the box's locale, so the entry carries the time it was found, which the scheduled task's restart puts close
 * to the crash; its id is the line, so reading it again adds nothing.
 */
export function noteServerCrash(path: string, errors: Pick<typeof boxErrors, "record"> = boxErrors) {
  let text: string;
  try { text = REAL_FILES.read(path); } catch { return; } // no launcher log: not started by the launcher
  const line = crashLineBefore(text);
  if (line) errors.record("capture-server-crashed", "none", `exit-${createHash("sha256").update(line).digest("hex").slice(0, 24)}`);
}

/** Told when the disk goes low, not while it stays low. A disk that cannot be read says nothing. */
export function createDiskWatch({ freeBytes, record = boxErrors.record }: { freeBytes: () => Promise<number>; record?: RecordError }) {
  let low = false;
  return async function check() {
    let free: number;
    try { free = await freeBytes(); } catch { return; }
    if (free < DISK_LOW_BYTES && !low) record("disk-low");
    low = free < DISK_LOW_BYTES;
  };
}
