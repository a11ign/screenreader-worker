// A11-910: a profile whose last exit was a crash is recorded as clean before the launch, so Edge offers no restore.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeCleanExit } from "./browser-profile.ts";
import { openPage } from "./capture-setup.ts";
import { BROWSERS } from "./browsers.ts";

function profile(preferences: string | null) {
  const root = mkdtempSync(join(tmpdir(), "a11-910-profile-"));
  mkdirSync(join(root, "Default"));
  const path = join(root, "Default", "Preferences");
  if (preferences !== null) writeFileSync(path, preferences);
  return { root, path, remove: () => rmSync(root, { recursive: true, force: true }) };
}

const crashed = { browser: { has_seen_welcome_page: true }, profile: { exit_type: "Crashed", name: "Profile 1" } };

test("a crashed exit is recorded as Normal and every other value is kept", () => {
  const { root, path, remove } = profile(JSON.stringify(crashed));
  try {
    assert.deepEqual(writeCleanExit(root), { found: "Crashed", written: true });
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")),
      { ...crashed, profile: { ...crashed.profile, exit_type: "Normal" } });
    assert.deepEqual(readdirSync(join(root, "Default")), ["Preferences"], "no temporary file is left");
  } finally { remove(); }
});

test("exited_cleanly is set only where the profile already has it", () => {
  const { root, path, remove } = profile(JSON.stringify({ profile: { exit_type: "Crashed", exited_cleanly: false } }));
  try {
    writeCleanExit(root);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).profile, { exit_type: "Normal", exited_cleanly: true });
  } finally { remove(); }
});

test("a missing Preferences file is left missing", () => {
  const { root, path, remove } = profile(null);
  try {
    assert.deepEqual(writeCleanExit(root), { found: null, written: false, reason: "no Preferences file" });
    assert.equal(existsSync(path), false);
  } finally { remove(); }
});

test("a Preferences file that is not JSON is left as it is, and says why", () => {
  const { root, path, remove } = profile("{ not json");
  try {
    const state = writeCleanExit(root);
    assert.equal(state.written, false);
    assert.ok(state.reason);
    assert.equal(readFileSync(path, "utf8"), "{ not json");
  } finally { remove(); }
});

// The real clean start, through `openPage`. The launch mark throws, so the page's browser is never spawned.
test("openPage copies the seed into a new profile and records a clean exit on it before it launches", { timeout: 60_000 }, async () => {
  const { root, remove } = profile(JSON.stringify(crashed));
  const exe = join(root, "browser.sh");
  writeFileSync(exe, "");
  // A seed already made for this browser, whose own browser had to be ended.
  cpSync(join(root, "Default"), join(root, "seed", "unknown", "Default"), { recursive: true });
  const saved = process.env.A11Y_EDGE_PROFILE;
  process.env.A11Y_EDGE_PROFILE = root;
  const marks: string[] = [];
  let exitTypeAtLaunch: string | null = null;
  const diag = {
    mark: (event: string) => {
      marks.push(event);
      if (event !== "browserLaunched") return;
      const [copy] = readdirSync(join(root, "captures"));
      exitTypeAtLaunch = JSON.parse(readFileSync(join(root, "captures", copy!, "Default", "Preferences"), "utf8")).profile.exit_type;
      throw new Error("stop at the launch");
    },
  };
  try {
    await assert.rejects(() => openPage("http://pages/case/good", diag as never, { app: { ...BROWSERS.edge, exes: () => [exe] } }), /stop at the launch/);
    assert.equal(exitTypeAtLaunch, "Normal");
    assert.ok(marks.indexOf("browserProfileNew") < marks.indexOf("browserExitState"));
    assert.ok(marks.indexOf("browserExitState") < marks.indexOf("browserLaunched"));
  } finally {
    if (saved === undefined) delete process.env.A11Y_EDGE_PROFILE; else process.env.A11Y_EDGE_PROFILE = saved;
    remove();
  }
});
