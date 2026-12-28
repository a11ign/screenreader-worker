/**
 * The proof that a page reads the same after another page as alone, from fetched fleet jobs (A11-1046, step 4).
 *
 *   node scripts/clean-start-table.ts <fetched job dir>...
 *
 * An "alone" job holds one page. An "after" job holds the page that used to change it, then that page. Both ran with
 * `--each-box` and one pass, so a box gives one pair; a job with a second reading of a page on a box is refused. For each release, backend and page, the script counts the pairs whose transcript,
 * structure lists and `focusOrder` are the same. It prints counts and the names of the lists that differ, never a page's
 * words (ADR 0047).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

type Capture = { transcript?: unknown, structure?: Record<string, unknown>, interaction?: { focusOrder?: unknown } };
export type Entry = { page: string, box: string, status: string, startedAt: string | null, lists: Record<string, unknown> | null };
export type Job = { id: string, release: string, backend: string, pages: string[], entries: Entry[] };
export type Row = { release: string, backend: string, page: string, same: number, pairs: number, notCompared: string[], differs: string[] };

type Manifest = { job: string, pages: string[], trial?: { version: string } | null, body: { screenReaderBackend?: string },
  captures: { page: string, box: string, status: string, startedAt: string | null, file?: string | null }[] };

/** The lists the proof compares. */
export function scoredLists(capture: Capture): Record<string, unknown> {
  const structure = Object.entries(capture.structure ?? {}).map(([name, list]) => [`structure.${name}`, list]);
  return { transcript: capture.transcript, ...Object.fromEntries(structure), focusOrder: capture.interaction?.focusOrder };
}

export function loadJob(dir: string): Job {
  const read = (file: string) => JSON.parse(readFileSync(join(dir, file), "utf8"));
  const manifest = read("manifest.json") as Manifest;
  const entries = manifest.captures.map((c) => ({
    page: c.page, box: c.box, status: c.status, startedAt: c.startedAt,
    lists: c.status === "done" && c.file ? scoredLists((read(c.file) as { capture: Capture }).capture) : null,
  }));
  return { id: manifest.job, release: manifest.trial?.version ?? "manifest", backend: manifest.body.screenReaderBackend ?? "guidepup",
    pages: manifest.pages, entries };
}

function refuseSecondReadings({ id, entries }: Job): void {
  const seen = new Set<string>();
  for (const { box, page } of entries) {
    const key = `${box} ${page}`;
    if (seen.has(key)) throw new Error(`two readings of ${page} on ${box} in ${id}: only one would be counted`);
    seen.add(key);
  }
}

/** One box's reading of the page in an "after" job, or why it cannot stand for one: the other page has to have come first. */
function afterReading(job: Job, box: string): Entry | string {
  const [first, page] = job.pages;
  const of = (url: string) => job.entries.find((e) => e.box === box && e.page === url);
  const before = of(first), reading = of(page);
  if (!reading?.lists) return "no reading after";
  if (before?.status !== "done" || !before.startedAt || !reading.startedAt || before.startedAt >= reading.startedAt) return "the other page did not come first";
  return reading;
}

function compare(alone: Job, after: Job): Row {
  const [page] = alone.pages;
  const row: Row = { release: alone.release, backend: alone.backend, page, same: 0, pairs: 0, notCompared: [], differs: [] };
  const differs = new Set<string>();
  for (const box of new Set([...alone.entries, ...after.entries].map((e) => e.box))) {
    const first = alone.entries.find((e) => e.box === box), second = afterReading(after, box);
    if (!first?.lists) { row.notCompared.push(`${box}: no reading alone`); continue; }
    if (typeof second === "string") { row.notCompared.push(`${box}: ${second}`); continue; }
    const a = first.lists, b = second.lists!;
    const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((name) => !isDeepStrictEqual(a[name], b[name]));
    row.pairs += 1;
    if (names.length === 0) row.same += 1;
    names.forEach((name) => differs.add(name));
  }
  row.differs = [...differs].sort();
  return row;
}

/** One row for each release, backend and page that has both its jobs. A job with no partner, or two of a kind, is refused. */
export function rowsOf(jobs: Job[]): Row[] {
  const groups = new Map<string, { alone?: Job, after?: Job }>();
  for (const job of jobs) {
    refuseSecondReadings(job);
    const kind = job.pages.length === 1 ? "alone" : "after";
    const key = `${job.release} ${job.backend} ${job.pages.at(-1)}`;
    const group = groups.get(key) ?? {};
    if (group[kind]) throw new Error(`two "${kind}" jobs for ${key}: ${group[kind].id} and ${job.id}`);
    groups.set(key, { ...group, [kind]: job });
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([key, { alone, after }]) => {
    if (!alone || !after) throw new Error(`no "${alone ? "after" : "alone"}" job for ${key}`);
    return compare(alone, after);
  });
}

export function table(rows: Row[]): string[] {
  const lines = rows.map((r) => `| ${r.release} | ${r.backend} | ${new URL(r.page).port} | ${r.same} of ${r.pairs} | ${r.differs.join(", ") || "none"} | ${r.notCompared.join("; ") || "none"} |`);
  return ["| Release | Backend | Page | Pairs the same | Lists that differ | Pairs not compared |", "|---|---|---|---|---|---|", ...lines];
}

if (process.argv[1]?.endsWith("clean-start-table.ts")) {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) { console.error("usage: clean-start-table.ts <job dir>..."); process.exit(2); }
  console.log(table(rowsOf(dirs.map(loadJob))).join("\n"));
}
