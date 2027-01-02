/**
 * The worker's guard on its capture browser's memory (A11-650).
 *
 * A kept Edge once outlived captures (before A11-1046), and one of its renderers grew to 5.3 GB while the worker reported
 * `ready: true`. This holds the three decisions that stop that, each behind an injected seam so a Linux test
 * runs them without Edge, NVDA or PowerShell:
 *
 *   `afterCapture`      every capture ends here: tabs closed, browser ended if abandoned or over the limit.
 *   `watchTick`         mid-capture: a process over the limit ends the browser and fails the capture.
 *   `recoverLowMemory`  below the free-memory floor: end the browser, kill strays, wait, and say whether it helped.
 *
 * It also writes what the box's memory was into the capture's marks (A11-1095): `boxMemory` when a capture
 * starts, and `rendererMemory` on each tick.
 *
 * `server.ts` wires the real seams and the timers. No guidepup here.
 */
import { captureFault, FAULT } from "./capture-faults.ts";
import type { BrowserGuardDependencies } from "./browser-guard.types.ts";
import { describeOver, type BrowserProcess, type MemorySample } from "./browser-memory.ts";
import { errorText } from "./error-text.ts";

export type { BrowserGuardDependencies } from "./browser-guard.types.ts";

/** Consecutive unreadable samples (3 x the 10 s watch) before the watchdog stops trusting a browser it cannot see. */
const MAX_UNREADABLE_TICKS = 3;

/** Poll free memory until it reaches the floor or `recoveryMs` passes; returns the last reading. */
async function waitForFreeMemory(deps: BrowserGuardDependencies): Promise<number> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const now = deps.now ?? Date.now;
  const deadline = now() + deps.recoveryMs;
  let freeMb = deps.freeMemoryMb();
  while (freeMb < deps.floorMb && now() < deadline) {
    await sleep(deps.pollMs ?? 2_000);
    freeMb = deps.freeMemoryMb();
  }
  return freeMb;
}

/** A diagnostic must never stop the guard from doing its work, so a throwing sink is swallowed. */
function recordMark(deps: BrowserGuardDependencies, event: string, info: Record<string, unknown>) {
  try { deps.mark(event, info); }
  catch (e) { deps.log(`  could not record the ${event} mark: ${e instanceof Error ? e.message : e}`); }
}

/** How many programs a tick's mark names; `programsMb` still sums all of them. */
const MARKED_PROGRAMS = 6;
/** Named on every mark while they run, however small: the ticket asks how NVDA, Edge and node grow (A11-1095). */
const TRACKED_PROGRAMS = ["msedge.exe", "nvda.exe", "node.exe"];

/**
 * One `rendererMemory` mark per watchdog tick (A11-700): the largest process of the sample the tick already took,
 * so a `renderer-over-limit` record shows the curve and the phase it grew in, with the box's free memory and its
 * largest programs (A11-1095) and what the worker's own process holds (A11-1245). A diagnostic, never evidence of speech.
 */
function markRendererMemory(sample: MemorySample, deps: BrowserGuardDependencies) {
  if (sample.error !== null) return;
  const [largest] = [...sample.processes].sort((a, b) => b.mb - a.mb);
  // `atMs` is the server's to stamp, relative to the capture's start, like every other mark's.
  recordMark(deps, "rendererMemory", {
    largestMb: largest?.mb ?? 0, processType: largest?.type ?? null, processCount: sample.processes.length,
    freeMb: deps.freeMemoryMb(),
    programs: sample.programs.slice(0, MARKED_PROGRAMS),
    tracked: sample.programs.filter((program) => TRACKED_PROGRAMS.includes(program.name.toLowerCase())),
    programsMb: sample.programs.reduce((total, program) => total + program.mb, 0),
    ...workerMemoryMark(deps),
  });
}

/** What the worker's node process holds, by kind (A11-1245), as `dependencies` reads it; nothing where it cannot. */
function workerMemoryMark(dependencies: BrowserGuardDependencies) {
  try {
    return { worker: inMegabytes(dependencies.workerMemory()) };
  } catch (error) {
    dependencies.log(`  could not read the worker's memory: ${errorText(error)}`);
    return {};
  }
}

/** Each figure of `usage`, which is in bytes, in MB. */
function inMegabytes(usage: ReturnType<BrowserGuardDependencies["workerMemory"]>) {
  const { rss, heapUsed, heapTotal, external, arrayBuffers } = usage;
  return {
    rssMb: rounded(rss), heapUsedMb: rounded(heapUsed), heapTotalMb: rounded(heapTotal), externalMb: rounded(external),
    arrayBuffersMb: rounded(arrayBuffers),
  };
}

function rounded(bytes: number) {
  return Math.round(bytes / (1024 * 1024));
}

