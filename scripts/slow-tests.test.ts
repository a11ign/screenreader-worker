// no-token: none -- reads this repository's committed ci.yml, judges made-up run reports, and commits into a temporary git repository.
/** A11-1086: a test over 5 s fails CI unless the list names it with a reason, and the list only shrinks. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { baseList, LIST_PATH, problems, type Entry, type Report } from "./slow-tests.ts";

type Step = { if?: string; run?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string> };

const CI = parseYaml(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8")) as { jobs: { checks: { steps: Step[] } } };
const STEPS = CI.jobs.checks.steps;
const at = (command: string) => STEPS.findIndex((step) => step.run?.startsWith(command));

const report = (...results: [name: string, duration: number, status?: string][]): Report => ({
  files: [{ testPath: "src/a.test.ts", results: results.map(([fullName, duration, status = "pass"]) => ({ fullName, duration, status })) }],
});
const entry = (title: string, reason = "a real browser"): Entry => ({ file: "src/a.test.ts", title, reason });
/** Each problem up to its test: what failed, and which test it names. */
const verdicts = (found: string[]) => found.map((problem) => problem.split(". ")[0]);

test("a run whose slow tests are all listed with a reason passes", () => {
  const run = report(["slow", 9000], ["at the limit", 5000], ["quick", 3]);
  assert.deepEqual(problems(run, [entry("slow")], null), []);
  assert.deepEqual(problems(run, [entry("slow")], [entry("slow"), entry("gone since")]), []);
});

test("a test over 5 s that is not listed fails, and says how to make it faster", () => {
  const found = problems(report(["slow", 5001]), [], null);
  assert.deepEqual(verdicts(found), ["over 5.0 s (5.0 s): src/a.test.ts :: slow"]);
  assert.match(found[0]!, /src\/stand-in-clock\.ts/);
});

test("a run of the browser tests alone fails a test over 15 s, and not one over 5 s", () => {
  const found = problems(report(["slow browser", 15_000], ["stuck browser", 15_001]), [], null, { partial: true });
  assert.deepEqual(verdicts(found), ["over 15.0 s (15.0 s): src/a.test.ts :: stuck browser"]);
});

test("a listed title does not cover the same title in another file", () => {
  const found = problems(report(["slow", 6000]), [{ file: "src/b.test.ts", title: "slow", reason: "why" }], null);
  assert.deepEqual(verdicts(found), ["over 5.0 s (6.0 s): src/a.test.ts :: slow", "listed, but the run holds no such test: src/b.test.ts :: slow"]);
});

test("an entry with no reason fails, a blank one too", () => {
  for (const reason of [undefined, "  "]) {
    const found = problems(report(["slow", 6000]), [{ file: "src/a.test.ts", title: "slow", reason }], null);
    assert.deepEqual(found, ["no reason: src/a.test.ts :: slow"]);
  }
});

test("an entry that names a test the run does not hold fails", () => {
  const found = problems(report(["quick", 3]), [entry("renamed")], null);
  assert.deepEqual(verdicts(found), ["listed, but the run holds no such test: src/a.test.ts :: renamed"]);
});

test("a new entry for a test the run does not hold gets both problems, and a long run is given in seconds", () => {
  const found = problems(report(["quick", 3]), [entry("gone")], []);
  assert.deepEqual(verdicts(found), ["added to the list, which only shrinks: src/a.test.ts :: gone", "listed, but the run holds no such test: src/a.test.ts :: gone"]);
  assert.deepEqual(verdicts(problems(report(["slow", 60000]), [], null)), ["over 5.0 s (60.0 s): src/a.test.ts :: slow"]);
});

test("an entry whose test took under 1 s fails; one at 1 s, and one whose test was skipped, do not", () => {
  assert.deepEqual(verdicts(problems(report(["t", 999]), [entry("t")], null)), ["listed, but it took under 1.0 s: src/a.test.ts :: t"]);
  assert.deepEqual(problems(report(["t", 1000]), [entry("t")], null), []);
  for (const status of ["skip", "todo"]) assert.deepEqual(problems(report(["t", 0, status]), [entry("t")], null), [], status);
});

test("two unlisted tests of one title are judged by the slower one, and one entry does not cover two", () => {
  const twice = report(["t", 6000], ["t", 3]);
  assert.deepEqual(verdicts(problems(twice, [], null)), ["over 5.0 s (6.0 s): src/a.test.ts :: t"]);
  assert.deepEqual(verdicts(problems(twice, [entry("t")], null)), ["listed, but 2 tests have this title: src/a.test.ts :: t"]);
});

