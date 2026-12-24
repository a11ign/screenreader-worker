// no-token: none -- reads this repository's committed ci.yml and judges made-up run reports.
/** A11-925: CI installs Chromium, and a real-browser test that skips there fails the job. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { problems, type Report } from "./browser-tests-ran.ts";

type Step = { if?: string; run?: string; env?: Record<string, string> };

const CI = parseYaml(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8")) as { jobs: { checks: { steps: Step[] } } };
const STEPS = CI.jobs.checks.steps;
const at = (command: string) => STEPS.findIndex((step) => step.run?.startsWith(command));
const report = (testPath: string, name: string, status: string): Report => ({ files: [{ testPath, results: [{ name, status }] }] });
const drivesChromium = () => "process.env.A11Y_TEST_CHROMIUM";

test("checks installs Chromium before the tests, and judges the report of that same run after them", () => {
  const [install, tests, judge] = [at("pnpm exec playwright install --with-deps chromium"), at("pnpm test"), at("node --import tsx scripts/browser-tests-ran.ts")];
  assert.ok(install >= 0 && install < tests && tests < judge, `install ${install}, tests ${tests}, judge ${judge}`);
  const path = STEPS[tests]!.env?.A11Y_RSTEST_SUMMARY_FILE;
  assert.ok(path && STEPS[judge]!.run!.includes(`"${path}"`), "the judge reads the file the test run writes");
});

test("a draft runs neither the install nor the judge, and every other run has both", () => {
  const guards = STEPS.filter((step) => /playwright install|browser-tests-ran/.test(step.run ?? "")).map((step) => step.if);
  assert.deepEqual(guards, ["github.event.pull_request.draft != true", "github.event.pull_request.draft != true"]);
});

test("a skipped browser test fails, and a passed one or a LIVE one does not", () => {
  assert.deepEqual(problems(report("src/a.test.ts", "drives it", "skip"), drivesChromium), ["skipped: src/a.test.ts :: drives it"]);
  assert.deepEqual(problems(report("src/a.test.ts", "drives it", "pass"), drivesChromium), []);
  assert.deepEqual(problems(report("src/a.test.ts", "LIVE: a public page", "skip"), drivesChromium), []);
});

test("a skip in a file with no browser is not this check's, and a report with no browser file is a failure", () => {
  const found = problems(report("src/a.test.ts", "needs a corpus", "skip"), () => "no browser here");
  assert.deepEqual(found, ["the report holds no test file that drives Chromium"]);
});
