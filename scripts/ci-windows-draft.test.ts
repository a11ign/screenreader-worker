// no-token: none -- reads this repository's committed ci.yml and runs its `gate` script.
/**
 * A11-860: the Windows job does not start on a draft pull request, and `gate` still requires it everywhere else. `browser-tests` likewise (A11-978).
 * The gate's script is RUN with each result substituted, so what it accepts is read off the file and not off its text.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse as parseYaml } from "yaml";

type Job = { if?: string; needs?: string[]; steps: { id?: string; env?: Record<string, string>; run?: string }[] };
type Workflow = { on: { pull_request: { types: string[] } }; jobs: Record<string, Job> };

const CI = parseYaml(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8")) as Workflow;
const WINDOWS = "powershell-windows";
const GATE = CI.jobs.gate!.steps.find((step) => step.run !== undefined);

/** Whether `gate` passes when one job ended this way and every other job succeeded. */
function gatePasses(result: string, { draft, of = WINDOWS }: { draft: boolean; of?: string }): boolean {
  const script = GATE!.run!.replace(/\$\{\{ needs\.([\w-]+)\.result \}\}/g, (_, job) => (job === of ? result : "success"));
  return spawnSync("bash", ["-ec", script], { env: { ...process.env, DRAFT: String(draft) } }).status === 0;
}

test("the Windows job is skipped on a draft, and runs when the pull request is marked ready", () => {
  assert.equal(CI.jobs[WINDOWS]!.if, "github.event.pull_request.draft != true");
  assert.ok(CI.on.pull_request.types.includes("ready_for_review"), "without it, marking a draft ready starts no run");
  assert.equal(GATE!.env?.DRAFT, "${{ github.event.pull_request.draft == true }}");
});

test("gate accepts the skipped Windows job on a draft only", () => {
  assert.equal(gatePasses("skipped", { draft: true }), true);
  assert.equal(gatePasses("skipped", { draft: false }), false);
  assert.equal(gatePasses("success", { draft: false }), true);
  assert.equal(gatePasses("failure", { draft: true }), false);
  assert.equal(gatePasses("cancelled", { draft: true }), false);
});

test("gate needs browser-tests, and accepts it skipped on a draft only", () => {
  const of = "browser-tests";
  assert.ok(CI.jobs.gate!.needs!.includes(of));
  assert.equal(gatePasses("skipped", { of, draft: true }), true);
  assert.equal(gatePasses("skipped", { of, draft: false }), false);
  assert.equal(gatePasses("success", { of, draft: false }), true);
  for (const draft of [true, false]) {
    for (const result of ["failure", "cancelled"]) assert.equal(gatePasses(result, { of, draft }), false, `${result}, draft ${draft}`);
  }
});

test("the release dry run does no work on a draft", () => {
  const touched = CI.jobs["release-dry-run"]!.steps.find((step) => step.id === "touched")!;
  assert.equal(touched.env?.DRAFT, "${{ github.event.pull_request.draft == true }}");
  const output = join(mkdtempSync(join(tmpdir(), "worker-dry-run-")), "output");
  const run = spawnSync("bash", ["-ec", touched.run!], { env: { ...process.env, DRAFT: "true", GITHUB_OUTPUT: output } });
  assert.equal(run.status, 0);
  assert.equal(readFileSync(output, "utf8"), "touched=false\n");
  rmSync(dirname(output), { recursive: true });
});
