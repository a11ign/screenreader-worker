/**
 * WAITING FOR WHAT A PRESS SAID, in the phrase log (A11-1133, `docs/late-speech-a11-1133.md`). The log, the sleep and the
 * clock are passed in, so the wait is tested without NVDA.
 *
 * The log holds one entry per key with our NVDA, "" until it is answered, and the answer may take that entry's place
 * later. So a wait ends on a new entry, or on an entry since the press gaining words: the length alone would miss it.
 */
import { isUnresolvedDocumentTitle, onlyControlState, pageSpeechAfter } from "./capture-pure.ts";

export const PRESS_WAIT = {
  /**
   * How long to keep waiting for an announcement that has not arrived. Generous on purpose: an empty delta is a result,
   * so this must exceed the slowest honest announcement, or "silent" and "we stopped listening" are one observation.
   * A flat 1.2 s lost 1 in 20 state changes on disclosure-state-silent/good.
   */
  waitMs: 5_000,
  /** Once something has been said, how long to wait for the rest: announcements arrive in parts. */
  quietMs: 600,
  pollMs: 100,
};

export interface PressLog {
  read(): Promise<string[]>;
  sleep(ms: number): Promise<unknown>;
  now?: () => number;
  /** A line for the capture's sweep log. */
  note?: (line: string) => void;
}

/** How far the log had got: its entries, and those since the press that have words. */
interface Progress {
  length: number;
  words: number;
}

const progressOf = (log: readonly string[], since: number): Progress =>
  ({ length: log.length, words: log.slice(since).filter((phrase) => String(phrase).trim()).length });

const past = (now: Progress, then: Progress): boolean => now.length > then.length || now.words > then.words;

/**
 * Poll until the log gets past `from`, then until it goes quiet. A page that announces nothing must still be allowed to,
 * so nothing is given up before `waitMs`. Returns the full log, for the caller to slice from `since`.
 */
export async function waitForAnnouncement({ read, sleep, now = Date.now }: PressLog, since: number,
  from: Progress = { length: since, words: 0 }): Promise<string[]> {
  const deadline = now() + PRESS_WAIT.waitMs;
  let log: string[] = [];
  while (now() < deadline) {
    log = await read();
    if (past(progressOf(log, since), from)) break;
    await sleep(PRESS_WAIT.pollMs);
  }
  if (!past(progressOf(log, since), from)) return log; // genuinely silent: the finding, not a failure
  let heard = progressOf(log, since);
  for (let quiet = now() + PRESS_WAIT.quietMs; now() < quiet && now() < deadline;) {
    await sleep(PRESS_WAIT.pollMs);
    log = await read();
    const reached = progressOf(log, since);
    if (past(reached, heard)) quiet = now() + PRESS_WAIT.quietMs;
    heard = reached;
  }
  return log;
}

/** A second wait for more than `log` holds. */
async function waitAgain(io: PressLog, log: string[], since: number): Promise<{ log: string[]; caught: boolean }> {
  const from = progressOf(log, since);
  const second = await waitForAnnouncement(io, since, from);
  const caught = past(progressOf(second, since), from);
  return { log: caught ? second : log, caught };
}

/**
 * Wait again when everything heard so far is the control's OWN state. A checkbox says "checked" first, which starts the
 * quiet window, and a polite live region waits for the very silence that ends it. Measured, and it is not enough on its
 * own: the region reached the delta 2 times in 6 before and after. It says what it caught.
 */
async function waitPastControlState(io: PressLog, log: string[], since: number, kind: string): Promise<string[]> {
  if (!onlyControlState(log.slice(since))) return log;
  const second = await waitAgain(io, log, since);
  io.note?.(`${kind} SECOND-WAIT-AFTER-OWN-STATE caught=${second.caught}`);
  return second.log;
}

/**
 * Wait again when a submit's delta reads as NVDA's "unknown" placeholder for a document whose title has not resolved yet
 * (#1105): 11 of 32 repeat captures recorded it where a sibling recorded the title.
 */
async function waitPastUnresolvedTitle(io: PressLog, log: string[], since: number, { kind, control }: { kind: string; control: string }): Promise<string[]> {
  if (!isUnresolvedDocumentTitle(pageSpeechAfter(control, log.slice(since)))) return log;
  const second = await waitAgain(io, log, since);
  const resolved = second.caught && !isUnresolvedDocumentTitle(pageSpeechAfter(control, second.log.slice(since)));
  io.note?.(`${kind} SECOND-WAIT-AFTER-UNRESOLVED-TITLE resolved=${resolved}`);
  return resolved ? second.log : log;
}

/** The fixed wait: the first words, then quiet, and a second look for the two answers that are not the page's yet. */
export async function heardByFixedWait(io: PressLog, since: number, press: { kind: string; control: string }): Promise<string[]> {
  let log = await waitForAnnouncement(io, since);
  log = await waitPastControlState(io, log, since, press.kind);
  return waitPastUnresolvedTitle(io, log, since, press);
}

export interface SilenceCheck {
  /** What the wait heard since the press. */
  phrases: string[];
  /** Why the screen reader cannot be taken for silent yet; `null` once it has caught up. Absent for guidepup, which cannot say. */
  unsettled: (() => Promise<string | null>) | undefined;
  /** The log since the press, read again. */
  reread: () => Promise<string[]>;
}

/** Silence is checked before it is recorded: an answer that could not be settled is not measured, never "". */
export async function checkSilence({ phrases, unsettled, reread }: SilenceCheck): Promise<{ phrases: string[]; unmeasured: string | null }> {
  if (!unsettled || phrases.some((phrase) => String(phrase).trim())) return { phrases, unmeasured: null };
  const why = await unsettled();
  // Read again either way: what answered during the check is the answer.
  const now = await reread();
  if (now.some((phrase) => String(phrase).trim())) return { phrases: now, unmeasured: null };
  return { phrases, unmeasured: why === null ? null : `not measured: ${why}` };
}
