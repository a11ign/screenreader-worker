/**
 * Has a press been fully spoken? (A11-1049, `docs/end-of-speech-a11-1049.md`.) Two signals end the wait, and time is only
 * the guard:
 *
 * 1. THE BROWSER IS DONE: no navigation is under way, the document has finished loading, and the page has not changed
 *    (no DOM mutation, no navigation, no `bufferChange` from our add-on) for `quietMs`.
 * 2. NVDA IS DONE: it answers a marker put at the end of its event queue, and then a second one.
 *
 * Both must still hold after that: speech, a page change or a navigation starts again from 1. The inputs are passed in, so
 * the rule is tested without Windows. It names no page and no phrase.
 */
import type { PressSpeech } from "./screen-reader-session.ts";

/**
 * `quietMs`: Chromium holds accessibility events for up to 350 ms (`GetDeferredEventsDelay`), and a margin.
 * `guardMs`: from `act()`'s return, three times the longest wait there was before.
 */
export const END_OF_SPEECH_BOUNDS = { quietMs: 500, guardMs: 15_000, pollMs: 50 };

export type EndOfSpeechBounds = typeof END_OF_SPEECH_BOUNDS;

/** What the page says of itself. `busy`: a navigation is under way, the document is loading, or it could not be asked. */
export type PageReading = { busy: boolean; revision: string };

export interface PageWatch {
  read(): Promise<PageReading>;
  /** Resolves once the page holds nothing of the watch, so the next press's watch is not the one taken away. */
  close(): Promise<void>;
}

export interface EndOfSpeechIo {
  page(): Promise<PageReading>;
  /** How much speech and how many buffer changes have arrived, ever: only a difference between two readings means anything. */
  heard(): Promise<{ speech: number; bufferChanges: number }>;
  /** Put a marker at the end of NVDA's queue; `false` when NVDA did not answer it in time. */
  marker(): Promise<boolean>;
  now(): number;
  sleep(ms: number): Promise<unknown>;
}

export type Signal = "browser" | "nvda";

export type EndOfSpeech = {
  endedBy: "signals" | "guard";
  /** The signal the guard was reached without. */
  missing?: Signal;
  /** When each signal was last met, on `io.now`'s clock; `null` when it never was. */
  browserAt: number | null;
  nvdaAt: number | null;
};

async function look(io: EndOfSpeechIo) {
  const page = await io.page();
  const { speech, bufferChanges } = await io.heard();
  return { busy: page.busy, page: `${page.revision}|${bufferChanges}`, speech };
}

type Look = Awaited<ReturnType<typeof look>>;

/** Both markers answered, and nothing new while they were. */
async function nvdaIsDone(io: EndOfSpeechIo, before: Look): Promise<boolean> {
  if (!(await io.marker()) || !(await io.marker())) return false;
  const after = await look(io);
  return !after.busy && after.page === before.page && after.speech === before.speech;
}

export async function untilSpeechEnds(io: EndOfSpeechIo, { quietMs, guardMs, pollMs }: EndOfSpeechBounds = END_OF_SPEECH_BOUNDS): Promise<EndOfSpeech> {
  const deadline = io.now() + guardMs;
  let page: string | null = null;
  let stillSince = io.now();
  let browserAt: number | null = null;
  let nvdaAt: number | null = null;
  for (;;) {
    const seen = await look(io);
    if (seen.busy || seen.page !== page) stillSince = io.now();
    page = seen.page;
    const browserDone = !seen.busy && io.now() - stillSince >= quietMs;
    if (browserDone) {
      browserAt = io.now();
      if (await nvdaIsDone(io, seen)) {
        nvdaAt = io.now();
        return { endedBy: "signals", browserAt, nvdaAt };
      }
    }
    if (io.now() >= deadline) return { endedBy: "guard", missing: browserDone ? "nvda" : "browser", browserAt, nvdaAt };
    await io.sleep(pollMs);
  }
}

/** What the request asked of a press, and where its `pressWait` mark goes. */
export type PressWaitRequest = {
  signals: boolean;
  /** For measuring only: go on listening this long after the wait has ended, and count what came. */
  checkMs: number;
  mark: (fields: Record<string, unknown>) => void;
};

export interface PressWaitDeps {
  request: PressWaitRequest;
  /** Absent where the backend cannot say, as guidepup cannot: a request for the signals is refused for it. */
  speech: PressSpeech | undefined;
  watchPage: () => Promise<PageWatch>;
  now?: () => number;
  sleep: (ms: number) => Promise<unknown>;
  bounds?: EndOfSpeechBounds;
}

export type PressHeard = {
  /** Every phrase of the press; in the fixed mode, whatever the fixed wait read. */
  phrases: string[];
  /** Why nothing may be read from this press: the guard was reached. Never set in the fixed mode. */
  unmeasured: string | null;
};

export interface PressWait {
  /** After the key: wait, by the signals or by `fixedWait`, and leave the `pressWait` mark. */
  end(fixedWait: () => Promise<string[]>): Promise<PressHeard>;
  close(): Promise<void>;
}

/** Made BEFORE the key, so the page watch sees what the key does. */
export async function startPressWait({ request, speech, watchPage, now = Date.now, sleep, bounds }: PressWaitDeps): Promise<PressWait> {
  if (request.signals && !speech) throw new Error("pressEnd \"signals\" needs a screen reader that can say what it has queued");
  // Before the watch is opened: nothing that can fail stands between opening it and handing over its `close`.
  const mark = await speech?.mark();
  const watch = request.signals ? await watchPage() : null;
  const startedAt = now();

  const phrasesSinceKey = async () => (speech && mark !== undefined ? await speech.since(mark) : { phrases: [], keySentAtMs: null });

  async function bySignals(page: PageWatch, nvda: PressSpeech): Promise<{ heard: PressHeard; record: Record<string, unknown> }> {
    const end = await untilSpeechEnds({ page: () => page.read(), heard: () => nvda.revision(), marker: () => nvda.marker(), now, sleep }, bounds);
    const { phrases } = await phrasesSinceKey();
    const unmeasured = end.endedBy === "guard" ? `not measured: the guard was reached without the ${end.missing} signal` : null;
    return { heard: { phrases, unmeasured }, record: { endedBy: end.endedBy, ...(end.missing ? { missing: end.missing } : {}), browserAt: end.browserAt, nvdaAt: end.nvdaAt } };
  }

  return {
    close: async () => { await watch?.close(); },
    async end(fixedWait) {
      const { heard, record } = watch && speech
        ? await bySignals(watch, speech)
        : { heard: { phrases: await fixedWait(), unmeasured: null }, record: { endedBy: "fixed" } as Record<string, unknown> };
      const endedAt = now();
      const { phrases: atEnd, keySentAtMs } = await phrasesSinceKey();
      const from = keySentAtMs ?? startedAt;
      let check = {};
      if (request.checkMs > 0 && speech) {
        await speech.listen(request.checkMs);
        check = { checkMs: request.checkMs, heardAfterEnd: (await phrasesSinceKey()).phrases.length - atEnd.length };
      }
      const since = (at: unknown) => (typeof at === "number" ? at - from : null);
      request.mark({
        mode: watch ? "signals" : "fixed", ...record,
        ...(watch ? { browserAt: since(record.browserAt), nvdaAt: since(record.nvdaAt) } : {}),
        ms: endedAt - from, ...check,
      });
      return heard;
    },
  };
}
