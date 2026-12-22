// no-token: none -- reads this repository's committed ci.yml and runs its `gate` script.
/**
 * A11-860: the Windows job does not start on a draft pull request, and `gate` still requires it everywhere else.
 * The gate's script is RUN with each result substituted, so what it accepts is read off the file and not off its text.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";

type Job = { if?: string; needs?: string[]; steps: { env?: Record<string, string>; run?: string }[] };
type Workflow = { on: { pull_request: { types: string[] } }; jobs: Record<string, Job> };

const CI = parseYaml(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8")) as Workflow;
const WINDOWS = "powershell-windows";
const [GATE] = CI.jobs.gate!.steps;

/** Whether `gate` passes when the Windows job ended this way and every other job succeeded. */
function gatePasses(windows: string, { draft }: { draft: boolean }): boolean {
  const script = GATE!.run!.replace(/\$\{\{ needs\.([\w-]+)\.result \}\}/g, (_, job) => (job === WINDOWS ? windows : "success"));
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
