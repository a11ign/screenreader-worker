/**
 * Our NVDA's capture at a given pace (A11-1126), FOR MEASURING ONLY: it holds each key call until the page is as old as it was in
 * another reader's capture of the same page, to tell the page's time from the reader's fault. Production never waits this way.
 *
 * A pace is a list of checkpoints, each a diagnostics mark both captures write. After one, key call k (from 0) is not made before
 * the page's age is `ageMs + min(k / keys, 1) * spanMs`, the age counted from the page's LATEST load (`pageSettled`).
 */
import type { CaptureDiagnostics } from "../capture-pure.ts";
import type { ScreenReaderBackend } from "../screen-reader-backend.ts";

export interface PaceCheckpoint {
  /** Which mark: its name, a sweep's type, and the how-manieth (from 1) of that name and type in the capture. */
  event: string;
  type?: string;
  nth: number;
  /** The page's age at the mark in the paced-after capture. */
  ageMs: number;
  /** That capture's time from this mark to the next checkpoint. */
  spanMs: number;
  /** The key calls OUR capture makes from this checkpoint to the next. */
  keys: number;
}
export interface OwnPace { checkpoints: PaceCheckpoint[] }

export interface PaceClock {
  now: () => number;
  sleep: (ms: number) => Promise<unknown>;
}
const CLOCK: PaceClock = { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

/** The mark that says a load has settled, `waitedMs` after it: the page's age counts from the latest one. */
export const LOAD_MARK = "pageSettled";

const MAX_CHECKPOINTS = 500;
const MAX_MS = 720_000;
const MAX_KEYS = 5_000;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const wholeUpTo = (value: unknown, most: number) => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= most;
const isName = (value: unknown) => typeof value === "string" && value !== "";

const CHECKPOINT_FIELDS: Record<keyof PaceCheckpoint, (value: unknown) => boolean> = {
  event: isName,
  type: (value) => value === undefined || isName(value),
  nth: (value) => Number.isInteger(value) && (value as number) >= 1,
  ageMs: (value) => wholeUpTo(value, MAX_MS),
  spanMs: (value) => wholeUpTo(value, MAX_MS),
  keys: (value) => wholeUpTo(value, MAX_KEYS),
};

function checkpointOf(raw: unknown, index: number): PaceCheckpoint {
  const refused = (what: string) => new Error(`ownPace.checkpoints[${index}]${what}`);
  if (!isRecord(raw)) throw refused(" is not an object");
  const unknown = Object.keys(raw).find((key) => !Object.hasOwn(CHECKPOINT_FIELDS, key));
  if (unknown) throw refused(` has an unknown field ${JSON.stringify(unknown)}`);
  for (const [field, holds] of Object.entries(CHECKPOINT_FIELDS)) {
    if (!holds(raw[field])) throw refused(`.${field} is not allowed: ${JSON.stringify(raw[field])}`);
  }
  return raw as unknown as PaceCheckpoint;
}

/**
 * The request's `ownPace`. Refused without our NVDA, and beside `frozenPage.holdTimers`, which would be a second clock for
 * one page.
 */
export function requestedOwnPace(value: unknown, backend: ScreenReaderBackend, frozenPage?: unknown): OwnPace | undefined {
  if (value === undefined || value === null) return undefined;
  if (backend !== "own") throw new Error('ownPace needs screenReaderBackend "own"');
  if (isRecord(frozenPage) && frozenPage.holdTimers) throw new Error("ownPace cannot be combined with frozenPage.holdTimers");
  const checkpoints = isRecord(value) && Object.keys(value).length === 1 ? value.checkpoints : undefined;
  if (!Array.isArray(checkpoints) || checkpoints.length === 0 || checkpoints.length > MAX_CHECKPOINTS) {
    throw new Error(`ownPace is { "checkpoints": [...] } with 1 to ${MAX_CHECKPOINTS} of them`);
  }
  return { checkpoints: checkpoints.map(checkpointOf) };
}

type MarkId = Pick<PaceCheckpoint, "event" | "type" | "nth">;
const named = ({ event, type, nth }: MarkId) => `${event}/${type ?? ""}/${nth}`;
const idOf = ({ event, type, nth }: MarkId): MarkId => ({ event, ...(type ? { type } : {}), nth });

/** One capture's pace: told of each mark, asked before each key call. */
export function createPace({ checkpoints }: OwnPace, clock: PaceClock = CLOCK) {
  const index = new Map(checkpoints.map((checkpoint, at) => [named(checkpoint), at]));
  const seen = new Map<string, number>();
  const reached = new Map<number, number | null>();
  let cursor = 0;
  /** The checkpoint being paced from, or `null` where nothing is held. */
  let from: number | null = null;
  let keys = 0;
  let loadedAt: number | null = null;
  let holds = 0;
  let heldMs = 0;
  let longestHoldMs = 0;

  const age = () => (loadedAt === null ? null : clock.now() - loadedAt);

  function mark(event: string, info: Record<string, unknown> = {}): void {
    if (event === LOAD_MARK) {
      loadedAt = clock.now() - (Number(info.waitedMs) || 0);
      from = null; // the checkpoint's ages were of the load before this one
    }
    const type = typeof info.type === "string" ? info.type : undefined;
    const name = `${event}/${type ?? ""}`;
    const nth = (seen.get(name) ?? 0) + 1;
    seen.set(name, nth);
    const at = index.get(named({ event, type, nth }));
    if (at === undefined || at < cursor) return;
    reached.set(at, age());
    cursor = at + 1;
    keys = 0;
    from = at < checkpoints.length - 1 ? at : null;
  }

  /** How long until the next key call is due. */
  function dueInMs(): number {
    const now = age();
    if (from === null || now === null) return 0;
    const { ageMs, spanMs, keys: expected } = checkpoints[from]!;
    const share = keys === 0 ? 0 : Math.min(keys / expected, 1);
    return Math.max(0, Math.round(ageMs + share * spanMs - now));
  }

  function noted(holdMs: number): number {
    if (holdMs > 0) {
      holds += 1;
      heldMs += holdMs;
      longestHoldMs = Math.max(longestHoldMs, holdMs);
    }
    return holdMs;
  }

  /** How long the next key call is held, which counts it. */
  function nextKeyHoldMs(): number {
    const holdMs = noted(dueInMs());
    if (from !== null && loadedAt !== null) keys += 1;
    return holdMs;
  }

  /** The hold of the next key call, taken ahead of it and without counting it; `null` when it is due now. */
  function waitForNextKey(): Promise<unknown> | null {
    const holdMs = noted(dueInMs());
    return holdMs > 0 ? clock.sleep(holdMs) : null;
  }

  /** The capture's `ownPace` mark. No page text. */
  const record = () => ({
    checkpoints: checkpoints.flatMap((checkpoint, at) =>
      reached.has(at) ? [{ ...idOf(checkpoint), askedAgeMs: checkpoint.ageMs, ageMs: reached.get(at) }] : []),
    missing: checkpoints.flatMap((checkpoint, at) => (reached.has(at) ? [] : [idOf(checkpoint)])),
    holds, heldMs, longestHoldMs,
  });

  return { mark, nextKeyHoldMs, waitForNextKey, record, sleep: clock.sleep, heldMs: () => heldMs };
}

export type Pace = ReturnType<typeof createPace>;

/** The pace of the capture running now; the worker runs one at a time. */
let running: Pace | null = null;
export const runningPace = (): Pace | null => running;

/**
 * For a probe that checks the page and then presses at once: called BEFORE the check, so the pace's hold does not fall
 * between the two. `null` with no pace, or when the key is due now, so nothing need be awaited.
 */
export const pacedWait = (): Promise<unknown> | null => running?.waitForNextKey() ?? null;

/** All the holds of the running capture so far, for a limit that must not count them (the Tab walk's). */
export const pacedHeldMs = (): number => running?.heldMs() ?? 0;

/**
 * Run one capture at `pace`. Every mark of `diag` also tells the pace; it ends with the capture, also one that failed, and
 * leaves its record. With no pace, `run` gets `diag` itself.
 */
export async function atOwnPace<T>(pace: OwnPace | undefined, diag: CaptureDiagnostics,
  run: (diag: CaptureDiagnostics) => Promise<T>, clock?: PaceClock): Promise<T> {
  if (!pace) return run(diag);
  const own = createPace(pace, clock);
  running = own;
  try {
    return await run({ ...diag, mark: (event, info) => { own.mark(event, info); diag.mark(event, info); } });
  } finally {
    if (running === own) running = null;
    diag.mark("ownPace", own.record());
  }
}
