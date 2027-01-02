/**
 * Start and stop of OUR NVDA, the build `a11ign/nvda-speech-stream` makes (A11-814, step 4). `session.ts` is the
 * backend that uses it; guidepup stays the worker's default.
 *
 * - `nvda.exe` is started by absolute path with no shell, with a configuration folder made for this session.
 * - READY means the add-on's `hello` for THIS session, with the expected NVDA version. An open port is not readiness.
 * - "This session" is a random token, written to the add-on's `settings.json`. The handshake, which the add-on's
 *   protocol 2 answers: our first line is `{"type":"auth","token":"..."}`, and it replies with `hello` (`v: 2`) only
 *   when the token is the one in its settings.
 * - Stop asks NVDA to quit, waits up to a deadline, then ends the PID this module started, never a process by name.
 *   A leftover of an earlier worker is ended by its recorded PID, and only if that PID still runs the recorded path.
 *
 * Every wait is asynchronous and bounded: the worker must keep answering `/health` while NVDA starts or hangs.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { dirname, isAbsolute, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { errorText } from "../error-text.ts";
import { powershell } from "../powershell.ts";
import { DEBUG_LEVEL, INFO_LEVEL } from "../start-timing.ts";

const ADDON_PROTOCOL_VERSION = 2;
const ADDON_SETTINGS = join("addons", "nvdaSpeechStream", "globalPlugins", "nvdaSpeechStream", "settings.json");
const RECORD_FILE = "nvda-process.json";
const DEFAULTS = { port: 6850, startTimeoutMs: 60_000, quitTimeoutMs: 30_000, killTimeoutMs: 10_000 };
/** A listening add-on answers at once, so one that says nothing for this long is asked again. */
const HELLO_ATTEMPT_MS = 2_000;
const RETRY_MS = 200;
/** A11-1046: a port that refuses costs nothing to ask, so NVDA is noticed sooner once it listens. */
const REFUSED_RETRY_MS = 50;
const HELLO_LIMIT_CHARS = 65_536;

export class OwnNvdaError extends Error {}

export interface OwnNvdaOptions {
  /** The unpacked portable copy: `nvda.exe` and its `userConfig`, which is copied and never written to. */
  installDir: string;
  /** Ours to write: a configuration folder per session and the record of the process we started. */
  stateDir: string;
  expectedVersion: string;
  port?: number;
  startTimeoutMs?: number;
  quitTimeoutMs?: number;
  killTimeoutMs?: number;
  /** A11-1046, for timing a start: NVDA logs here at debug level. Absent, it writes its default log at INFO: its start, its errors and a freeze, and no speech. */
  logFile?: string;
  /** A11-1258, for finding causes only: the add-on records the tree NVDA had, page text included. */
  treeRecording?: boolean;
  /** Called when the process has been started, before it answers. */
  onSpawned?: () => void;
}

type Settings = Required<Omit<OwnNvdaOptions, "logFile" | "onSpawned" | "treeRecording">> & Pick<OwnNvdaOptions, "logFile" | "onSpawned" | "treeRecording">;

