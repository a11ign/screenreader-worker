/**
 * CI's proof that the real-Chromium tests ran (A11-925). Each of those files skips itself where no browser can be driven, which is right on a
 * laptop and hid 100 tests in CI. This reads the run's JSON report and fails on any skipped test of a file that drives Chromium.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export type Report = { files: { testPath: string; results: { name: string; status: string }[] }[] };

/** Every browser test file either reads this variable itself or takes the shared harness, which does. */
const DRIVES_CHROMIUM = /A11Y_TEST_CHROMIUM|js-dialog-chromium-harness\.ts/;
/** A test against a public page: it runs only when asked for by `A11Y_LIVE_PAGE`, browser or none. */
const LIVE = "LIVE: ";

export function problems(report: Report, source: (testPath: string) => string): string[] {
  const browser = report.files.filter((file) => DRIVES_CHROMIUM.test(source(file.testPath)));
  if (browser.length === 0) return ["the report holds no test file that drives Chromium"];
  return browser.flatMap((file) => file.results
    .filter((result) => result.status === "skip" && !result.name.startsWith(LIVE))
    .map((result) => `skipped: ${file.testPath} :: ${result.name}`));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const root = resolve(import.meta.dirname, "..");
  const found = problems(JSON.parse(readFileSync(process.argv[2]!, "utf8")) as Report, (path) => readFileSync(join(root, path), "utf8"));
  for (const problem of found) console.error(`::error::${problem}`);
  process.exitCode = found.length === 0 ? 0 : 1;
}
