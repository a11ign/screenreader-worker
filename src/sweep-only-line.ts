/**
 * A page that is ONE element holds the caret at its top and at its end, so no walk reaches it (A11-1250). When the walk from
 * the top also ran out with nothing, NVDA reads the top line, and a line that names the type is the row, in NVDA's own words.
 * A line that does not changes nothing: the census may count what NVDA does not hold.
 *
 * Pure but for the keys it is handed, so it is tested without NVDA.
 */
import type { LineIo, LineSweep, OnlyLine } from "./sweep-only-line.types.ts";

/** NVDA's own word for each type in a line it reads. A page that is one form field, list or frame is not read this way. */
const LINE_WORDS: Readonly<Record<string, string>> = { heading: "heading", link: "link", graphic: "graphic" };

/**
 * The line of the page `sweep` found nothing on, read through `io`. `null` when the line is not asked for at all.
 */
export async function readOnlyLine(sweep: LineSweep, io: LineIo): Promise<OnlyLine | null> {
  const word = LINE_WORDS[sweep.type];
  if (!word || !isEmptyAfterEveryWalk(sweep)) return null;
  const stop = io.mustStop();
  return stop ? { unread: { stop } } : askForLine(word, io);
}

/**
 * Did the sweep walk from the top (`walked`), run out at every step, the first element's too (`headStop`), and record no
 * `rows`, where the `census` counts the type?
 */
function isEmptyAfterEveryWalk({ walked, headStop = "exhausted", rows, census }: LineSweep): boolean {
  const stops = [walked.prevOutcome?.stop, walked.nextOutcome?.stop, headStop];
  const isEveryWalkExhausted = stops.every((stop) => stop === "exhausted");
  const isCounted = (census ?? 0) > 0;
  return walked.forward === "fromTop" && rows === 0 && isCounted && isEveryWalkExhausted;
}

/** `lineAt` for `word` over `io`, with a key or a log read that threw said as an unread line. */
async function askForLine(word: string, io: LineIo): Promise<OnlyLine> {
  try {
    return await lineAt(word, io);
  } catch (error) {
    return { unread: { stop: "error", error: (error as Error).message } };
  }
}

/** Reads the top line through `io`; it is the row when one of its comma-separated parts is `word`. */
async function lineAt(word: string, io: LineIo): Promise<OnlyLine> {
  await io.anchorTop();
  const spokenBefore = await readLog(io);
  const failures: string[] = [];
  const refused = await io.pressReadLine(failures);
  const [failure] = failures;
  if (failure !== undefined) return { unread: { stop: "error", error: failure } };
  if (refused) return { unread: { stop: "browseModeNotEstablished" } };
  const spoken = await readLog(io);
  return rowOf(word, spoken.slice(spokenBefore.length).join(", ").trim());
}

/** The speech log over `io`. One that could not be read throws: taken as empty, every earlier word would be the line's. */
async function readLog(io: LineIo): Promise<readonly string[]> {
  const log = await io.spoken();
  if (!log) throw new Error("the speech log could not be read");
  return log;
}

/** `line` as the row, when it names `word` as a part of its own. */
const rowOf = (word: string, line: string): OnlyLine => (line.split(",").some((part) => part.trim() === word) ? { row: line } : {});
