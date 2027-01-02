/**
 * What a capture that asked for the tree record keeps beside the tree (A11-1296): the ORDER things happened in, and
 * whether the record is WHOLE. FOR FINDING CAUSES: nothing here runs unless the request says `ownTreeRecording: true`.
 *
 * The tree itself stays where it was (`utterances[].from.tree` of `ownNvdaRecord`), which is what `box_tree/record.py`
 * reads. Nothing here holds page text: numbers, types, key names and reasons only.
 */
import type { StreamEvent } from "./client.ts";
import type {
  Buffers, EventOrderRecord, Gap, MissingCheckpoint, OrderEntry, OrderPlace, Recorded, RecordedSource, RecordedTree, RecordedUtterance, SentBuffers,
  TreeRecordingField, TreeRecordingMark, TreeRecordingSummary, TreeState,
} from "./tree-recording.types.ts";

export const TREE_RECORDING_MARK = "treeRecording";

/** What the add-on sends that has a place in the order (`docs/protocol.md`, "The order of events"), and what of each is kept. */
const KEPT: Record<string, readonly (keyof StreamEvent)[]> = {
  gesture: [],
  rawKey: ["vkCode", "scanCode", "extended", "injected", "pressed"],
  event: ["name"],
  bufferChange: ["document", "count"],
  read: ["kind", "document", "changes", "start", "end", "ms", "count"],
  speech: [],
};

/** Which key a `rawKey` was says what was typed, and a field may hold a secret: a typed step keeps neither code. */
const NAMES_THE_KEY = new Set<keyof StreamEvent>(["vkCode", "scanCode", "extended"]);

/** The order of one capture's events. */
export class EventOrder {
  private readonly events: OrderEntry[] = [];
  private eventsLost = 0;
  private endMissing = false;

  /** The add-on did not answer at the capture's end, so what it still held is not here. */
  cutShort(): void {
    this.endMissing = true;
  }

  /** The `count` of events a `dropped` event of the add-on's says were lost. */
  lose({ count = 0 }: StreamEvent): void {
    this.eventsLost += count;
  }

  /** Keeps `event` with its `place`, where its type has one in the order. */
  note(event: StreamEvent, place: OrderPlace): void {
    const fields = KEPT[event.type];
    if (!fields) return;
    const kept = place.typed ? fields.filter((field) => !NAMES_THE_KEY.has(field)) : fields;
    this.events.push({
      seq: event.seq, t: event.t, type: event.type, ...(event.mode !== undefined && { mode: event.mode }), step: place.step,
      ...Object.fromEntries(kept.map((field) => [field, event[field]])), ...place.said,
    });
  }

  /** `hello` is the add-on's: whether it sends every key and read, and the pair that joins its clock to the wall clock. */
  record(hello: Record<string, unknown> = {}): EventOrderRecord {
    const { t: addonMs, wallClock, eventOrder } = hello;
    const clock = typeof addonMs === "number" && typeof wallClock === "number" ? { t: addonMs, wallClock } : undefined;
    return { sendsEveryEvent: eventOrder === true, ...(clock && { clock }), eventsLost: this.eventsLost, ...(this.endMissing && { endMissing: true }), events: this.events };
  }
}

const total = (numbers: Iterable<number>) => [...numbers].reduce((sum, number) => sum + number, 0);

/** Whether the `record` is whole, and what is not in it. */
export function treeRecordingSummary(record: Recorded): TreeRecordingSummary {
  const trees = treesOf([...record.steps.flatMap(({ utterances }) => utterances), ...record.late]);
  const sent = new Map(trees.flatMap((tree) => tree.buffers ?? []).map(({ number, bytes }) => [number, bytes]));
  const readsCut = total(trees.map((tree) => tree.readsCut ?? 0));
  const steps = byStep(record);
  const missing = [...openingGaps(record, sent), ...stepGaps(record, steps, sent), ...orderGaps(record.order, readsCut)];
  return wholeOrNot({
    buffers: buffersOf(trees, sent), keysWithNoBuffer: { count: steps.filter((utterances) => !hasBuffer(utterances, sent)).length, of: steps.length },
    readsCut, eventsLost: record.order?.eventsLost ?? 0, missing,
  });
}

