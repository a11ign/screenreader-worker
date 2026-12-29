/**
 * BEFORE A KEY: HAS THE PAGE CHANGED NEAR WHAT IT WILL READ, AND HAS NVDA TAKEN THAT CHANGE IN? (A11-1091)
 *
 * A key sent while the page is still changing reads a state no person would hear. Why the two can be out of step, from NVDA
 * 2026.3.2's source (`source/`, `nvdaHelper/`) and Chromium's:
 *  1. NVDA speaks a line first and scrolls to it after (`cursorManager.py` `_caretMovementScriptHelper`, `browseMode.py`
 *     `_set_selection`, which calls `obj.scrollIntoView()`), so what a page starts "when scrolled to" starts just before the next key.
 *  2. The change reaches the buffer late: Chromium holds accessibility events up to 350 ms while loading and 150 ms after
 *     (`GetDeferredEventsDelay`), NVDA's buffer waits 100 ms more (`VBufBackend_t::requestUpdate`, `nvdaHelper/vbufBase/backend.cpp`)
 *     before it renders and queues `_handleUpdate` (`virtualBuffers/__init__.py`), which our add-on sends as `bufferChange`.
 *  3. A browse-mode step ends at `scriptDone`, a median of about 125 ms a line: sooner than 2, so the buffer alone cannot say in
 *     time that a change is coming. THE PAGE IS ASKED TOO.
 *  4. "off screen" is read live from the browser when NVDA is asked (`processAndLabelStates.py`, `OutputReason.QUERY`), so a
 *     page that scrolls after its load says it until it has stopped.
 *
 * THE RULE. The page first, which is one question a key: nothing changed, and the key is pressed (an update of NVDA's buffer
 * alone counts only where an element that may hold what the page cannot see is drawn). Something changed, and NVDA
 * says where the next key reads (`near`); nothing changed there, and the key is pressed. Something did: wait until nothing
 * changed there for `nearQuietMs`, NVDA has answered a marker, and a second `near` says the same place and text.
 * "There" for what the page puts in, and for an image still loading, is READING ORDER: between the current line and the next in
 * the document, wherever it is drawn (`page-changes.ts` has NVDA's lines that give that order). A change to what was already
 * there is near when it touches the two lines' rectangle. Text put in, taken out or changed in length BEFORE the current line
 * counts too, wherever it is drawn: NVDA holds its place as an offset, which such text moves (18180).
 * After a load (a document no key was pressed in) the question is about the whole page: loaded, and no change, scroll or
 * buffer update for `loadQuietMs`, with the focus object standing the same at both ends of it.
 * WHAT THE PAGE CANNOT SEE (a frame, a closed shadow root): where it is near and the buffer changed since the last key, the
 * buffer's own quiet is waited for.
 */
import type { PageAnswer, PageChanges, PageRect } from "./page-changes.ts";

export const CATCH_UP_BOUNDS = {
  /** Over 150 ms (Chromium) + 100 ms (NVDA's timer) + 20 ms (the add-on's coalescing). */
  nearQuietMs: 300,
  /** As `END_OF_SPEECH_BOUNDS.quietMs`: over Chromium's 350 ms while loading. */
  loadQuietMs: 500,
  /** Over a 2.5 s count, and with a Tab's own waits still under the worker's 6 s (`NAV_TIMEOUT_MS`). */
  ceilingMs: 4_000,
  /**
   * Before an Enter or a Space (5 s in all, and the wait comes out of its load's budget) and before typed text (6 s in all,
   * of which the characters take most).
   */
  shortCeilingMs: 1_000,
  /** All the waits near a line in one capture together. Waits after a load do not count towards it. */
  captureCeilingMs: 20_000,
  /** How often a load's quiet, and a line that moved with nothing changing, are asked about. */
  askEveryMs: 50,
  /** For how long a load's wait asks a page that does not answer: a document being replaced cannot. */
  unansweredMs: 1_000,
};

export type CatchUpBounds = typeof CATCH_UP_BOUNDS;