export function createBrowserGuard(deps: BrowserGuardDependencies) {
  const { watch, floorMb, log } = deps;
  let capture: { reject: (error: Error) => void } | null = null;
  let unreadableTicks = 0;

  async function endBecause(why: string, info: Record<string, unknown>) {
    log(`  ending the capture browser: ${why}`);
    deps.mark("browserEnded", { why, ...info });
    await deps.endBrowser().catch((e) => log(`  could not end the browser: ${e instanceof Error ? e.message : e}`));
  }

  /** Name the largest offender on the mark: the type, PID and MB are what a reader needs to find the page. */
  function endBecauseOver(over: BrowserProcess[]) {
    const [worst] = over;
    return endBecause("a browser process is over the memory limit",
      { processType: worst.type, pid: worst.pid, mb: worst.mb, limitMb: watch.limitMb });
  }

  async function endBecauseUnreadable(target: { reject: (error: Error) => void }, error: string | null, ticks: number) {
    await endBecause("the browser's memory could not be read", { error, ticks });
    target.reject(captureFault(FAULT.RENDERER_OVER_LIMIT,
      `the capture's browser was ended because its memory could not be read for ${ticks} checks in a row `
      + `(${error}); an unreadable browser is not assumed to be under the ${watch.limitMb} MB limit`));
  }

  return {
    /**
     * Arm the watchdog for one capture. The returned promise never resolves; it REJECTS with
     * `renderer-over-limit` if the watchdog ends the browser, and the caller races it against the capture so
     * the capture fails at once rather than waiting out a hard timeout on a browser that is already gone.
     */
    beginCapture(): { failure: Promise<never>; end: () => void } {
      unreadableTicks = 0;
      const failure = new Promise<never>((_resolve, reject) => { capture = { reject }; });
      failure.catch(() => undefined); // an unraced rejection must not become an unhandled one
      // What the box has after the last capture's cleanup and before this one loads anything.
      recordMark(deps, "boxMemory", { freeMb: deps.freeMemoryMb() });
      return { failure, end: () => { capture = null; } };
    },

    /** One watchdog tick while a capture runs. */
    async watchTick(): Promise<void> {
      const armed = capture; // THIS capture's: a tick that outlives it must not end the next one's browser
      const sample = await watch.sample();
      if (!armed || capture !== armed) return;
      // FAIL CLOSED, but not on the first miss: one slow PowerShell call must not fail a healthy capture. An
      // unreadable list for MAX_UNREADABLE_TICKS in a row is "unknown", and unknown must not authorize reuse.
      unreadableTicks = sample.error === null ? 0 : unreadableTicks + 1;
      markRendererMemory(sample, deps);
      const unreadable = unreadableTicks >= MAX_UNREADABLE_TICKS;
      if (sample.over.length === 0 && !unreadable) return;
      const target = armed;
      capture = null; // once: the browser is being ended, a second tick must not end the next one
      if (unreadable) return endBecauseUnreadable(target, sample.error, unreadableTicks);
      const named = describeOver(sample.over, watch.limitMb);
      await endBecauseOver(sample.over);
      target.reject(captureFault(FAULT.RENDERER_OVER_LIMIT,
        `the capture's browser was ended because ${named}; one page must not take the guest`));
    },

    /**
     * After ANY capture: success, failure, a recovered retry or an abandonment.
     *
     * An abandoned capture's orphan is still driving the browser, so closing tabs is not enough: the
     * browser itself is ended. Otherwise the tabs are closed and the browser is ended only if a process of
     * it is over the limit.
     */
    async afterCapture({ abandoned }: { abandoned: boolean }): Promise<void> {
      if (abandoned) {
        await endBecause("the capture was abandoned and may still be driving it", {});
        return;
      }
      await deps.closeTabs().catch((e) => log(`  could not close the capture's tabs: ${e instanceof Error ? e.message : e}`));
      const sample = await watch.sample();
      if (sample.over.length) {
        await endBecauseOver(sample.over);
      } else if (sample.error !== null) {
        // Unknown is not "under the limit": the next capture cold-starts a clean browser rather than reusing one
        // that may be holding 5 GB. A starved guest, where the read times out, is exactly where this matters.
        await endBecause("the browser's memory could not be read after the capture", { error: sample.error });
      }
    },

    /**
     * Below the floor, get memory back before taking work. `ok: false` means it is still below after
     * `recoveryMs`, so the caller refuses the capture instead of starting one that would fail.
     */
    async recoverLowMemory(): Promise<{ ok: boolean; recovered: boolean; freeMb: number }> {
      let freeMb = deps.freeMemoryMb();
      if (freeMb >= floorMb) return { ok: true, recovered: false, freeMb };
      log(`  ${freeMb} MB free is below the ${floorMb} MB floor: restarting the capture browser before taking work`);
      await endBecause(`free memory ${freeMb} MB is below the ${floorMb} MB floor`, { freeMb, floorMb });
      await deps.killStrays().catch((e) => log(`  could not kill stray browsers: ${e instanceof Error ? e.message : e}`));
      freeMb = await waitForFreeMemory(deps);
      return { ok: freeMb >= floorMb, recovered: true, freeMb };
    },
  };
}