/** What the `counts` say of the record: with no buffer at all it is an error, and any loss leaves it incomplete. */
function wholeOrNot(counts: Omit<TreeRecordingSummary, "complete" | "error">): TreeRecordingSummary {
  const { buffers, missing } = counts;
  const isWhole = buffers.sent > 0 && missing.length === 0 && buffers.dropped === 0 && buffers.cut === 0;
  return { complete: isWhole, ...(buffers.sent === 0 && { error: "the capture asked for the tree record and got no buffer" }), ...counts };
}

function treesOf(utterances: readonly RecordedUtterance[]): RecordedTree[] {
  return utterances.map((utterance) => sourceOf(utterance).tree).filter((tree) => tree !== undefined);
}

function sourceOf(utterance: RecordedUtterance): RecordedSource {
  return (utterance.from ?? {}) as RecordedSource;
}

function buffersOf(trees: readonly RecordedTree[], sent: SentBuffers): Buffers {
  const named = trees.flatMap((tree) => [tree.before?.buffer, tree.now?.buffer]).filter((number) => typeof number === "number");
  return {
    sent: sent.size, dropped: new Set(named.filter((number) => !sent.has(number))).size,
    cut: total(trees.flatMap((tree) => Object.values(tree.cut ?? {}))), bytes: total(sent.values()),
  };
}

/** Each step's utterances (`steps`) with the `late` ones said after it, as `box_tree/record.py` `utterances_of` joins them. */
function byStep({ steps, late }: Recorded): RecordedUtterance[][] {
  return steps.map(({ utterances }, step) => [...utterances, ...late.filter(({ afterStep }) => afterStep === step)]);
}

/** The checkpoints missing at each key of `steps`, by what was `said` to it and the buffers `sent`, each named with its step. */
function stepGaps({ steps }: Recorded, said: readonly RecordedUtterance[][], sent: SentBuffers): MissingCheckpoint[] {
  return steps.flatMap(({ key }, step) => {
    const utterances = said[step] ?? [];
    const gaps = [...gapBefore(utterances, sent), ...utterances.flatMap((utterance) => gapsAt(utterance, sent))];
    return gaps.map((gap) => ({ step, key, ...gap }));
  });
}

/** A silent key, one with no `utterances`, brings no state: the add-on sends one with speech only. `sent` holds the buffers received. */
function gapBefore(utterances: readonly RecordedUtterance[], sent: SentBuffers): Gap[] {
  if (utterances.length === 0) return [gapOf("before the key", "a silent key")];
  const trees = treesOf(utterances);
  if (trees.length === 0) return [gapOf("before the key", "a read that failed")];
  const before = trees.find((tree) => tree.before)?.before;
  const reason = !before && trees.some((tree) => tree.now) ? "no state before the key" : whyNot(before, sent);
  return reason ? [gapOf("before the key", reason, before)] : [];
}

/** What is missing of the `late` speech from before the first key, by the buffers `sent`. It is no step's: its step is -1. */
function openingGaps({ late }: Recorded, sent: SentBuffers): MissingCheckpoint[] {
  const opening = late.filter(({ afterStep }) => afterStep < 0);
  return opening.flatMap((utterance) => gapsAt(utterance, sent)).map((gap) => ({ step: -1, ...gap }));
}

/** The checkpoints one `utterance` should bring: the buffer as it was said, among those `sent`, and the focus chain where one is due. */
function gapsAt(utterance: RecordedUtterance, sent: SentBuffers): Gap[] {
  const source = sourceOf(utterance);
  const now = source.tree?.now;
  const atWord = source.tree ? whyNot(now, sent) : "a read that failed";
  const atFocus = focusDue(utterance) ? whyNoFocus(source) : undefined;
  return [
    ...(atWord ? [gapOf("at a word", atWord, now)] : []),
    ...(atFocus ? [gapOf("focus chain", atFocus, now)] : []),
  ];
}

