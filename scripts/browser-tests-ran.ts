/**
 * CI's proof that the real-Chromium tests ran (A11-925). Each of those files skips itself where no browser can be driven, which is right on a
 * laptop and hid 100 tests in CI. This reads the run's JSON report and fails on any skipped test of a file that drives Chromium, and on any
 * such file the report does not hold. `--list` prints those files, and the `browser-tests` job runs what it prints (A11-978).
 */
import { globSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export type Report = { files: { testPath: string; results: { name: string; status: string }[] }[] };

/** A browser test file reads this variable itself, takes a harness that does, or imports `playwright`. */
const DRIVES_CHROMIUM = /A11Y_TEST_CHROMIUM|(js-dialog-chromium|held-timers)-harness\.ts|(from |import\()["']playwright["']/;
/** This script's own test holds those words as made-up data: counted, it alone would keep "no browser test" from ever being said. */
const OWN_TEST = "scripts/browser-tests-ran.test.ts";
/** Where test files are: `include` of `rstest.config.ts`, which the test of this script holds it to. */
export const TEST_FILES = ["src/**/*.test.ts", "scripts/*.test.ts"];
/** A test against a public page: it runs only when asked for by `A11Y_LIVE_PAGE`, browser or none. */
const LIVE = "LIVE: ";

export function browserTests(paths: string[], source: (testPath: string) => string): string[] {
  return paths.filter((path) => path !== OWN_TEST && DRIVES_CHROMIUM.test(source(path))).sort();
}

/** `listed` is every browser test file of the tree: a run that left one out would otherwise read green. */
export function problems(report: Report, source: (testPath: string) => string, listed: string[]): string[] {
  const reported = report.files.map((file) => file.testPath);
  const browser = browserTests(reported, source);
  if (browser.length === 0) return ["the report holds no test file that drives Chromium"];
  const skipped = report.files
    .filter((file) => browser.includes(file.testPath))
    .flatMap((file) => file.results
      .filter((result) => result.status === "skip" && !result.name.startsWith(LIVE))
      .map((result) => `skipped: ${file.testPath} :: ${result.name}`));
  return [...listed.filter((path) => !reported.includes(path)).map((path) => `not in the report: ${path}`), ...skipped];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values, positionals } = parseArgs({ options: { list: { type: "boolean" } }, allowPositionals: true });
  const root = resolve(import.meta.dirname, "..");
  const source = (path: string) => readFileSync(join(root, path), "utf8");
  const listed = browserTests(globSync(TEST_FILES, { cwd: root }), source);
  if (values.list) {
    // An empty list would make the job's `pnpm test $files` run the whole suite.
    if (listed.length === 0) throw new Error("no test file drives Chromium");
    console.log(listed.join("\n"));
  } else {
    const found = problems(JSON.parse(readFileSync(positionals[0]!, "utf8")) as Report, source, listed);
    for (const problem of found) console.error(`::error::${problem}`);
    process.exitCode = found.length === 0 ? 0 : 1;
  }
}
