/**
 * Which screen-reader backend a capture drives (A11-814): guidepup, or OUR NVDA. Chosen per capture by the request's
 * `screenReaderBackend`, and recorded in the capture's environment. Our NVDA is the default (A11-933).
 */
import { FOCUS_PLACE_MODES, type FocusPlaceMode } from "./focus-place.ts";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { captureFault, FAULT } from "./capture-faults.ts";
import type { OwnNvdaOptions } from "./own-nvda/lifecycle.ts";
import type { OwnSession, ReadLiveText } from "./own-nvda/session.ts";
import type { CaptureDiagnostics } from "./capture-pure.ts";
import type { PressWaitRequest } from "./end-of-speech.ts";
import type { PageChanges } from "./page-changes.ts";
import { TREE_RECORDING_MARK, treeRecordingSummary } from "./own-nvda/tree-recording.ts";

export type ScreenReaderBackend = "guidepup" | "own";

/**
 * What a worker reads with where a capture names none: our NVDA, or what the machine's `A11Y_SCREEN_READER_BACKEND` says
 * (A11-933). A worker without our NVDA refuses such a capture, and never reads with guidepup unasked.
 */
export function defaultBackend(env: Record<string, string | undefined> = process.env): ScreenReaderBackend {
  const named = env.A11Y_SCREEN_READER_BACKEND || "own";
  if (named === "guidepup" || named === "own") return named;
  throw new Error(`A11Y_SCREEN_READER_BACKEND is "guidepup" or "own", got ${JSON.stringify(named)}`);
}

/** Read once, as the worker starts: a misspelled setting ends it there. */
export const DEFAULT_BACKEND: ScreenReaderBackend = defaultBackend();

/** The NVDA our build is made of (`nvda/pin.json` in `a11ign/nvda-speech-stream`); the add-on's `hello` must say it. */
export const OWN_NVDA_VERSION = "2026.3.2";

/** The request boundary: anything but the two names is refused, so a misspelling never runs the other stack. */
export function requestedBackend(value: unknown): ScreenReaderBackend {
  if (value === undefined || value === null) return DEFAULT_BACKEND;
  if (value === "guidepup" || value === "own") return value;
  throw new Error(`screenReaderBackend is "guidepup" or "own", got ${JSON.stringify(value)}`);
}

const MAX_STEP_PAUSE_MS = 1_000;

/**
 * The request's `ownStepPauseMs` (A11-903): a pause after each key of our NVDA's session, for an experiment that needs
 * a slower read. Refused for guidepup, which has no such session, so it is never silently ignored.
 */
export function requestedStepPause(value: unknown, backend: ScreenReaderBackend): number {
  if (value === undefined || value === null) return 0;
  if (backend !== "own") throw new Error('ownStepPauseMs needs screenReaderBackend "own"');
  if (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_STEP_PAUSE_MS) return value as number;
  throw new Error(`ownStepPauseMs is a whole number from 0 to ${MAX_STEP_PAUSE_MS}, got ${JSON.stringify(value)}`);
}

/**
 * The request's `ownPressAtOnce` (A11-969): leave out the rest our NVDA's capture takes before a press, for the recording
 * that shows what the rest is for. Refused for guidepup, which never rests.
 */
export function requestedPressAtOnce(value: unknown, backend: ScreenReaderBackend): boolean {
  if (value === undefined || value === null) return false;
  if (backend !== "own") throw new Error('ownPressAtOnce needs screenReaderBackend "own"');
  if (typeof value === "boolean") return value;
  throw new Error(`ownPressAtOnce is true or false, got ${JSON.stringify(value)}`);
}

/**
 * The request's `pressEnd` (A11-1049): `"signals"` ends the wait after a press on the browser's and NVDA's own signals.
 * Refused for guidepup, which cannot say what NVDA has queued, so a capture marked `signals` saw both.
 */
export function requestedPressEnd(value: unknown, backend: ScreenReaderBackend): "signals" | undefined {
  if (value === undefined || value === null) return undefined;
  if (backend !== "own") throw new Error('pressEnd needs screenReaderBackend "own"');
  if (value === "signals") return value;
  throw new Error(`pressEnd is "signals", got ${JSON.stringify(value)}`);
}

/**
 * The request's `ownCatchUp` (A11-1091), for measuring only: `false` presses each key without waiting for the page near it
 * and NVDA's buffer to have caught up. Refused for guidepup, which has no such wait.
 */
