/**
 * What held a box's memory over a run of captures, from fetched fleet jobs' records (A11-1095).
 *
 *   node scripts/box-memory-report.ts <fetched job dir>...
 *
 * Per box, over all the jobs given, its captures in the order they started: the free memory at the start of each
 * (the `boxMemory` mark), each program's size after 1, 20 and 60 captures and its growth a capture, the lowest
 * free memory inside each capture with the program largest then, and whether free memory after the 60th is within
 * 10% of after the 5th. "After the Nth" is the start of capture N+1. A program's size is read from the first
 * `rendererMemory` mark of a capture, which names the largest programs, and Edge, NVDA and node while they run: `-`
 * is one it did not name, not zero, and a growth says from how many captures it was fitted.
 * Working sets count shared pages twice, so what is in no program (drivers, the system) is approximate. Reads only
 * `manifest.json` and the record files, and asks no box. A capture that has not ended has no record and is left out;
 * the record of one that has must be readable, or the report fails and names it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Program = { name: string, mb: number };
type Mark = { event?: string, freeMb?: number, programs?: Program[], tracked?: Program[], programsMb?: number };
type Tick = { freeMb: number, programs: Program[], programsMb: number };
/** `answered` is false when the record holds no marks at all, so nothing is known about that capture. */
export type BoxCapture = {
  box: string, startedAt: string, answered: boolean, followsAnswer: boolean, startFreeMb: number | null, ticks: Tick[],
};
type Entry = { box?: string, startedAt?: string | null, file?: string, status?: string };
type StoredRecord = { capture?: { diagnostics?: Mark[], earlierAttempts?: { diagnostics?: Mark[] }[] } };

/** The captures "after" which the programs are shown, and the two the verdict compares. */
const SHOWN_AFTER = [1, 20, 60];
const BASE_AFTER = 5, END_AFTER = 60, WITHIN = 0.1;
/** The job's statuses of a capture with no record yet, or none ever. Any other has one, so it must be read. */
const NO_RECORD = ["pending", "dispatched", "skipped"];

function recordMarks(path: string): Mark[] {
  let capture: StoredRecord["capture"];
  try { capture = (JSON.parse(readFileSync(path, "utf8")) as StoredRecord | null)?.capture; }
  catch (cause) { throw new Error(`unreadable record ${path}: ${(cause as Error).message}`, { cause }); }
  if (typeof capture !== "object" || capture === null) throw new Error(`unreadable record ${path}: it holds no capture`);
  // A retried attempt's marks leave `diagnostics`; its ticks are still this capture's, and came before the retry's.
  return [...(capture.earlierAttempts ?? []), capture].flatMap((c) => c?.diagnostics ?? []);
}

/** The largest programs, then any tracked one that was not among them. */
function namedPrograms({ programs = [], tracked = [] }: Mark): Program[] {
  return [...programs, ...tracked.filter((t) => !programs.some((p) => p.name === t.name))];
}

function boxCapture(box: string, startedAt: string, marks: Mark[]): BoxCapture {
  const ticks = marks.flatMap((m) => m.event === "rendererMemory" && typeof m.freeMb === "number"
    ? [{ freeMb: m.freeMb, programs: namedPrograms(m), programsMb: m.programsMb ?? 0 }] : []);
  return { box, startedAt, answered: marks.length > 0, followsAnswer: marks.some((m) => m.event === "sinceLastAnswer"),
    startFreeMb: marks.find((m) => m.event === "boxMemory")?.freeMb ?? null, ticks };
}

/** Every capture of a job that was sent to a box and has ended. */
export function loadJob(dir: string): BoxCapture[] {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { captures?: Entry[] };
  return (manifest.captures ?? []).flatMap(({ box, startedAt, file, status }) =>
    box && startedAt && file && !NO_RECORD.includes(status ?? "")
      ? [boxCapture(box, startedAt, recordMarks(join(dir, file)))] : []);
}

/** MB a capture, by least squares over `[capture number, MB]`; null with fewer than two captures to compare. */
export function slope(points: [number, number][]): number | null {
  const n = points.length;
  if (n < 2) return null;
  const meanX = points.reduce((t, [x]) => t + x, 0) / n, meanY = points.reduce((t, [, y]) => t + y, 0) / n;
  const spread = points.reduce((t, [x]) => t + (x - meanX) ** 2, 0);
  return points.reduce((t, [x, y]) => t + (x - meanX) * (y - meanY), 0) / spread;
}

const shown = (mb: number | null | undefined) => (mb === null || mb === undefined ? "-" : String(mb));
const perCapture = (mb: number | null) => (mb === null ? "-" : `${mb >= 0 ? "+" : ""}${mb.toFixed(1)} MB a capture`);