/** What NVDA says of where the next key reads: the add-on's `near`, as much of it as the rule reads. */
export interface NearAnswer {
  rect: PageRect | null;
  text: string | null;
  focus: { states: string[]; rect: PageRect | null } | null;
  /** `rect` is the whole document's: text of these lines stands directly in `<body>`. */
  wholeDocument?: boolean;
}

/**
 * What the questions before one key answered, waited for or not: a key that passed a change can be told from the record.
 * The page's first answer, and NVDA's first `near` with the page's answer about its place. No page text (ADR 0047).
 */
export interface Question {
  /** How long the page's first question took. */
  ms: number;
  /** Absent when the page did not answer, as are the three after it. */
  frameMs?: number;
  changed?: boolean;
  stillForMs?: number;
  sinceChangeMs?: number | null;
  /** NVDA's buffer was updated since the last key. */
  bufferChanged: boolean;
  /** Absent when NVDA was not asked. */
  near?: { answered: boolean; placed?: boolean; wholeDocument?: boolean; nearStillForMs?: number | null; opaque?: boolean };
}

/** Which signal had not come when a bound was reached. */
export type Missing = "page" | "buffer" | "load" | "focus" | "line";

/** What one step that waited records. */
export interface CaughtUp {
  why: "near" | "load";
  endedBy: "quiet" | "ceiling";
  ms: number;
  missing?: Missing;
}

/** What the capture records. No page text (ADR 0047). */
export interface CatchUpRecord {
  /** Keys the page was asked about before, and the time its questions took. */
  asked: number;
  askedMs: number;
  waits: number;
  waitedMs: number;
  /** Waits that ended on a bound, and keys not waited for because the capture's bound was spent. */
  ceilings: number;
  /** Keys for which the page or NVDA left a question unanswered. */
  unanswered: number;
  /** Questions about a place where no element of the lines was found, so height alone judged what came into the page. */
  byHeight: number;
}

export interface CatchUpIo {
  page: Pick<PageChanges, "ask" | "ignore">;
  /** `null` when NVDA did not answer. */
  near(): Promise<NearAnswer | null>;
  /** Answered behind everything already in NVDA's queue. */
  marker(): Promise<void>;
  /** Wait, reading what NVDA sends meanwhile. */
  listen(ms: number): Promise<void>;
  /** When the focused document's buffer was last updated, on `now`'s clock; `null` before any. */
  bufferChangedAt(): number | null;
  changedSinceKey(): boolean;
  /** NVDA says its buffer is loading. */
  bufferLoading(): boolean;
  now(): number;
}

interface Ended {
  endedBy: CaughtUp["endedBy"];
  missing?: Missing;
}

const QUIET: Ended = { endedBy: "quiet" };
const atCeiling = (missing: Missing): Ended => ({ endedBy: "ceiling", missing });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sinceBuffer = (io: CatchUpIo) => io.now() - (io.bufferChangedAt() ?? -Infinity);

const rounded = (ms: number | null) => (ms === null ? null : Math.round(ms));
const firstAnswer = ({ frameMs, changed, stillForMs, sinceChangeMs }: PageAnswer) =>
  ({ frameMs: Math.round(frameMs), changed, stillForMs: Math.round(stillForMs), sinceChangeMs: rounded(sinceChangeMs) });

/** One capture's. */
export class CatchUp {
  private readonly bounds: CatchUpBounds;
  /** The document the last key was pressed in. */
  private origin: number | null = null;
  private nearWaitedMs = 0;
  /** A question before this key went unanswered. */
  private missedOne = false;
  private question: Question | null = null;
  private readonly totals: CatchUpRecord = { asked: 0, askedMs: 0, waits: 0, waitedMs: 0, ceilings: 0, unanswered: 0, byHeight: 0 };

  constructor(bounds: Partial<CatchUpBounds> = {}) {
    this.bounds = { ...CATCH_UP_BOUNDS, ...bounds };
  }

  record(): CatchUpRecord {
    return { ...this.totals };
  }

