/**
 * Hold the worker until an abandoned capture has ended (A11-691).
 *
 * A capture the worker abandons (`renderer-over-limit`, `hard-timeout`) cannot be killed: its
 * `captureWithNvda` goes on with its phases. Until it ends it sends NVDA keys, and its `finally` stops the
 * screen reader of WHATEVER capture runs then and leaves a browser-less desktop to the worker's own console
 * (`cmd.exe`, read as `terminal`). The worker used to release `busy` at once, so the next capture on the box
 * read nonsense. On A11-673's gate job both captures that ran right after an abandonment broke that way.
 *
 * Guidepup-free on purpose, so a Linux test runs it. `server.ts` imports it, so it is in `worker-files.ts`.
 */

import { FAULT, faultCode } from "./capture-faults.ts";
import { errorText } from "./error-text.ts";

export type SettleResult = { waitedMs: number; settled: boolean };

export type AttemptTracker = {
  /** Record one capture attempt while it runs. Returns the same promise, so a call site stays one expression. */
  track<T>(attempt: Promise<T>): Promise<T>;
  /** How many tracked attempts are still running. */
  running(): number;
  /** Resolves once no tracked attempt is running, including one tracked while it waited. Never rejects. */
  idle(): Promise<void>;
  /** `idle`, but reports `settled: false` once `capMs` has passed with an attempt still running. */
  untilAbandonedSettled(options: { capMs: number; now: () => number; sleep: (ms: number) => Promise<void> }): Promise<SettleResult>;
};

export function createAttemptTracker(): AttemptTracker {
  const live = new Set<Promise<unknown>>();
  const idle = async (): Promise<void> => {
    while (live.size > 0) await Promise.allSettled([...live]);
  };
  return {
    track(attempt) {
      // Its own branch, so a rejection is observed here and the caller's `await` still sees it.
      const watched = attempt.then(() => undefined, () => undefined).finally(() => live.delete(watched));
      live.add(watched);
      return attempt;
    },
    running: () => live.size,
    idle,
    async untilAbandonedSettled({ capMs, now, sleep }) {
      const startedAt = now();
      const outcome = await Promise.race([idle().then(() => true), sleep(capMs).then(() => false)]);
      return { waitedMs: now() - startedAt, settled: outcome };
    },
  };
}

export type ReleaseAfterCapture = {
  /** The capture was abandoned: an orphan may still be running. */
  abandoned: boolean;
  /** End the capture's browser and clean up. Awaited for an abandoned capture, started and left for others. */
  cleanup: () => Promise<void>;
  /** Waits for the orphan, up to the cap. */
  untilSettled: () => Promise<SettleResult>;
  /** Waits for the orphan with no cap, after the cap passed with it still running. */
  untilIdle: () => Promise<void>;
  /** Said once, when the cap passes with the orphan still running. */
  onStillRunning: (result: SettleResult) => void;
  /** Said once, when the wait is over. */
  onSettled: (result: SettleResult) => void;
  /** Frees the worker for the next capture. */
  release: () => void;
};

/**
 * "May the next capture start?" A capture that was not abandoned frees the worker at once, as before. An
 * abandoned one frees it only after its cleanup and after the orphan has ended. When the cap passes with the
 * orphan still running, the worker stays busy and says so: releasing then is the defect itself.
 */
export async function releaseAfterCapture(step: ReleaseAfterCapture): Promise<void> {
  if (!step.abandoned) {
    void step.cleanup().catch(() => undefined);
    step.release();
    return;
  }
  try {
    await step.cleanup().catch(() => undefined);
    const result = await step.untilSettled();
    if (!result.settled) {
      step.onStillRunning(result);
      const startedAt = Date.now();
      await step.untilIdle();
      step.onSettled({ waitedMs: result.waitedMs + (Date.now() - startedAt), settled: true });
    } else {
      step.onSettled(result);
    }
  } finally {
    step.release();
  }
}

/** A capture whose orphan is still driving the browser and NVDA: it ran out of time, its browser was ended under it, a JavaScript dialog (A11-737) blocked it, or its browser froze (A11-1161). */
export const isAbandonment = (error: unknown) => [FAULT.HARD_TIMEOUT, FAULT.RENDERER_OVER_LIMIT, FAULT.PAGE_JS_DIALOG, FAULT.EDGE_FROZEN].includes(faultCode(error) ?? "");

/** How long a frozen attempt gets to end once its browser has gone: the crashed captures of A11-1151 took about 12 s. */
export const FROZEN_SETTLE_MS = 30_000;

export type FrozenAttemptDeps = {
  attempts: Pick<AttemptTracker, "untilAbandonedSettled">;
  stopScreenReader: () => Promise<unknown>;
  endBrowser: () => Promise<unknown>;
  log: (line: string) => void;
  settleMs?: number;
};

/**
 * A11-1161: a frozen attempt is still running when it is failed. Stop NVDA, end its browser and wait for it, so that the retry never
 * runs beside it. `false` when it has not stopped in time, and then there is no retry.
 */
export async function endFrozenAttempt({ attempts, stopScreenReader, endBrowser, log, settleMs = FROZEN_SETTLE_MS }: FrozenAttemptDeps): Promise<boolean> {
  const failed = (what: string) => (error: unknown) => log(`  could not ${what} of the frozen capture: ${errorText(error)}`);
  await stopScreenReader().catch(failed("stop NVDA"));
  await endBrowser().catch(failed("end the browser"));
  const { settled } = await attempts.untilAbandonedSettled({
    capMs: settleMs, now: Date.now, sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); }),
  });
  if (!settled) log(`  the frozen capture has not stopped after ${settleMs} ms, so it is not taken again`);
  return settled;
}

export type LastAbandoned = { url: string; fault: string | null; waitedMs: number; settled: boolean };

export type WorkerReleaseDeps = {
  attempts: Pick<AttemptTracker, "idle" | "untilAbandonedSettled">;
  capMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Ends the capture's browser; `abandoned` says the capture was abandoned. */
  endBrowser: (abandoned: boolean) => Promise<void>;
  log: (line: string) => void;
  setLastAbandoned: (last: LastAbandoned) => void;
  /** Frees the worker: `busy` and `inFlight`, in one synchronous step. */
  release: () => void;
};

/**
 * What `server.ts`'s capture handler runs last, with its collaborators injected so a Linux test runs the real decision:
 * the abandonment is read from the capture's own error here, not passed in by the caller.
 */
export function createWorkerRelease(deps: WorkerReleaseDeps) {
  return ({ url, failure }: { url: string; failure: unknown }): Promise<void> => {
    const abandoned = isAbandonment(failure);
    const fault = faultCode(failure) ?? null;
    const note = (waitedMs: number, settled: boolean) => deps.setLastAbandoned({ url, fault, waitedMs, settled });
    return releaseAfterCapture({
      abandoned,
      cleanup: () => deps.endBrowser(abandoned),
      untilSettled: () => deps.attempts.untilAbandonedSettled({ capMs: deps.capMs, now: deps.now, sleep: deps.sleep }),
      untilIdle: () => deps.attempts.idle(),
      onStillRunning: ({ waitedMs }) => {
        note(waitedMs, false);
        deps.log(`  abandoned capture still running after ${waitedMs} ms; refusing captures until it ends`);
      },
      onSettled: ({ waitedMs }) => {
        note(waitedMs, true);
        deps.log(`  abandoned capture ended after ${waitedMs} ms; the worker is free`);
      },
      release: deps.release,
    });
  };
}
