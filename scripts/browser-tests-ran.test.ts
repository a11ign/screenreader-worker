// no-token: none -- reads this repository's committed workflows and test files, and judges made-up run reports.
/** A11-925: CI installs Chromium, and a real-browser test that skips there fails the job. A11-978: in a job of its own. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import rstest from "../rstest.config.ts";
import { browserTests, problems, TEST_FILES, type Report } from "./browser-tests-ran.ts";

type Step = { id?: string; if?: string; "continue-on-error"?: boolean; name?: string; run?: string; uses?: string; with?: Record<string, string>; env?: Record<string, string> };
type Job = { if?: string; steps: Step[] };
type Workflow = { on: Record<string, unknown>; permissions: Record<string, string>; jobs: Record<string, Job> };

const workflow = (name: string) => parseYaml(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8")) as Workflow;
const CI = workflow("ci.yml");
const CACHE = workflow("chromium-cache.yml");
const BROWSER = CI.jobs["browser-tests"]!;
const at = (command: string) => BROWSER.steps.findIndex((step) => step.run?.startsWith(command));
const cacheStep = (job: Job) => job.steps.find((step) => step.uses?.startsWith("actions/cache@"))!;
const report = (testPath: string, name: string, status: string): Report => ({ files: [{ testPath, results: [{ name, status }] }] });
const drivesChromium = () => "process.env.A11Y_TEST_CHROMIUM";

test("browser-tests installs Chromium, runs the listed files and judges the report of that same run, in that order", () => {
  const order = [
    at("pnpm exec playwright install --with-deps chromium"),
    at("files=$(node --import tsx scripts/browser-tests-ran.ts --list)\npnpm test $files"),
    at("node --import tsx scripts/browser-tests-ran.ts"),
    at("node --import tsx scripts/slow-tests.ts --partial"),
  ];
  assert.ok(order[0]! >= 0 && order.every((step, i) => i === 0 || order[i - 1]! < step), `steps ${order.join(", ")}`);
  const [, tests, judge, slow] = order.map((i) => BROWSER.steps[i]!);
  const path = tests!.env?.A11Y_RSTEST_SUMMARY_FILE;
  assert.ok(path && judge!.run!.includes(`"${path}"`) && slow!.run!.includes(`"${path}"`), "both judges read the file the test run writes");
  assert.equal(BROWSER.steps.find((step) => step.uses?.startsWith("actions/checkout@"))!.with?.["fetch-depth"], 2);
});

test("checks installs and judges no browser, and a draft runs none of browser-tests", () => {
  assert.deepEqual(CI.jobs.checks!.steps.filter((step) => /playwright|browser-tests-ran/.test(step.run ?? "")), []);
  assert.equal(BROWSER.if, "github.event.pull_request.draft != true");
});

test("no step of browser-tests can be switched off or have its failure passed over", () => {
  assert.deepEqual(BROWSER.steps.filter((step) => step.if !== undefined || step["continue-on-error"] !== undefined), []);
});

test("browser-tests leaves the tree as checks does: the same step in both", () => {
  const clean = (job: Job) => job.steps.find((step) => step.name?.includes("leaves the working tree clean"));
  assert.ok(clean(BROWSER));
  assert.deepEqual(clean(BROWSER), clean(CI.jobs.checks!));
});

test("Chromium is cached before the install, and main saves it under the same path and key", () => {
  const save = CACHE.jobs.save!;
  assert.deepEqual(cacheStep(save), cacheStep(BROWSER));
  assert.match(cacheStep(BROWSER).with!.key!, /runner\.os.*steps\.playwright\.outputs\.version/);
  for (const job of [BROWSER, save]) {
    const [version, cache, install] = [job.steps.findIndex((step) => step.id === "playwright"), job.steps.indexOf(cacheStep(job)),
      job.steps.findIndex((step) => step.run?.startsWith("pnpm exec playwright install"))];
    assert.ok(version >= 0 && version < cache && cache < install, `version ${version}, cache ${cache}, install ${install}`);
  }
  assert.deepEqual(CACHE.on.push, { branches: ["main"], paths: ["pnpm-lock.yaml", ".github/workflows/chromium-cache.yml"] });
  assert.ok(CACHE.on.schedule && "workflow_dispatch" in CACHE.on);
  assert.deepEqual(CACHE.permissions, { contents: "read" });
});

test("the version step writes the version alone", () => {
  const step = BROWSER.steps.find((s) => s.id === "playwright")!;
  const dir = mkdtempSync(join(tmpdir(), "worker-browser-version-"));
  const output = join(dir, "output");
  const script = `pnpm() { echo "Version 1.2.3"; }\n${step.run!}`;
  assert.equal(spawnSync("bash", ["-ec", script], { env: { ...process.env, GITHUB_OUTPUT: output } }).status, 0);
  assert.equal(readFileSync(output, "utf8"), "version=1.2.3\n");
  rmSync(dir, { recursive: true });
});

test("a skipped browser test fails, and a passed one or a LIVE one does not", () => {
  assert.deepEqual(problems(report("src/a.test.ts", "drives it", "skip"), drivesChromium, []), ["skipped: src/a.test.ts :: drives it"]);
  assert.deepEqual(problems(report("src/a.test.ts", "drives it", "pass"), drivesChromium, []), []);
  assert.deepEqual(problems(report("src/a.test.ts", "LIVE: a public page", "skip"), drivesChromium, []), []);
});

test("a skip in a file with no browser is not this check's, and a report with no browser file is a failure", () => {
  const found = problems(report("src/a.test.ts", "needs a corpus", "skip"), () => "no browser here", []);
  assert.deepEqual(found, ["the report holds no test file that drives Chromium"]);
  const mixed: Report = { files: [...report("src/a.test.ts", "drives it", "pass").files, ...report("src/b.test.ts", "needs a corpus", "skip").files] };
  assert.deepEqual(problems(mixed, (path) => (path === "src/a.test.ts" ? drivesChromium() : ""), []), []);
});

test("a listed browser file that the report does not hold fails", () => {
  const found = problems(report("src/a.test.ts", "drives it", "pass"), drivesChromium, ["src/a.test.ts", "src/gone.test.ts"]);
  assert.deepEqual(found, ["not in the report: src/gone.test.ts"]);
});

test("the list is the files that drive Chromium, sorted, and its patterns are the ones rstest runs", () => {
  const sources: Record<string, string> = {
    "src/z.test.ts": "process.env.A11Y_TEST_CHROMIUM", "src/a.test.ts": 'from "./js-dialog-chromium-harness.ts"', "src/plain.test.ts": "a chromium word",
  };
  assert.deepEqual(browserTests(Object.keys(sources), (path) => sources[path]!), ["src/a.test.ts", "src/z.test.ts"]);
  assert.deepEqual(TEST_FILES, rstest.include);
});

test("a test that takes another harness or imports playwright is listed, and this script's own test is not", () => {
  const sources: Record<string, string> = {
    "src/a.test.ts": 'from "./held-timers-harness.ts"', "src/b.test.ts": 'import { chromium } from "playwright";',
    "src/c.test.ts": "await import('playwright')", "scripts/browser-tests-ran.test.ts": "A11Y_TEST_CHROMIUM",
  };
  assert.deepEqual(browserTests(Object.keys(sources), (path) => sources[path]!), ["src/a.test.ts", "src/b.test.ts", "src/c.test.ts"]);
});

/** A tree holding the script and the given files, and the script run in it. */
function command(files: Record<string, string>, ...args: string[]) {
  const root = mkdtempSync(join(tmpdir(), "worker-browser-tests-"));
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "src", "deep"), { recursive: true });
  copyFileSync(new URL("./browser-tests-ran.ts", import.meta.url), join(root, "scripts", "browser-tests-ran.ts"));
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  const run = spawnSync(process.execPath, [join(root, "scripts", "browser-tests-ran.ts"), ...args.map((arg) => arg.replace("ROOT", root))], { encoding: "utf8" });
  rmSync(root, { recursive: true });
  return run;
}

test("--list prints a made-up browser test and leaves out another, and fails when there is none", () => {
  const found = command({ "src/deep/new.test.ts": "A11Y_TEST_CHROMIUM", "src/other.test.ts": "no browser" }, "--list");
  assert.deepEqual([found.status, found.stdout], [0, "src/deep/new.test.ts\n"]);
  const none = command({ "src/other.test.ts": "no browser" }, "--list");
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /no test file drives Chromium/);
});

test("the command fails on a browser file of the tree that its report does not hold", () => {
  const files = {
    "src/ran.test.ts": "A11Y_TEST_CHROMIUM", "src/left-out.test.ts": "A11Y_TEST_CHROMIUM",
    "report.json": JSON.stringify(report("src/ran.test.ts", "drives it", "pass")),
  };
  const run = command(files, "ROOT/report.json");
  assert.deepEqual([run.status, run.stderr], [1, "::error::not in the report: src/left-out.test.ts\n"]);
});