export function requestedCatchUp(value: unknown, backend: ScreenReaderBackend): boolean {
  if (value === undefined || value === null) return true;
  if (backend !== "own") throw new Error('ownCatchUp needs screenReaderBackend "own"');
  if (typeof value === "boolean") return value;
  throw new Error(`ownCatchUp is true or false, got ${JSON.stringify(value)}`);
}

/**
 * The request's `ownFocusPlace` (A11-1124): `"record"` notes where the page and NVDA have the focus before each NVDA+Tab,
 * then asks both again after it (`focus-place.ts`). Refused for guidepup.
 */
export function requestedFocusPlace(value: unknown, backend: ScreenReaderBackend): FocusPlaceMode {
  if (value === undefined || value === null) return "off";
  if (backend !== "own") throw new Error('ownFocusPlace needs screenReaderBackend "own"');
  if ((FOCUS_PLACE_MODES as readonly unknown[]).includes(value)) return value as FocusPlaceMode;
  throw new Error(`ownFocusPlace is "off" or "record", got ${JSON.stringify(value)}`);
}

/**
 * The request's `ownTreeRecording` (A11-1258), for finding causes only: our NVDA's add-on records the buffer each key was
 * read from, so that a line can be traced to its node. Refused for guidepup, which has no add-on of ours, and beside
 * `auth`, because the record holds the page's text (ADR 0047). `value` is the field, `backend` the request's reader.
 */
export function requestedTreeRecording(value: unknown, backend: ScreenReaderBackend, auth?: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (backend !== "own") throw new Error('ownTreeRecording needs screenReaderBackend "own"');
  if (typeof value !== "boolean") throw new TypeError(`ownTreeRecording is true or false, got ${JSON.stringify(value)}`);
  if (value && auth !== undefined && auth !== null) throw new Error("ownTreeRecording cannot be combined with auth: the record holds the page's text");
  return value;
}

const MAX_PRESS_END_CHECK_MS = 5_000;

/** The request's `pressEndCheckMs` (A11-1049), for measuring only: listen on after a press's wait, and count what came. */
export function requestedPressEndCheck(value: unknown, backend: ScreenReaderBackend): number {
  if (value === undefined || value === null) return 0;
  if (backend !== "own") throw new Error('pressEndCheckMs needs screenReaderBackend "own"');
  if (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_PRESS_END_CHECK_MS) return value as number;
  throw new Error(`pressEndCheckMs is a whole number from 0 to ${MAX_PRESS_END_CHECK_MS}, got ${JSON.stringify(value)}`);
}

/**
 * Where our NVDA is unpacked (`A11Y_OWN_NVDA_DIR`, else `%LOCALAPPDATA%\\a11ign\\own-nvda`) and where its sessions
 * write. Refused by name where it is not installed.
 */
export function ownNvdaInstall(env: Record<string, string | undefined> = process.env): OwnNvdaOptions {
  const home = env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "a11ign") : null;
  const installDir = env.A11Y_OWN_NVDA_DIR || (home ? join(home, "own-nvda") : "");
  if (!isAbsolute(installDir) || !existsSync(join(installDir, "nvda.exe"))) {
    throw captureFault(FAULT.OWN_NVDA_NOT_INSTALLED,
      `screenReaderBackend "own": our NVDA is not installed on this worker (no nvda.exe in ${installDir || "A11Y_OWN_NVDA_DIR, which is not set"})`);
  }
  return { installDir, stateDir: `${installDir}-state`, expectedVersion: OWN_NVDA_VERSION, ...LIFECYCLE_BOUNDS };
}

/**
 * Under the worker's own 60 s bound on a start and 35 s on a stop, with room for ending a leftover, copying the
 * configuration and the kill: the lifecycle's error, which names what happened, is then the one that surfaces.
 */
const LIFECYCLE_BOUNDS = { startTimeoutMs: 45_000, quitTimeoutMs: 20_000 };

/**
 * The capture's environment, saying which backend read it. A capture by our NVDA also says whose NVDA that was: it
 * reports no guidepup version, so a cache keyed on the two versions never gives it a guidepup capture's place.
 */
export function backendEnvironment<T extends object>(environment: T, backend: ScreenReaderBackend = DEFAULT_BACKEND) {
  return {
    ...environment,
    screenReaderBackend: backend,
    ...(backend === "own" ? { screenReaderVersion: OWN_NVDA_VERSION, guidepupVersion: "none" } : {}),
  };
}