test("an entry the base list does not hold fails: the list only shrinks", () => {
  const found = problems(report(["old", 6000], ["new", 6000]), [entry("old"), entry("new")], [entry("old")]);
  assert.deepEqual(verdicts(found), ["added to the list, which only shrinks: src/a.test.ts :: new"]);
  assert.equal(problems(report(["old", 6000]), [entry("old")], []).length, 1, "an empty base list is a list, not a missing one");
});

test("a report with no test is a failure, not a pass", () => {
  assert.deepEqual(problems({ files: [] }, [], null), ["the report holds no test"]);
});

test("a partial run judges only the entries of its own files, and still fails a slow test nobody listed", () => {
  const elsewhere: Entry = { file: "src/b.test.ts", title: "not run here", reason: "why" };
  assert.deepEqual(problems(report(["slow", 6000]), [entry("slow"), elsewhere], null, { partial: true }), []);
  assert.deepEqual(verdicts(problems(report(["new", 16_000]), [elsewhere], null, { partial: true })), ["over 15.0 s (16.0 s): src/a.test.ts :: new"]);
  const renamed = problems(report(["quick", 3]), [entry("renamed")], null, { partial: true });
  assert.deepEqual(verdicts(renamed), ["listed, but the run holds no such test: src/a.test.ts :: renamed"]);
  assert.deepEqual(verdicts(problems(report(["quick", 3]), [elsewhere], null)), ["listed, but the run holds no such test: src/b.test.ts :: not run here"]);
});

/** A repository holding the script and `scripts/`, one commit per list given (`null`: a commit with no list). */
function repository(...lists: (Entry[] | null)[]): string {
  const root = mkdtempSync(join(tmpdir(), "worker-slow-tests-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root });
  git("init", "-q");
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("./slow-tests.ts", import.meta.url), join(root, "scripts", "slow-tests.ts"));
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  for (const list of lists) {
    if (list) writeFileSync(join(root, LIST_PATH), JSON.stringify(list));
    git("add", "-A");
    git("commit", "-qm", "c", "--allow-empty");
  }
  return root;
}

test("the base list is the one of HEAD^1, null before the first list, and a checkout without HEAD^1 throws", () => {
  const [grown, first, shallow] = [repository([entry("a")], [entry("a"), entry("b")]), repository(null, [entry("a")]), repository([entry("a")])];
  assert.deepEqual(baseList(grown), [entry("a")]);
  assert.equal(baseList(first), null);
  assert.throws(() => baseList(shallow), /HEAD\^1/);
  for (const root of [grown, first, shallow]) rmSync(root, { recursive: true });
});

test("the command fails on a grown list and passes on the same list unchanged", () => {
  const run = report(["a", 6000], ["b", 6000]);
  const command = (root: string, ...flags: string[]) => {
    writeFileSync(join(root, "report.json"), JSON.stringify(run));
    const { status, stderr } = spawnSync(process.execPath, [join(root, "scripts", "slow-tests.ts"), ...flags, join(root, "report.json")], { encoding: "utf8" });
    rmSync(root, { recursive: true });
    return { status, stderr };
  };
  const grown = command(repository([entry("a")], [entry("a"), entry("b")]));
  assert.equal(grown.status, 1);
  assert.match(grown.stderr, /::error::added to the list, which only shrinks: src\/a\.test\.ts :: b/);
  assert.deepEqual(command(repository([entry("a"), entry("b")], null)), { status: 0, stderr: "" });
  const other = [entry("a"), entry("b"), { file: "src/b.test.ts", title: "not run here", reason: "why" }];
  assert.deepEqual(command(repository(other, null), "--partial"), { status: 0, stderr: "" });
  assert.equal(command(repository(other, null)).status, 1);
});

test("checks judges the report of its own full test run, with a checkout that holds HEAD^1", () => {
  const [tests, judge] = [at("pnpm test"), at("node --import tsx scripts/slow-tests.ts")];
  assert.ok(tests >= 0 && tests < judge, `tests ${tests}, judge ${judge}`);
  assert.equal(STEPS[tests]!.run, "pnpm test");
  assert.ok(!STEPS[judge]!.run!.includes("--partial"), "the full run is what catches an entry whose test is gone");
  const path = STEPS[tests]!.env?.A11Y_RSTEST_SUMMARY_FILE;
  assert.ok(path && STEPS[judge]!.run!.includes(`"${path}"`), "the judge reads the file the test run writes");
  assert.equal(STEPS[judge]!.if, "github.event.pull_request.draft != true");
  assert.equal(STEPS.find((step) => step.uses?.startsWith("actions/checkout@"))!.with?.["fetch-depth"], 2);
});
