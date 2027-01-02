/**
 * A11-1258: which node of NVDA's buffer each of the last lines of a sweep came from, for a capture made with
 * `ownTreeRecording: true`. `node scripts/last-line-nodes.ts <capture.json>`
 *
 * The output holds the page's words (the lines), so it stays on the machine that has the capture.
 */
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

import type { BufferState, Capture, Control, Line, Mark, Node, OwnRecord, Place, Seen, Utterance } from "./last-line-nodes.types.ts";

/** How many lines of each run of one key are traced, from its end. */
const LINES_PER_RUN = 3;

const ENTITIES: Record<string, string> = { "&quot;": '"', "&lt;": "<", "&gt;": ">", "&amp;": "&" };

/** A control's opening tag, any other tag, half of a surrogate pair as NVDA writes it, or text. */
const MARKUP_PARTS = /<control ([^>]*)>|<(\/control|text|\/text)\b[^>]*>|<unich value="\d+" \/>|[^<]+/g;

/** Prints each traced line of the capture file at `path`. */
function printLines(path: string | undefined): void {
  if (!path) throw new Error("usage: node scripts/last-line-nodes.ts <capture.json>");
  const lines = lastLineNodes(JSON.parse(readFileSync(path, "utf8")) as Capture);
  for (const line of lines) console.log(JSON.stringify(line));
}

/** The last `LINES_PER_RUN` lines of each run of the same key in `capture`: one sweep, or one read through. */
export function lastLineNodes(capture: Capture): Line[] {
  const record = ownRecordOf(capture);
  const runs = runOfEachStep(record);
  const byRun = new Map<number | undefined, Line[]>();
  for (const line of allLines(record)) byRun.set(runs[line.step], [...(byRun.get(runs[line.step]) ?? []), line]);
  const last: Line[] = [];
  for (const lines of byRun.values()) last.push(...lines.slice(-LINES_PER_RUN));
  return last;
}

/** The record our NVDA left on `capture`, a fetched capture file or its `capture`. */
function ownRecordOf(capture: Capture): OwnRecord {
  const marks = capture.capture?.diagnostics ?? capture.diagnostics ?? [];
  let record: Mark | undefined;
  for (const mark of marks) if (mark.event === "ownNvdaRecord") record = mark;
  if (!record) throw new Error("the capture has no ownNvdaRecord: it was not read by our NVDA");
  return record as OwnRecord;
}

/** The number of the run each of the record's `steps` is in: a run ends where the key changes. */
function runOfEachStep({ steps }: OwnRecord): number[] {
  let run = 0;
  return steps.map((step, index) => {
    if (index > 0 && step.key !== steps[index - 1]?.key) run += 1;
    return run;
  });
}

/** Every line of the `record`, traced, in the order they were said. */
function allLines(record: OwnRecord): Line[] {
  const seen: Seen = { buffers: new Map(), cut: new Map() };
  const said = [lateAfter(record, -1), ...record.steps.map((step, index) => [...(step.utterances ?? []), ...lateAfter(record, index)])];
  const [beforeAnyStep = []] = said;
  for (const utterance of beforeAnyStep) see(seen, utterance);
  return record.steps.flatMap(({ key }, step) => {
    const byNow = [...(said[step + 1] ?? []), ...(said[step + 2] ?? [])];
    for (const utterance of byNow) see(seen, utterance);
    return linesOfStep(said[step + 1] ?? [], { key, step }, placeAfter(record, step, seen));
  });
}

/** What was said late, among the `late` of the record, after the `step` of that number had closed; -1 is before the first. */
function lateAfter({ late = [] }: OwnRecord, step: number): Utterance[] {
  return late.filter((utterance) => utterance.afterStep === step);
}

/** The lines among the `utterances` of the step `at`, all read from the one `place`. */
function linesOfStep(utterances: Utterance[], at: Pick<Line, "key" | "step">, place: Place): Line[] {
  const untraced: Place = { node: null, why: "no tree was recorded with this line" };
  const spoken = utterances.filter((utterance) => utterance.phrase);
  return spoken.map(({ phrase = "", from }) => ({ ...at, line: phrase, ...(from?.tree ? place : untraced) }));
}

