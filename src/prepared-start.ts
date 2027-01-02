/**
 * The start made ready ahead of a capture (A11-1046): a new screen reader and then a new browser, that no
 * capture has used. This holds WHEN one may be used; `capture-setup.ts` holds how it is made and ended.
 *
 * It is used once, only for a request with the same backend and browser launch line, only while its processes run,
 * and only while it is fresh: an NVDA left idle between jobs has read the taskbar instead of the page (A11-801). An
 * idle worker never restarts anything on a timer; age is checked only when a request comes.
 */
import { errorText } from "./error-text.ts";

export const PREPARED_MAX_AGE_MS = 2 * 60_000;

/** `treeRecording` is an NVDA made with the add-on's tree record on (A11-1258): neither kind serves the other's capture. */
export type StartRequest = { backend: string; browser: string; launchArgs: readonly string[]; treeRecording?: boolean };

export type Prepared<T> = { request: StartRequest; madeAtMs: number; value: T };

export type PreparedSeams<T> = {
  make: (request: StartRequest) => Promise<T>;
  /** End its processes and delete its profile. */
  end: (value: T, why: string) => Promise<void>;
  /** Do both its processes still run? */
  alive: (value: T) => Promise<boolean>;
  now: () => number;
};

export type Taken<T> = { prepared: true; value: T; ageMs: number } | { prepared: false; why: string };

const sameRequest = (a: StartRequest, b: StartRequest) =>
  a.backend === b.backend && a.browser === b.browser && Boolean(a.treeRecording) === Boolean(b.treeRecording) &&
  JSON.stringify(a.launchArgs) === JSON.stringify(b.launchArgs);

export function createPreparedStart<T>(seams: PreparedSeams<T>) {
  let held: Prepared<T> | null = null;
  /** Why the next request finds nothing held, when something was to be. */
  let notMade: string | null = null;
  let making: Promise<void> | null = null;

  /** Why the held one may not serve this request, or `null` when it may. */
  async function refusal(prepared: Prepared<T>, request: StartRequest): Promise<string | null> {
    if (!sameRequest(prepared.request, request)) return "it was made for another backend, browser launch line or tree recording";
    // Asked before the age: a stale start is ended either way, and a process of it that died is recorded by this enquiry (A11-1061).
    if (!await seams.alive(prepared.value)) return "a process of it had gone";
    const ageMs = seams.now() - prepared.madeAtMs;
    return ageMs > PREPARED_MAX_AGE_MS ? `it was ${Math.round(ageMs / 1000)} s old` : null;
  }

  /** End whatever is held, after anything being made has settled. */
  async function end(why: string): Promise<void> {
    await making;
    const ending = held;
    held = null;
    if (!ending) return;
    notMade = why;
    await seams.end(ending.value, why);
  }

  return {
    end,
    /** Make one for `request`. A failure is kept for the next capture to report, and is not tried again before it. */
    prepare(request: StartRequest): Promise<void> {
      making = (async () => {
        try {
          held = { request, value: await seams.make(request), madeAtMs: seams.now() };
          notMade = null;
        } catch (error) {
          notMade = `the preparation failed: ${errorText(error)}`;
        }
      })();
      return making;
    },
    /** Give the held start to this request and forget it, or end it and say why it may not be used. */
    async take(request: StartRequest): Promise<Taken<T>> {
      await making;
      const prepared = held;
      held = null;
      if (!prepared) {
        const why = notMade ?? "none was made";
        notMade = null;
        return { prepared: false, why };
      }
      const why = await refusal(prepared, request);
      if (why === null) return { prepared: true, value: prepared.value, ageMs: seams.now() - prepared.madeAtMs };
      await seams.end(prepared.value, why);
      return { prepared: false, why };
    },
  };
}