  /** What was asked before the last key. */
  lastQuestion(): Question | null {
    return this.question;
  }

  /** Before a key: `null` when it was not held, else what the wait was. */
  async beforeKey(io: CatchUpIo, { short = false }: { short?: boolean } = {}): Promise<CaughtUp | null> {
    this.totals.asked += 1;
    this.missedOne = false;
    try {
      return await this.held(io, short ? this.bounds.shortCeilingMs : this.bounds.ceilingMs);
    } finally {
      if (this.missedOne) this.totals.unanswered += 1;
    }
  }

  private async held(io: CatchUpIo, ceilingMs: number): Promise<CaughtUp | null> {
    const startedAt = io.now();
    const bufferChanged = io.changedSinceKey();
    const page = await this.askPage(io, null, bufferChanged);
    this.question = { ms: Math.round(io.now() - startedAt), bufferChanged, ...(page ? firstAnswer(page) : {}) };
    if (!page) return null;
    const loaded = page.origin !== this.origin;
    this.origin = page.origin;
    if (loaded) return this.afterLoad(io, ceilingMs);
    // An update with nothing changed (our own key moving the focus) matters only where something can hide what changed.
    return page.changed || (bufferChanged && page.opaque) ? this.nearTheLine(io, ceilingMs) : null;
  }

  private async askPage(io: CatchUpIo, rect: PageRect | null, anywhere = false): Promise<PageAnswer | null> {
    const startedAt = io.now();
    const answer = await io.page.ask({ rect, recentMs: this.bounds.nearQuietMs, ...(anywhere ? { anywhere } : {}) });
    this.totals.askedMs += io.now() - startedAt;
    if (!answer) this.missedOne = true;
    if (answer?.byHeight) this.totals.byHeight += 1;
    return answer;
  }

  private async askNvda(io: CatchUpIo): Promise<NearAnswer | null> {
    const answer = await io.near();
    if (!answer) this.missedOne = true;
    return answer;
  }

  private waited(io: CatchUpIo, why: CaughtUp["why"], startedAt: number, { endedBy, missing }: Ended): CaughtUp {
    const ms = io.now() - startedAt;
    this.totals.waits += 1;
    this.totals.waitedMs += ms;
    if (why === "near") this.nearWaitedMs += ms;
    if (endedBy === "ceiling") this.totals.ceilings += 1;
    return { why, endedBy, ms, ...(missing ? { missing } : {}) };
  }

  /** Where the next key reads, and what changed there; `null` when either cannot say. */
  private async look(io: CatchUpIo): Promise<{ near: NearAnswer; page: PageAnswer } | null> {
    const near = await this.askNvda(io);
    const place = near?.rect ? await this.askPage(io, near.rect) : null; // no place: a dialog, or no document
    this.noteNear(near, place);
    return near?.rect && place ? { near, page: place } : null;
  }

  /** The first `near` before a key is the one kept. */
  private noteNear(near: NearAnswer | null, page: PageAnswer | null): void {
    if (!this.question || this.question.near) return;
    this.question.near = {
      answered: near !== null,
      ...(near ? { placed: near.rect !== null, ...(near.wholeDocument ? { wholeDocument: true } : {}) } : {}),
      ...(page ? { nearStillForMs: rounded(page.nearStillForMs), opaque: page.opaque } : {}),
    };
  }

