/**
 * The record's size bound (A11-1138): so many entries and so many bytes, keys, focus, media and listeners first. What a
 * bound left out is counted for each kind.
 */
import type { Dropped, Entry, Kind, Limits } from "./record.ts";

const FIRST = new Set<Kind>(["key", "focus", "media", "listener"]);
/** A `cause` index and its comma, which an entry is measured without. */
const PADDING = 8;

/** The entries within `limits`, still in order of time, each `cause` pointing at a kept entry or `null`. */
export function bounded(entries: readonly Entry[], limits: Limits): { entries: Entry[]; dropped: Pick<Dropped, "entries" | "bytes"> } {
  const dropped: Pick<Dropped, "entries" | "bytes"> = { entries: {}, bytes: {} };
  const kept = new Set<number>();
  let bytes = 0;
  const byPriority = [...entries.keys()].sort((a, b) => Number(!FIRST.has(entries[a]!.kind)) - Number(!FIRST.has(entries[b]!.kind)) || a - b);
  for (const index of byPriority) {
    const entry = entries[index]!;
    const size = Buffer.byteLength(JSON.stringify(entry)) + PADDING;
    const over = kept.size >= limits.entries ? dropped.entries : bytes + size > limits.bytes ? dropped.bytes : null;
    if (over) {
      over[entry.kind] = (over[entry.kind] ?? 0) + 1;
      continue;
    }
    kept.add(index);
    bytes += size;
  }
  const newIndex = new Map([...kept].sort((a, b) => a - b).map((old, index) => [old, index]));
  return {
    entries: [...newIndex.keys()].map((old) => {
      const entry = entries[old]!;
      return { ...entry, cause: entry.cause === null ? null : newIndex.get(entry.cause) ?? null };
    }),
    dropped,
  };
}