/** Adds to `seen` what came `from` NVDA with an utterance: a buffer is sent once, with the first speech after it was read. */
function see(seen: Seen, { from }: Utterance): void {
  const buffers = from?.tree?.buffers ?? [];
  for (const { number, packed } of buffers) seen.buffers.set(number, packed);
  const cut = Object.entries(from?.tree?.cut ?? {});
  for (const [bound, count] of cut) seen.cut.set(bound, (seen.cut.get(bound) ?? 0) + count);
}

/**
 * Where the key of this `step` of the `record` left the cursor, with what was `seen` up to then. NVDA says a line BEFORE
 * it moves there, so what came with the line says where the cursor stood before it: the next key's script finds it after.
 */
function placeAfter(record: OwnRecord, step: number, seen: Seen): Place {
  const own = record.steps[step + 1]?.utterances ?? [];
  const found = own.map((utterance) => utterance.from?.tree?.before).find(Boolean);
  if (!found) return { node: null, why: "no later key recorded where NVDA went with this line" };
  if (found.error !== undefined) return { node: null, why: `NVDA could not read the buffer: ${found.error}` };
  return placeIn(found, seen);
}

/** The node the buffer state points at, by its `buffer` and `offset`, among the buffers `seen`. */
function placeIn({ buffer, offset = 0 }: BufferState, seen: Seen): Place {
  if (typeof buffer !== "number") return { offset, node: null, why: `a bound left the buffer out: ${JSON.stringify(Object.fromEntries(seen.cut))}` };
  const packed = seen.buffers.get(buffer);
  if (packed === undefined) return { offset, node: null, why: `the record does not hold buffer ${buffer}` };
  const node = nodeAtOffset(inflateSync(Buffer.from(packed, "base64")).toString("utf8"), offset);
  return node ? { offset, node } : { offset, node, why: "the offset is past the buffer's end" };
}

/**
 * The control holding the character at `offset` of the buffer's `markup` (`VBuf_getTextInRange`), `null` past its end.
 * NVDA counts in UTF-16 units, as a string here does.
 */
export function nodeAtOffset(markup: string, offset: number): Node | null {
  const walk = new MarkupWalk();
  for (const match of markup.matchAll(MARKUP_PARTS)) {
    const node = walk.take(match, offset);
    if (node) return node;
  }
  return null;
}

/** Where a walk of the markup stands: the open controls, the UTF-16 units passed, and whether inside a text. */
class MarkupWalk {
  readonly #open: Control[] = [];
  #isInText = false;
  #units = 0;

  /** Takes one `match` of the markup; the node holding `offset`, once the walk has passed it. */
  take(match: RegExpExecArray, offset: number): Node | null {
    const [part, attributes, tag] = match;
    if (attributes !== undefined) this.#open.push(controlOf(attributes));
    else if (tag === "/control") this.#open.pop();
    else if (tag !== undefined) this.#isInText = tag === "text";
    else if (this.#isInText) this.#units += unitsOf(part);
    return this.#holderPast(offset);
  }

  /** Once the walk has passed `offset`: the innermost open control, with those around it. */
  #holderPast(offset: number): Node | null {
    const node = this.#open.at(-1);
    return node && this.#units > offset ? { ...node, ancestors: this.#open.slice(0, -1) } : null;
  }
}

/** NVDA's role and the element's tag, from a control's `attributes`; a landmark or other ARIA role is in `xml-roles`. */
function controlOf(attributes: string): Control {
  const pairs = attributes.matchAll(/([^\s=]+)="([^"]*)"/g);
  const found = new Map(Array.from(pairs, ([, name, value]) => [name, value]));
  const roles = [found.get("IAccessible::role"), found.get("IAccessible2::attribute_xml-roles")];
  return {
    role: roles.filter(Boolean).join(" "),
    tag: found.get("IAccessible2::attribute_tag") ?? "",
    uniqueID: found.get("controlIdentifier_ID") ?? "",
  };
}

/** The UTF-16 units of the buffer that a `part` of a text stands for: a `unich` element is one. */
function unitsOf(part: string): number {
  if (part.startsWith("<unich")) return 1;
  return part.replaceAll(/&(?:quot|lt|gt|amp);/g, (entity) => ENTITIES[entity] ?? entity).length;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  printLines(process.argv[2]);
}