  private async nearTheLine(io: CatchUpIo, ceilingMs: number): Promise<CaughtUp | null> {
    const startedAt = io.now();
    let seen = await this.look(io);
    if (!seen || !this.changingNear(io, seen.page)) return null;
    const left = this.bounds.captureCeilingMs - this.nearWaitedMs;
    if (left <= 0) {
      this.totals.ceilings += 1;
      return null;
    }
    const boundMs = Math.min(ceilingMs, left);
    const deadline = startedAt + boundMs; // the first questions are part of the wait
    let missing: Missing = "page";
    while (io.now() < deadline) {
      const stillMs = this.stillNear(io, seen.page);
      if (stillMs < this.bounds.nearQuietMs) {
        missing = (seen.page.nearStillForMs ?? Infinity) < this.bounds.nearQuietMs ? "page" : "buffer";
        await io.listen(Math.min(this.bounds.nearQuietMs - stillMs, deadline - io.now()));
        const page = await this.askPage(io, seen.near.rect);
        if (!page) return this.waited(io, "near", startedAt, atCeiling("page"));
        seen = { near: seen.near, page };
        continue;
      }
      await io.marker();
      const again = await this.look(io);
      if (!again) return this.waited(io, "near", startedAt, atCeiling("line"));
      if (same([again.near.rect, again.near.text], [seen.near.rect, seen.near.text]) && this.stillNear(io, again.page) >= this.bounds.nearQuietMs) {
        return this.waited(io, "near", startedAt, QUIET);
      }
      missing = "line";
      seen = again;
      // A line that moves with nothing changing (an animation) must not be asked about without pause.
      await io.listen(Math.min(this.bounds.askEveryMs, deadline - io.now()));
    }
    await this.rememberNeverStopping(io, boundMs, missing);
    return this.waited(io, "near", startedAt, atCeiling(missing));
  }

  /**
   * What the page still changes after the whole bound is not waited for again. A shorter wait (an activation's, or one the
   * capture's bound cut short) has not shown that a change never stops, and nor has a wait for something else.
   */
  private async rememberNeverStopping(io: CatchUpIo, waitedForMs: number, missing: Missing): Promise<void> {
    if (waitedForMs >= this.bounds.ceilingMs && missing === "page") await io.page.ignore();
  }

  private changingNear(io: CatchUpIo, page: PageAnswer): boolean {
    return page.nearStillForMs !== null || (page.opaque && io.changedSinceKey());
  }

  /** For how long nothing has changed where the next key reads. */
  private stillNear(io: CatchUpIo, page: PageAnswer): number {
    return Math.min(page.nearStillForMs ?? Infinity, page.opaque ? sinceBuffer(io) : Infinity);
  }

  /** Which signal a load not yet quiet is still short of. */
  private holdingTheLoad(io: CatchUpIo, page: PageAnswer): Missing {
    if (!page.ready || io.bufferLoading()) return "load";
    return page.stillForMs < this.bounds.loadQuietMs ? "page" : "buffer";
  }

  private async afterLoad(io: CatchUpIo, ceilingMs: number): Promise<CaughtUp> {
    const startedAt = io.now();
    const deadline = startedAt + ceilingMs;
    const first = await this.askNvda(io);
    this.noteNear(first, null); // a load asks of the focus, and of no place
    let focus = first?.focus ?? null;
    let quietFrom = startedAt;
    let missing: Missing = "load";
    let answeredAt = startedAt;
    while (io.now() < deadline) {
      const page = await this.askPage(io, null);
      if (!page) {
        if (io.now() - answeredAt >= this.bounds.unansweredMs) return this.waited(io, "load", startedAt, atCeiling("load"));
        await io.listen(Math.min(this.bounds.askEveryMs, deadline - io.now()));
        continue;
      }
      answeredAt = io.now();
      if (page.origin !== this.origin) { // replaced during the wait
        this.origin = page.origin;
        quietFrom = io.now();
      }
      const stillMs = Math.min(page.stillForMs, sinceBuffer(io), io.now() - quietFrom);
      if (page.ready && !io.bufferLoading() && stillMs >= this.bounds.loadQuietMs) {
        const focusNow = (await this.askNvda(io))?.focus ?? null;
        if (same(focus, focusNow)) return this.waited(io, "load", startedAt, QUIET);
        focus = focusNow;
        quietFrom = io.now();
        missing = "focus";
        continue;
      }
      missing = this.holdingTheLoad(io, page);
      await io.listen(Math.min(this.bounds.askEveryMs, deadline - io.now()));
    }
    await this.rememberNeverStopping(io, ceilingMs, missing);
    return this.waited(io, "load", startedAt, atCeiling(missing));
  }
}