/** Our NVDA's session while it is the one this capture reads with; `null` for guidepup. A worker runs one capture at a time. */
let reading: OwnSession | null = null;
/** What this capture's request asked of our session, which is given it as the capture starts to read with it. */
let requested = { stepPauseMs: 0, pressAtOnce: false, catchUp: true, focusPlace: "off" as FocusPlaceMode, treeRecording: false };
const NO_PRESS_REQUEST: PressWaitRequest = { signals: false, checkMs: 0, mark: () => undefined };
let pressRequest = NO_PRESS_REQUEST;

/** How this capture waits after a press, and where each press's `pressWait` mark goes. */
export function pressWaitRequest(): PressWaitRequest {
  return pressRequest;
}

/** Whether this capture rests before a press (`press-rest.ts`): our NVDA reads it, and the request did not say `ownPressAtOnce`. */
export function restsBeforePress(): boolean {
  return reading !== null && !requested.pressAtOnce;
}

/**
 * `watchPage` makes the page watch our session asks; a capture that asked for no waits and no focus place gets none. `liveText` reads
 * the page's live-text log, which every capture's answers go by (A11-1122).
 */
export function readingWith(own: OwnSession | null, watchPage?: () => PageChanges, liveText?: ReadLiveText): void {
  reading = own;
  const asksPage = requested.catchUp || requested.focusPlace !== "off";
  const { treeRecording, ...waits } = requested;
  own?.beginCapture({ ...waits, ...(treeRecording && { treeRecording }), page: asksPage && watchPage ? watchPage() : null, liveText: liveText ?? null });
}

/**
 * What our NVDA recorded of this capture, into its diagnostics; nothing for a guidepup capture. A capture that asked for
 * the tree record also says whether that record is whole (A11-1296). `diag` is the capture's.
 */
export function markScreenReaderRecord(diag: Pick<CaptureDiagnostics, "mark">): void {
  if (!reading) return;
  const record = reading.record();
  diag.mark("ownNvdaRecord", { ...record });
  if (requested.treeRecording) diag.mark(TREE_RECORDING_MARK, { ...treeRecordingSummary(record) });
}

/** What our NVDA said it read this capture's documents through; empty for guidepup, which cannot say. */
export function documentApisRead(): readonly string[] {
  return reading?.record().documentApis ?? [];
}

/** The fault that ended our NVDA's session during this capture, however the call that met it caught it. */
export function screenReaderFault(): Error | null {
  return reading?.fault() ?? null;
}

/**
 * As a capture begins: nothing of an earlier capture's screen reader is this one's, and `own` on a worker without our
 * NVDA is refused before a browser is opened for it.
 */
export function forBackend(backend: ScreenReaderBackend | undefined, ownStepPauseMs: number = 0, ownPressAtOnce: boolean = false,
  { press = NO_PRESS_REQUEST, catchUp = true, focusPlace = "off", treeRecording = false }: { press?: PressWaitRequest; catchUp?: boolean; focusPlace?: FocusPlaceMode; treeRecording?: boolean } = {}): void {
  readingWith(null);
  pressRequest = press;
  requested = { stepPauseMs: ownStepPauseMs, pressAtOnce: ownPressAtOnce, catchUp, focusPlace, treeRecording };
  if (backend === "own") ownNvdaInstall();
}

/**
 * The capture's phases, then what the screen reader has to say about them. Our NVDA's fault fails the capture: the
 * phases catch most failed calls and carry on, and what they then recorded would read as silence.
 */
export async function runOnScreenReader<T>(phases: () => Promise<T>, diag: Pick<CaptureDiagnostics, "mark">): Promise<T> {
  try {
    const result = await phases();
    const fault = screenReaderFault();
    if (fault) throw fault;
    return result;
  } catch (error) {
    throw screenReaderFault() ?? error;
  } finally {
    await finishScreenReaderRecord(diag);
  }
}

/** What is read of our NVDA into `diag` as a capture ends, also a failed one. */
async function finishScreenReaderRecord(diag: Pick<CaptureDiagnostics, "mark">): Promise<void> {
  await closeTreeRecord();
  markScreenReaderRecord(diag);
  reading?.endCapture();
}

/** A capture that asked for the tree record takes what the add-on still holds, before the record is read. */
async function closeTreeRecord(): Promise<void> {
  if (requested.treeRecording) await reading?.closeRecord();
}
