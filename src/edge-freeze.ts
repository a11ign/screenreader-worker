/**
 * A FROZEN EDGE (A11-1161): the browser's process lives and its DevTools port is silent. A watch beside the capture asks `/json/list`, and
 * when a question stays unanswered for `silenceMs` it looks at Edge's window thread once, marks `edgeFrozen` and fails the attempt as
 * `edge-frozen`. A refused or reset connection is not silence, and neither is a browser whose process has ended: both are told as before.
 *
 * The capture's own questions cannot do this: most probes catch a failed one and go on.
 */
import { forgetAbandonedCdpCalls, openCdpCalls, type OpenCalls } from "./cdp-calls.ts";
import { captureFault, FAULT } from "./capture-faults.ts";
import { lookAtEdgeThread, LOOK_TIMEOUT_MS, type ThreadLook } from "./edge-thread-look.ts";
import { readFrozenStack, type FrozenStack } from "./nvda-frozen-stack.ts";

export const ASK_EVERY_MS = 3_000;
/** The patience the worker already has with a busy Edge: three tries of 15 s. */
export const SILENCE_MS = 45_000;
/** From the first unanswered moment to the fault, at most. */
export const FROZEN_VERDICT_MS = ASK_EVERY_MS + SILENCE_MS + LOOK_TIMEOUT_MS;

export type EdgeBrowser = { pid?: number; exitCode?: number | null; signalCode?: string | null } | null;
type Mark = (event: string, info?: Record<string, unknown>) => void;

/** `refused`: the connection was refused or reset. A question that gets no answer stays open. */
export type ListAnswer = "answered" | "refused";

export type EdgeWatchDeps = {
  askList: (signal: AbortSignal) => Promise<ListAnswer>;
  look?: (pid: number) => Promise<ThreadLook>;
  openCalls?: () => OpenCalls;
  /** What NVDA's own log says of its threads, when it stands still as well. */
  nvdaStack?: () => FrozenStack;
  askEveryMs?: number;
  silenceMs?: number;
};

export type EdgeWatch = {
  /**
   * Watch this browser, from the first time its port answers. `heard`: its port already did, as that of an Edge prepared ahead of the
   * capture, so a silence counts from the start.
   */
  arm: (browser: EdgeBrowser, mark: Mark, heard?: boolean) => void;
  /** Rejects with the `edge-frozen` fault, or never settles. */
  frozen: Promise<never>;
  /**
   * Before anything closes Edge: resolves at once when the port answers, and otherwise when it answers, the process ends, or the verdict
   * and its look are done. `true` when the verdict is frozen.
   */
  settle: () => Promise<boolean>;
  /**
   * This worker is closing the browser it watches. Before `arm` it says nothing: a start first closes what an earlier one left, and the
   * watch must still start on the browser that follows.
   */
  closing: () => void;
  /** The attempt is over. */
  disarm: () => void;
};

const processEnded = (browser: EdgeBrowser) => typeof browser?.exitCode === "number" || typeof browser?.signalCode === "string";

type Heard = ListAnswer | "silent" | "disarmed";

export function createEdgeWatch({ askList, look = lookAtEdgeThread, openCalls = openCdpCalls, nvdaStack = readFrozenStack, askEveryMs = ASK_EVERY_MS, silenceMs = SILENCE_MS }: EdgeWatchDeps): EdgeWatch {
  const stop = new AbortController();
  let fail!: (error: Error) => void;
  const frozen = new Promise<never>((_resolve, reject) => { fail = reject; });
  frozen.catch(() => undefined); // heard by the attempt's race; a verdict after the race has ended has nobody waiting
  let watched: { browser: EdgeBrowser; mark: Mark } | null = null;
  /** The port has answered, in this attempt or when the Edge was prepared: a launch that is slow to open its port is not a freeze. */
  let heardOnce = false;
  let verdictGiven = false;
  /** The question now open, or the last one. */
  let question: Promise<Heard> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function hear(): Promise<Heard> {
    let silence: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    const answer = askList(stop.signal).catch(() => "refused" as const);
    const heard = await Promise.race([
      answer,
      new Promise<"silent">((resolve) => { silence = setTimeout(() => resolve("silent"), silenceMs); }),
      new Promise<"disarmed">((resolve) => stop.signal.addEventListener("abort", () => resolve("disarmed"), { once: true })),
    ]);
    clearTimeout(silence);
    if (heard === "answered") {
      heardOnce = true;
      forgetAbandonedCdpCalls();
    }
    if (heard === "silent") await judge(Date.now() - startedAt);
    return heard;
  }

  async function judge(silentMs: number) {
    const { browser, mark } = watched!;
    if (!heardOnce || verdictGiven || processEnded(browser)) return;
    const calls = openCalls();
    const seen = await look(browser?.pid ?? 0).catch((): ThreadLook => ({ ok: false, ms: 0, reason: "failed" }));
    // A browser that ended during the look was not frozen; disarmed means the attempt is over or this worker is closing it.
    if (processEnded(browser) || stop.signal.aborted) return;
    verdictGiven = true;
    mark("edgeFrozen", { silentMs, look: seen, openCalls: calls, nvda: nvdaStack() });
    fail(captureFault(FAULT.EDGE_FROZEN, `the capture's browser is frozen: its process runs and its DevTools port has not answered for ${silentMs} ms`));
  }

  /** One question at a time. */
  function ask(): Promise<Heard> {
    clearTimeout(timer);
    if (question) return question;
    question = hear().finally(() => {
      question = null;
      if (!stop.signal.aborted && !verdictGiven) timer = setTimeout(() => { void ask(); }, askEveryMs);
    });
    return question;
  }

  return {
    frozen,
    arm(browser, mark, heard = false) {
      if (watched || stop.signal.aborted) return;
      watched = { browser, mark };
      heardOnce = heard;
      void ask();
    },
    async settle() {
      if (watched && heardOnce && !verdictGiven && !stop.signal.aborted) await ask();
      return verdictGiven;
    },
    closing() {
      if (watched) disarm();
    },
    disarm,
  };

  function disarm() {
    clearTimeout(timer);
    stop.abort();
  }
}

/** Ask the DevTools port on this port for its list, with no limit of its own. */
export const askDevToolsList = (port: number) => async (signal: AbortSignal): Promise<ListAnswer> => {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal });
    await response.body?.cancel();
    return "answered";
  } catch {
    return "refused";
  }
};

/** The attempt being run now, so that a path that closes the browser can let its watch speak first. */
let current: EdgeWatch | null = null;

/**
 * One attempt under its watch: the attempt, or `edge-frozen` as soon as the watch says so. The attempt is still running then, so the caller
 * must end its browser and wait for it.
 */
export function watchAttempt<T>(watch: EdgeWatch, attempt: Promise<T>): Promise<T> {
  current = watch;
  void attempt.catch(() => undefined).finally(() => {
    watch.disarm();
    if (current === watch) current = null;
  });
  return Promise.race([attempt, watch.frozen]);
}

/** Watch this browser for the attempt being run. Nothing outside an attempt. */
export function armEdgeWatch(browser: EdgeBrowser, mark: Mark, heard?: boolean) {
  current?.arm(browser, mark, heard);
}

/** Before anything closes Edge: the look happens first. */
export async function settleEdgeWatch(): Promise<boolean> {
  return await current?.settle() ?? false;
}

export function closingWatchedBrowser() {
  current?.closing();
}
