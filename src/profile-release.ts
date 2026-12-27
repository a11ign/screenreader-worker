/**
 * End the capture profile's browser, and say who holds a file when one still will not go (A11-679).
 *
 * A11-667's clean-state step deletes the profile's page-state stores before Edge launches. On 2026-12-17 an
 * earlier Edge was still running on the profile, held `Default/History` and `Default/Sessions` open, and two
 * captures in a row failed `browser-state-not-cleared`; the box was dropped. `closeBrowser` does not make sure
 * the browser is gone (an unowned one's `taskkill` is not awaited; an owned one's `kill()` ends the main PID
 * only), so the clean-state step ends the profile's processes itself, AWAITED, before it deletes anything.
 *
 * Every Windows call is a seam, so a Linux test runs the whole order with fakes. No guidepup here.
 */

/** The longest wait for the profile's processes to leave the list, and how often it is read. */
export const PROFILE_RELEASE_MAX_MS = 10_000;
export const PROFILE_RELEASE_POLL_MS = 250;

export type ProfileProcess = { pid: number; type: string };
export type ProcessListing = { ok: true; processes: ProfileProcess[] } | { ok: false; reason: string };

export type ProfileSeams = {
  /** The capture profile's processes (matched on `--user-data-dir`, so another profile's Edge is never listed). */
  list: () => Promise<ProcessListing>;
  /** End these PIDs and their children, and return once `taskkill` has. Nothing matching is not an error. */
  end: (pids: number[]) => Promise<void>;
  /** The fallback when `list` cannot be read: end every process of the browser's image. */
  endImage: () => Promise<void>;
  sleep: (ms: number) => Promise<unknown>;
  now: () => number;
};

/** What `profileProcessesEnded` records. The mark is written even when nothing was found. */
export type ProfileEnded = {
  found: ProfileProcess[];
  remaining: number[];
  waitedMs: number;
  listError?: string;
};

/**
 * End every process of the capture profile and wait, at most `PROFILE_RELEASE_MAX_MS`, for them to leave.
 * The process exiting is what closes its handles. Never throws.
 */
export async function releaseProfile(seams: ProfileSeams): Promise<ProfileEnded> {
  const started = seams.now();
  const first = await seams.list().catch((error): ProcessListing => ({ ok: false, reason: errorReason(error) }));
  if (!first.ok) {
    await seams.endImage().catch(() => undefined);
    return { found: [], remaining: [], waitedMs: seams.now() - started, listError: first.reason };
  }
  if (first.processes.length === 0) return { found: [], remaining: [], waitedMs: seams.now() - started };
  await seams.end(first.processes.map((p) => p.pid)).catch(() => undefined);
  let remaining = first.processes.map((p) => p.pid);
  while (seams.now() - started < PROFILE_RELEASE_MAX_MS) {
    const again = await seams.list().catch((): ProcessListing => ({ ok: false, reason: "unreadable" }));
    // An unreadable list is "unknown", never "gone": keep waiting, and the bound ends it.
    if (again.ok) {
      remaining = again.processes.map((p) => p.pid);
      if (remaining.length === 0) break;
    }
    await seams.sleep(PROFILE_RELEASE_POLL_MS);
  }
  return { found: first.processes, remaining, waitedMs: seams.now() - started };
}

const errorReason = (error: unknown) => (error instanceof Error ? error.message : String(error));

// --- Who holds a file ---------------------------------------------------------------------------------------