/** The part of a `ChildProcess` this module uses. */
export interface NvdaProcess {
  readonly pid?: number | undefined;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: "exit", listener: (code: number | null, signal: string | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

export interface System {
  spawn(executable: string, args: string[]): NvdaProcess;
  /** The executable a PID is running, `null` when it runs nothing we can name. Throws when it cannot be asked. */
  processPath(pid: number): Promise<string | null>;
  killPid(pid: number): void;
  /** The wait between two asks for the `hello`; rejects when `signal` aborts. A real timer when absent. */
  pause?(ms: number, signal: AbortSignal): Promise<unknown>;
}

export interface Exit {
  code: number | null;
  signal: string | null;
  /** Set when the process never started. */
  error?: string;
}

/** The connection the `hello` arrived on, paused, for the session to carry on reading. */
export interface AddonChannel {
  socket: Socket;
  hello: Record<string, unknown>;
  /** What arrived after the `hello` line in the same chunk. */
  unread: string;
}

export type StopOutcome = "quit" | "killed" | "already-exited";

export interface OwnNvda {
  pid: number;
  channel: AddonChannel;
  /** Resolves when NVDA leaves, asked to or not: a step in progress races this. */
  exited: Promise<Exit>;
  stop(): Promise<StopOutcome>;
}

export function windowsSystem(run: typeof powershell = powershell): System {
  return {
    spawn: (executable, args) => spawn(executable, args, { shell: false, stdio: "ignore", cwd: dirname(executable) }),
    async processPath(pid) {
      // `exit 0`: a PID that runs nothing leaves `$?` false, which would otherwise read as a failed enquiry.
      const result = await run(`$p = Get-Process -Id ${Math.trunc(pid)} -ErrorAction SilentlyContinue; if ($p) { $p.Path }; exit 0`);
      if (!result.ok) throw new OwnNvdaError(`cannot tell what PID ${pid} runs: ${result.reason}`);
      return result.stdout.trim() || null;
    },
    killPid(pid) {
      try {
        process.kill(pid);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    },
  };
}

interface Watched {
  child: NvdaProcess;
  exited: Promise<Exit>;
  /** `undefined` while the process runs. */
  exit: () => Exit | undefined;
}

function watch(child: NvdaProcess): Watched {
  let exit: Exit | undefined;
  const exited = new Promise<Exit>((resolve) => {
    const settle = (value: Exit) => {
      exit ??= value;
      resolve(exit);
    };
    child.on("exit", (code, signal) => settle({ code, signal }));
    // Without a PID the spawn failed and no `exit` follows. With one, this is a failed kill: the process still runs.
    child.on("error", (error) => {
      if (child.pid === undefined) settle({ code: null, signal: null, error: error.message });
    });
  });
  return { child, exited, exit: () => exit };
}

/** True when the process left within `ms`. */
async function leftWithin(watched: Watched, ms: number): Promise<boolean> {
  const timer = new AbortController();
  try {
    return await Promise.race([watched.exited.then(() => true), sleep(ms, false, { signal: timer.signal })]);
  } finally {
    timer.abort();
  }
}

async function killStarted(watched: Watched, settings: Settings): Promise<void> {
  if (watched.exit()) return;
  watched.child.kill("SIGKILL");
  if (!(await leftWithin(watched, settings.killTimeoutMs))) {
    throw new OwnNvdaError(`NVDA (PID ${watched.child.pid}) was killed and is still running after ${settings.killTimeoutMs} ms`);
  }
}

interface ProcessRecord {
  pid: number;
  executable: string;
  configDir: string;
}

async function readRecord(path: string): Promise<ProcessRecord | null> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const record = JSON.parse(text) as Partial<ProcessRecord> | null;
    const whole = Number.isInteger(record?.pid) && typeof record?.executable === "string" && typeof record.configDir === "string";
    return whole ? (record as ProcessRecord) : null;
  } catch {
    return null; // a half-written record names no process we could check, so there is nothing to end
  }
}

/** Removes a session's configuration folder, and nothing outside the state folder whatever a record says. */
async function removeConfigDir(configDir: string, settings: Settings): Promise<void> {
  const inside = relative(settings.stateDir, configDir);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) return;
  await rm(configDir, { recursive: true, force: true, maxRetries: 3 });
}

/** Windows paths name the same file in either case. */
const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function untilEnded(stillRuns: () => Promise<boolean>, pid: number, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (await stillRuns()) {
    if (Date.now() >= deadline) throw new OwnNvdaError(`a leftover NVDA (PID ${pid}) does not end`);
    await sleep(RETRY_MS);
  }
}

async function endLeftover(settings: Settings, system: System): Promise<void> {
  const recordPath = join(settings.stateDir, RECORD_FILE);
  const record = await readRecord(recordPath);
  if (record) {
    const runsRecorded = async () => {
      const running = await system.processPath(record.pid);
      return running !== null && samePath(running, record.executable);
    };
    if (await runsRecorded()) {
      system.killPid(record.pid);
      await untilEnded(runsRecorded, record.pid, settings.killTimeoutMs);
    }
    await removeConfigDir(record.configDir, settings);
  }
  await rm(recordPath, { force: true });
}