const programMb = (tick: Tick | undefined, name: string) => tick?.programs.find((p) => p.name === name)?.mb ?? null;

/** `[capture number, MB]` at the first sample of each capture that has the figure. */
function points(captures: BoxCapture[], read: (tick: Tick) => number | null): [number, number][] {
  return captures.flatMap((c, i): [number, number][] => {
    const mb = c.ticks[0] ? read(c.ticks[0]) : null;
    return mb === null ? [] : [[i + 1, mb]];
  });
}

function programLines(captures: BoxCapture[]): string[] {
  const names = [...new Set(captures.flatMap((c) => c.ticks[0]?.programs.map((p) => p.name) ?? []))];
  const at = (name: string) => SHOWN_AFTER.map((n) => `after ${n}: ${shown(programMb(captures[n]?.ticks[0], name))}`).join(", ");
  const grown = (name: string) => {
    const seen = points(captures, (t) => programMb(t, name));
    return `${perCapture(slope(seen))} (named in ${seen.length} of ${captures.length})`;
  };
  return [
    "  programs (MB) at the first sample after 1, 20 and 60 captures, and growth:",
    ...names.map((name) => `    ${name}: ${at(name)}; ${grown(name)}`),
    // What one gains that neither free memory nor any program accounts for is what the others lose.
    `    in no program (approximate): ${perCapture(negated(slope(points(captures, (t) => t.freeMb + t.programsMb))))}`,
  ];
}

const negated = (mb: number | null) => (mb === null ? null : 0 - mb);

function lowestLine(capture: BoxCapture, i: number): string {
  const [lowest] = [...capture.ticks].sort((a, b) => a.freeMb - b.freeMb);
  if (!lowest) return `    ${i + 1}: -`;
  const [largest] = lowest.programs;
  return `    ${i + 1}: ${lowest.freeMb}${largest ? ` (largest ${largest.name} ${largest.mb} MB)` : ""}`;
}

/** The first capture, after the first of all, that the worker had answered nothing before: it had restarted. */
function restartedAt(captures: BoxCapture[]): number | null {
  const i = captures.findIndex((c, index) => index > 0 && c.answered && !c.followsAnswer);
  return i < 0 ? null : i + 1;
}

export function verdict(captures: BoxCapture[]): string {
  // A restart after the last capture the verdict reads changes nothing it says.
  const restarted = restartedAt(captures.slice(0, END_AFTER + 1));
  if (restarted !== null) return `the run does not count: the worker restarted before capture ${restarted}`;
  const base = captures[BASE_AFTER]?.startFreeMb, end = captures[END_AFTER]?.startFreeMb;
  if (base === null || base === undefined || end === null || end === undefined) {
    return `not known: it needs the free memory at the start of captures ${BASE_AFTER + 1} and ${END_AFTER + 1}`;
  }
  const change = (end - base) / base;
  return `free after the ${END_AFTER}th is ${end} MB against ${base} MB after the ${BASE_AFTER}th, `
    + `${change >= 0 ? "+" : ""}${(change * 100).toFixed(1)}%: ${Math.abs(change) <= WITHIN ? "within" : "NOT within"} 10%`;
}

function boxReport(box: string, captures: BoxCapture[]): string[] {
  const unanswered = captures.flatMap((c, i) => (c.answered ? [] : [i + 1]));
  return [
    `${box}: ${captures.length} captures`,
    ...(unanswered.length ? [`  no marks in capture(s) ${unanswered.join(", ")}`] : []),
    `  free MB at the start of each capture: ${captures.map((c, i) => `${i + 1}: ${shown(c.startFreeMb)}`).join(", ")}`,
    ...programLines(captures),
    "  lowest free MB inside each capture:",
    ...captures.map(lowestLine),
    `  ${verdict(captures)}`,
  ];
}

export function report(captures: BoxCapture[]): string[] {
  const boxes = [...new Set(captures.map((c) => c.box))].sort();
  return boxes.flatMap((box) =>
    boxReport(box, captures.filter((c) => c.box === box).sort((a, b) => a.startedAt.localeCompare(b.startedAt))));
}

if (process.argv[1]?.endsWith("box-memory-report.ts")) {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) { console.error("usage: box-memory-report.ts <fetched job dir>..."); process.exit(2); }
  const captures = dirs.flatMap(loadJob);
  if (captures.length === 0) { console.error("no capture in these jobs was sent to a box"); process.exit(1); }
  console.log(report(captures).join("\n"));
}
