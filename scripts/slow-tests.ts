/**
 * No test takes over 5 s unless `slow-tests.json` names it with a reason, and that list only shrinks (A11-1086). CI runs this on the run's own
 * JSON report, and compares the list with the one of `HEAD^1`: the base of a pull request's merge commit and of a merge-queue entry.
 * `--partial` is for a run of some files only (A11-978): it judges the entries of the files in the report and leaves the others to the full run,
 * and its tests may take 15 s, since each starts a real browser.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const LIMIT_MS = 5000;
/**
 * The limit of a `--partial` run, which is CI's `browser-tests` job: each of its tests starts a real browser, on a runner it shares. On 2 January 2027
 * three merge-queue entries were thrown out although every test passed, for 5.1, 6.3 and 6.6 s (A11-1292).
 */
export const BROWSER_LIMIT_MS = 15_000;
/** A listed test that is now this quick has no reason to stay listed. Well under the limit, so a slower runner does not move it in and out. */
export const UNNEEDED_MS = 1000;
export const LIST_PATH = "scripts/slow-tests.json";

export type Entry = { file: string; title: string; reason?: string };
type Result = { fullName: string; status: string; duration?: number };
export type Report = { files: { testPath: string; results: Result[] }[] };

/** A test is its file and its full title, so a renamed or moved test is a new one. */
const keyOf = (file: string, title: string) => `${file} :: ${title}`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** Every run of each test by its key, `undefined` where it was skipped. Two tests of one file can share a title, and so a key. */
function durations(report: Report): Map<string, (number | undefined)[]> {
  const took = new Map<string, (number | undefined)[]>();
  for (const file of report.files) {
    for (const result of file.results) {
      const key = keyOf(file.testPath, result.fullName);
      const ran = result.status === "skip" || result.status === "todo" ? undefined : result.duration;
      took.set(key, [...(took.get(key) ?? []), ran]);
    }
  }
  return took;
}

/** 0 for a test that was skipped. */
const longest = (runs: (number | undefined)[]) => Math.max(0, ...runs.map((ms) => ms ?? 0));

function unlisted(took: Map<string, (number | undefined)[]>, listed: Set<string>, limitMs: number): string[] {
  return [...took]
    .filter(([key, runs]) => longest(runs) > limitMs && !listed.has(key))
    .map(([key, runs]) => `over ${seconds(limitMs)} (${seconds(longest(runs))}): ${key}. Make it faster: a test that waits out a bound uses `
      + "src/stand-in-clock.ts, and one with a real browser waits for the browser's event.");
}

function entryProblems(entry: Entry, took: Map<string, (number | undefined)[]>, base: Set<string> | null): string[] {
  const key = keyOf(entry.file, entry.title);
  const found: string[] = [];
  if (!entry.reason?.trim()) found.push(`no reason: ${key}`);
  if (base && !base.has(key)) found.push(`added to the list, which only shrinks: ${key}. A renamed or moved test counts as new, so it must be fast.`);
  const runs = took.get(key);
  if (!runs) return [...found, `listed, but the run holds no such test: ${key}. Remove the entry.`];
  // One entry answers for one test: otherwise a second test of the same title is slow for free.
  if (runs.length > 1) found.push(`listed, but ${runs.length} tests have this title: ${key}. Give each its own.`);
  if (runs.every((ms) => ms !== undefined) && longest(runs) < UNNEEDED_MS) {
    found.push(`listed, but it took under ${seconds(UNNEEDED_MS)}: ${key}. Remove the entry.`);
  }
  return found;
}

/** `baseList` is `null` where the base has no list yet: the commit that adds it has nothing to shrink from. */
export function problems(report: Report, list: Entry[], baseList: Entry[] | null, { partial = false } = {}): string[] {
  const took = durations(report);
  if (took.size === 0) return ["the report holds no test"];
  const listed = new Set(list.map((entry) => keyOf(entry.file, entry.title)));
  const base = baseList && new Set(baseList.map((entry) => keyOf(entry.file, entry.title)));
  const ran = new Set(report.files.map((file) => file.testPath));
  const judged = partial ? list.filter((entry) => ran.has(entry.file)) : list;
  return [...unlisted(took, listed, partial ? BROWSER_LIMIT_MS : LIMIT_MS), ...judged.flatMap((entry) => entryProblems(entry, took, base))];
}

/** The list as `HEAD^1` holds it. A checkout with no `HEAD^1` throws: read as "no list", it would let the list grow. */
export function baseList(root: string): Entry[] | null {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  if (git("ls-tree", "--name-only", "HEAD^1", "--", LIST_PATH).trim() === "") return null;
  return JSON.parse(git("show", `HEAD^1:${LIST_PATH}`)) as Entry[];
}

const readJson = <T>(path: string) => JSON.parse(readFileSync(path, "utf8")) as T;

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values, positionals } = parseArgs({ options: { partial: { type: "boolean" } }, allowPositionals: true });
  const root = resolve(import.meta.dirname, "..");
  const found = problems(readJson<Report>(positionals[0]!), readJson<Entry[]>(resolve(root, LIST_PATH)), baseList(root), values);
  for (const problem of found) console.error(`::error::${problem}`);
  process.exitCode = found.length === 0 ? 0 : 1;
}