async function makeConfigDir(settings: Settings, token: string): Promise<string> {
  const configDir = await mkdtemp(join(settings.stateDir, "config-"));
  try {
    await cp(join(settings.installDir, "userConfig"), configDir, { recursive: true });
    await writeFile(join(configDir, ADDON_SETTINGS), JSON.stringify({ commands: true, port: settings.port, token, treeRecording: settings.treeRecording || undefined }));
  } catch (error) {
    await removeConfigDir(configDir, settings);
    throw new OwnNvdaError(`cannot make NVDA's configuration from ${settings.installDir}: ${errorText(error)}`, { cause: error });
  }
  return configDir;
}

function parseHello(line: string): Record<string, unknown> {
  const hello = JSON.parse(line) as Record<string, unknown> | null;
  if (hello?.type !== "hello" || hello.v !== ADDON_PROTOCOL_VERSION) {
    throw new OwnNvdaError(`not a protocol ${ADDON_PROTOCOL_VERSION} hello: ${line.slice(0, 80)}`);
  }
  return hello;
}

/** One connection: our token, then the first line back. Rejects when that is not a `hello` within `ms`. */
function askForHello(port: number, token: string, { ms, signal }: { ms: number; signal: AbortSignal }): Promise<AddonChannel> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    let received = "";
    const fail = (reason: string, refused = false) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      socket.destroy();
      reject(Object.assign(new OwnNvdaError(reason), { refused }));
    };
    const onAbort = () => fail("given up");
    const onClose = () => fail("closed before a hello");
    const onData = (chunk: string) => {
      received += chunk;
      const end = received.indexOf("\n");
      if (end < 0) {
        if (received.length > HELLO_LIMIT_CHARS) fail("no end to the first line");
        return;
      }
      try {
        const hello = parseHello(received.slice(0, end));
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        socket.off("data", onData).off("close", onClose).pause();
        resolve({ socket, hello, unread: received.slice(end + 1) });
      } catch (error) {
        fail(errorText(error));
      }
    };
    const timer = setTimeout(() => fail(`no hello in ${ms} ms`), ms);
    signal.addEventListener("abort", onAbort);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify({ type: "auth", token })}\n`));
    // The listener stays after the hello: a reset before the session reads must not crash the worker.
    socket.on("error", (error: NodeJS.ErrnoException) => fail(error.message, error.code === "ECONNREFUSED"));
    socket.on("data", onData).on("close", onClose);
  });
}

/** It took our token, so this is our NVDA: another version will not become the expected one by waiting. */
function expectVersion(channel: AddonChannel, expected: string): AddonChannel {
  if (channel.hello.nvda === expected) return channel;
  channel.socket.destroy();
  throw new OwnNvdaError(`NVDA is ${String(channel.hello.nvda)}, expected ${expected}`);
}

async function awaitHello(settings: Settings, token: string, watched: Watched, system: System): Promise<AddonChannel> {
  const pause = system.pause ?? ((ms: number, signal: AbortSignal) => sleep(ms, undefined, { signal }));
  const deadline = Date.now() + settings.startTimeoutMs;
  const gone = new AbortController();
  void watched.exited.then(() => gone.abort());
  let lastReason = "never asked";
  while (Date.now() < deadline && !watched.exit()) {
    const ms = Math.max(1, Math.min(HELLO_ATTEMPT_MS, deadline - Date.now()));
    let refused = false;
    const answer = await askForHello(settings.port, token, { ms, signal: gone.signal }).catch((error: unknown) => {
      refused = (error as { refused?: boolean }).refused === true;
      return errorText(error);
    });
    if (typeof answer !== "string") return expectVersion(answer, settings.expectedVersion);
    lastReason = answer;
    await pause(refused ? REFUSED_RETRY_MS : RETRY_MS, gone.signal).catch(() => undefined); // rejects only when NVDA left
  }
  const exit = watched.exit();
  if (exit) throw new OwnNvdaError(`NVDA left while starting: ${exit.error ?? `code ${exit.code}, signal ${exit.signal}`}`);
  throw new OwnNvdaError(`NVDA was not ready in ${settings.startTimeoutMs} ms: ${lastReason}`);
}

interface Session {
  settings: Settings;
  system: System;
  executable: string;
  configDir: string;
  watched: Watched;
}

/** The record is removed only while it is still this session's: a later session writes its own over it. */
async function forget({ settings, configDir }: Pick<Session, "settings" | "configDir">): Promise<void> {
  await removeConfigDir(configDir, settings);
  const recordPath = join(settings.stateDir, RECORD_FILE);
  if ((await readRecord(recordPath))?.configDir === configDir) await rm(recordPath, { force: true });
}

/**
 * `nvda.exe --quit` quits whichever NVDA is running, so it is sent only while ours is. The second process gets the
 * same deadline and is ended with it, because a quit that hangs must not outlive the stop. A quit that cannot be
 * started is not waited for: the caller kills.
 */
async function askToQuit({ settings, system, executable, watched }: Session): Promise<boolean> {
  let quitter: Watched;
  try {
    quitter = watch(system.spawn(executable, ["--quit"]));
  } catch {
    return false; // Node throws some spawn failures at once: the outcome is then "killed", which says no quit worked
  }
  const left = await leftWithin(watched, settings.quitTimeoutMs);
  if (!quitter.exit()) quitter.child.kill("SIGKILL");
  return left;
}

async function stopSession(session: Session, channel: AddonChannel): Promise<StopOutcome> {
  channel.socket.destroy();
  let outcome: StopOutcome = "already-exited";
  if (!session.watched.exit()) {
    outcome = (await askToQuit(session)) ? "quit" : "killed";
    await killStarted(session.watched, session.settings);
  }
  await forget(session);
  return outcome;
}

function running(session: Session, channel: AddonChannel, pid: number): OwnNvda {
  let stopping: Promise<StopOutcome> | undefined;
  const stop = () => {
    stopping ??= stopSession(session, channel).catch((error: unknown) => {
      stopping = undefined; // a stop that failed can be asked again
      throw error;
    });
    return stopping;
  };
  return { pid, channel, exited: session.watched.exited, stop };
}

/** Ends what a failed start left behind. A process that will not end keeps its record, for the next start to try again. */
async function abandon(session: Omit<Session, "watched">, watched: Watched | undefined): Promise<void> {
  if (watched) await killStarted(watched, session.settings);
  await forget(session);
}

async function launch(session: Omit<Session, "watched">, token: string): Promise<OwnNvda> {
  const { settings, system, executable, configDir } = session;
  let watched: Watched | undefined;
  try {
    // The level on the command line wins over the configuration we copy, whose own is OFF: NVDA then says nothing of a freeze or an error.
    const logging = settings.logFile ? ["--log-level", String(DEBUG_LEVEL.number), "--log-file", settings.logFile] : ["--log-level", String(INFO_LEVEL.number)];
    watched = watch(system.spawn(executable, ["--config-path", configDir, ...logging]));
    settings.onSpawned?.();
    const { pid } = watched.child;
    if (pid !== undefined) {
      const record: ProcessRecord = { pid, executable, configDir };
      await writeFile(join(settings.stateDir, RECORD_FILE), JSON.stringify(record));
    }
    const channel = await awaitHello(settings, token, watched, system);
    return running({ ...session, watched }, channel, pid as number);
  } catch (error) {
    await abandon(session, watched).catch((cleanup: unknown) => {
      throw new OwnNvdaError(`${errorText(error)}; and cleaning up failed: ${errorText(cleanup)}`, { cause: error });
    });
    throw error;
  }
}

export async function startOwnNvda(options: OwnNvdaOptions, system: System = windowsSystem()): Promise<OwnNvda> {
  const settings: Settings = { ...DEFAULTS, ...options };
  for (const dir of [settings.installDir, settings.stateDir]) {
    if (!isAbsolute(dir)) throw new OwnNvdaError(`not an absolute path: ${dir}`);
  }
  await mkdir(settings.stateDir, { recursive: true });
  await endLeftover(settings, system);
  const token = randomBytes(32).toString("hex");
  const configDir = await makeConfigDir(settings, token);
  const executable = join(settings.installDir, "nvda.exe");
  return launch({ settings, system, executable, configDir }, token);
}
