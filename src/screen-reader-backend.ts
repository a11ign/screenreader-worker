/**
 * Which screen-reader backend a capture drives (A11-814): guidepup, or OUR NVDA. Chosen per capture by the request's
 * `screenReaderBackend`, and recorded in the capture's environment. Guidepup is the default.
 */
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { captureFault, FAULT } from "./capture-faults.ts";
import type { OwnNvdaOptions } from "./own-nvda/lifecycle.ts";
import type { OwnSession } from "./own-nvda/session.ts";
import type { CaptureDiagnostics } from "./capture-pure.ts";

export type ScreenReaderBackend = "guidepup" | "own";

/** The NVDA our build is made of (`nvda/pin.json` in `a11ign/nvda-speech-stream`); the add-on's `hello` must say it. */
export const OWN_NVDA_VERSION = "2026.3.2";

/** The request boundary: anything but the two names is refused, so a misspelling never runs the other stack. */
export function requestedBackend(value: unknown): ScreenReaderBackend {
  if (value === undefined || value === null) return "guidepup";
  if (value === "guidepup" || value === "own") return value;
  throw new Error(`screenReaderBackend is "guidepup" or "own", got ${JSON.stringify(value)}`);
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
export function backendEnvironment<T extends object>(environment: T, backend: ScreenReaderBackend = "guidepup") {
  return {
    ...environment,
    screenReaderBackend: backend,
    ...(backend === "own" ? { screenReaderVersion: OWN_NVDA_VERSION, guidepupVersion: "none" } : {}),
  };
}

/** Our NVDA's session while it is the one this capture reads with; `null` for guidepup. A worker runs one capture at a time. */
let reading: OwnSession | null = null;

export function readingWith(own: OwnSession | null): void {
  reading = own;
  own?.beginCapture();
}

/** What our NVDA recorded of this capture, into its diagnostics; nothing for a guidepup capture. */
export function markScreenReaderRecord(diag: Pick<CaptureDiagnostics, "mark">): void {
  if (reading) diag.mark("ownNvdaRecord", { ...reading.record() });
}

/** The fault that ended our NVDA's session during this capture, however the call that met it caught it. */
export function screenReaderFault(): Error | null {
  return reading?.fault() ?? null;
}

/**
 * As a capture begins: nothing of an earlier capture's screen reader is this one's, and `own` on a worker without our
 * NVDA is refused before a browser is opened for it.
 */
export function forBackend(backend: ScreenReaderBackend | undefined): void {
  readingWith(null);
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
    markScreenReaderRecord(diag);
  }
}