function gapOf(checkpoint: string, reason: string, state?: TreeState): Gap {
  return { ...(state?.document !== undefined && { document: state.document }), checkpoint, reason };
}

/**
 * Why a state's buffer is not among those `sent`, nothing when it is. A `state` that is absent had no buffer to read. One
 * with no number and no `cut` is from an add-on from before A11-1296, which leaves the number out and names no bound.
 */
function whyNot(state: TreeState | undefined, sent: SentBuffers): string | undefined {
  if (!state) return "no ready document";
  if (state.error !== undefined) return "a read that failed";
  if (typeof state.buffer !== "number") return state.cut ?? "a bound";
  return sent.has(state.buffer) ? undefined : "lost events";
}

/** Whether speech of this `cause` comes with the focus chain, as the add-on's `asks_for_focus` decides it. */
function focusDue({ cause }: RecordedUtterance): boolean {
  if (cause?.kind === "event") return cause.name === "gainFocus" || cause.name === "focusEntered";
  const chord = cause?.kind === "key" ? cause.key?.toLowerCase().split("+") : undefined;
  return chord?.length === 2 && chord.includes("nvda") && chord.includes("tab");
}

function whyNoFocus({ focus }: RecordedSource): string | undefined {
  if (!focus?.objects?.length || focus.objects.some(isUnread)) return "a read that failed";
  return focus.omitted ? "a bound" : undefined;
}

/** An `object` of a chain the browser answered nothing of: the add-on sends its `errors` alone. */
function isUnread(object: object): boolean {
  return "errors" in object && Object.keys(object).length === 1;
}

/** What the `order` itself lacks, which belongs to no step; `readsCut` counts the reads the add-on left out of it. */
function orderGaps(order: EventOrderRecord | undefined, readsCut: number): MissingCheckpoint[] {
  const reasons = [
    ...(order?.sendsEveryEvent ? [] : ["an add-on without eventOrder"]),
    ...(order?.eventsLost || order?.endMissing ? ["lost events"] : []),
    ...(readsCut ? ["a bound"] : []),
  ];
  return reasons.map((reason) => gapOf("order of events", reason));
}

function hasBuffer(utterances: readonly RecordedUtterance[], sent: SentBuffers): boolean {
  return treesOf(utterances).some((tree) => [tree.before, tree.now].some((state) => whyNot(state ?? undefined, sent) === undefined));
}

/** The last `treeRecording` mark of `diagnostics`, as the capture's result carries it; nothing for a capture that did not ask. */
export function treeRecordingField(diagnostics: readonly object[] = []): TreeRecordingField {
  let mark: TreeRecordingMark | undefined;
  for (const entry of diagnostics as readonly TreeRecordingMark[]) if (entry.event === TREE_RECORDING_MARK) mark = entry;
  if (!mark) return {};
  const { complete, error, buffers, keysWithNoBuffer, readsCut, eventsLost, missing } = mark;
  return { treeRecording: { complete, ...(error !== undefined && { error }), buffers, keysWithNoBuffer, readsCut, eventsLost, missing } };
}

/** One log line in numbers for a result's `treeRecording`, or nothing for a capture that did not ask. */
export function treeRecordingLogLine({ treeRecording }: TreeRecordingField): string | undefined {
  if (!treeRecording) return undefined;
  const { complete, buffers, keysWithNoBuffer, missing, readsCut, eventsLost } = treeRecording;
  return `treeRecording: ${complete ? "complete" : "INCOMPLETE"}, ${buffers.sent} buffers (${buffers.bytes} bytes), `
    + `${buffers.dropped} dropped, ${buffers.cut} cut, ${keysWithNoBuffer.count} of ${keysWithNoBuffer.of} keys with no buffer, `
    + `${missing.length} checkpoints missing, ${readsCut} reads cut, ${eventsLost} events lost`;
}
