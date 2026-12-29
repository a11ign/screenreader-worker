/**
 * Make the request's `ownPace` (A11-1126) from two kept captures of one page, for a measurement:
 *
 *   node scripts/own-pace.ts <guidepup capture> <our capture> [--until <event>]
 *
 * The moments are guidepup's and the key counts are ours. `--until` ends the pace after a part's last mark, so what follows
 * runs at our own speed. Prints `{ "checkpoints": [...] }`. No page text goes into it.
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { isEntryPoint } from "../src/is-entry-point.ts";
import { LOAD_MARK, type OwnPace, type PaceCheckpoint } from "../src/own-nvda/pace.ts";

interface Mark { event: string; atMs: number; type?: unknown; waitedMs?: number; steps?: { key: string; sentAtEpochMs: number }[] }
export interface KeptCapture { capturedAt: string; diagnostics: Mark[] }

/** A mark with its page's age, under the name the running pace gives it. */
interface Named { name: string; event: string; type?: string; nth: number; atMs: number; ageMs: number }

/** The server writes it on a timer and on its own clock, and never through the capture's `diag`. */
const TIMER_MARK = "rendererMemory";

/** The marks the pace can name: from the first load on, each with the age of the page since the latest one. */
function namedMarks({ diagnostics }: KeptCapture): Named[] {
  const seen = new Map<string, number>();
  let loadedAtMs: number | null = null;
  return diagnostics.flatMap((mark) => {
    if (mark.event === LOAD_MARK) loadedAtMs = mark.atMs - (mark.waitedMs ?? 0);
    const type = typeof mark.type === "string" ? mark.type : undefined;
    const kind = `${mark.event}/${type ?? ""}`;
    const nth = (seen.get(kind) ?? 0) + 1;
    seen.set(kind, nth);
    if (loadedAtMs === null || mark.event === TIMER_MARK) return [];
    return [{ name: `${kind}/${nth}`, event: mark.event, ...(type ? { type } : {}), nth, atMs: mark.atMs,
      ageMs: Math.max(0, Math.round(mark.atMs - loadedAtMs)) }];
  });
}

/** The longest run of names both have in the same order, as pairs. */
function shared(ours: Named[], theirs: Named[]): [Named, Named][] {
  const length = Array.from({ length: ours.length + 1 }, () => new Array<number>(theirs.length + 1).fill(0));
  for (let i = ours.length - 1; i >= 0; i -= 1) {
    for (let j = theirs.length - 1; j >= 0; j -= 1) {
      length[i]![j] = ours[i]!.name === theirs[j]!.name ? length[i + 1]![j + 1]! + 1 : Math.max(length[i + 1]![j]!, length[i]![j + 1]!);
    }
  }
  const pairs: [Named, Named][] = [];
  for (let i = 0, j = 0; i < ours.length && j < theirs.length;) {
    if (ours[i]!.name === theirs[j]!.name) pairs.push([ours[i++]!, theirs[j++]!]);
    else if (length[i + 1]![j]! >= length[i]![j + 1]!) i += 1;
    else j += 1;
  }
  return pairs;
}

/** When each of our key calls was sent, in the marks' milliseconds. A run of typed characters is one call. */
function keyCallTimes({ capturedAt, diagnostics }: KeptCapture): number[] {
  const done = diagnostics.find((mark) => mark.event === "done");
  const record = diagnostics.find((mark) => mark.event === "ownNvdaRecord");
  if (!done || !record?.steps) throw new Error("our capture has no `done` mark or no `ownNvdaRecord`: it is not a whole capture of our NVDA");
  const zeroEpochMs = Date.parse(capturedAt) - done.atMs;
  return record.steps.filter((step, at, steps) => step.key !== "typed" || steps[at - 1]?.key !== "typed")
    .map((step) => step.sentAtEpochMs - zeroEpochMs);
}

const loads = ({ diagnostics }: KeptCapture) => diagnostics.filter((mark) => mark.event === LOAD_MARK).length;

/** The shared marks up to the last `until` one; all of them without `until`. */
function upTo(pairs: [Named, Named][], until: string | undefined, captures: KeptCapture[]): [Named, Named][] {
  if (until === undefined) return pairs;
  const end = pairs.map(([ours]) => ours.event).lastIndexOf(until);
  if (end < 0 || !captures.every((capture) => capture.diagnostics.some((mark) => mark.event === until))) {
    throw new Error(`--until ${until}: both captures must have that part`);
  }
  return pairs.slice(0, end + 1);
}

export function makePace(guidepup: KeptCapture, ours: KeptCapture, until?: string): OwnPace {
  const [theirLoads, ourLoads] = [loads(guidepup), loads(ours)];
  if (theirLoads !== ourLoads) {
    throw new Error(`guidepup's capture has ${theirLoads} load(s) and ours ${ourLoads}: the one with fewer broke off, or read something else`);
  }
  const pairs = upTo(shared(namedMarks(ours), namedMarks(guidepup)), until, [guidepup, ours]);
  if (pairs.length === 0) throw new Error("the two captures share no mark after a load");
  const sent = keyCallTimes(ours);
  return {
    checkpoints: pairs.map(([our, their], at): PaceCheckpoint => {
      const next = pairs[at + 1];
      return {
        event: our.event, ...(our.type ? { type: our.type } : {}), nth: our.nth, ageMs: their.ageMs,
        spanMs: next ? Math.max(0, Math.round(next[1].atMs - their.atMs)) : 0,
        keys: next ? sent.filter((ms) => ms >= our.atMs && ms < next[0].atMs).length : 0,
      };
    }),
  };
}

/** A fleet job's record (`{ capture }`) or a capture itself. */
const read = (path: string): KeptCapture => {
  const json = JSON.parse(readFileSync(path, "utf8")) as KeptCapture & { capture?: KeptCapture };
  return json.capture ?? json;
};

if (isEntryPoint(import.meta.url, process.argv[1])) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { until: { type: "string" } } });
  if (positionals.length !== 2) throw new Error("usage: node scripts/own-pace.ts <guidepup capture> <our capture> [--until <event>]");
  console.log(JSON.stringify(makePace(read(positionals[0]!), read(positionals[1]!), values.until)));
}
