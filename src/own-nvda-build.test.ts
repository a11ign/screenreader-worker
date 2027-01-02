// WHICH BUILD OF OUR NVDA'S ADD-ON A RELEASE TAKES (A11-1060): the checker a deploy runs, and its table of builds.
// The add-on lists in `own-nvda/fixtures/addon-file-lists.json` are the add-on's lines of each run's own `*.files.sha256`.
import { afterAll, describe, expect, test } from "@rstest/core";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { faultCode, FAULT } from "./capture-faults.ts";
import { fingerprintOf, verdictOfInstall, verdictOfList } from "./own-nvda-build.ts";
import { BUILDS, lackedBy, NEEDS, type Need } from "./own-nvda/builds.ts";
import { FakeAddon, gesture, scriptDone, settled, speech } from "./own-nvda/fake-addon.ts";
import LISTS from "./own-nvda/fixtures/addon-file-lists.json" with { type: "json" };
import { ownNvdaSession } from "./own-nvda/session.ts";

const OLDER = 51221135139;
const BEFORE_RIGHT = [52333225670, 52580393905, 52845626691];
const RIGHT = 53_285_203_757;
const NEEDED = "run 53285203757 (commit dcd02f71)";

const scratch = mkdtempSync(join(tmpdir(), "own-nvda-build-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const listOf = (run: number): string[] => (LISTS as Record<string, string[]>)[String(run)]!;

const ADDON = "userConfig/addons/nvdaSpeechStream";
const FILES = { [`${ADDON}/manifest.ini`]: "name = nvdaSpeechStream\n", [`${ADDON}/globalPlugins/nvdaSpeechStream/__init__.py`]: "pass\n" };

/** An install folder holding `nvda.exe`, a file outside the add-on and `files`. */
function installOf(files: Record<string, string> = FILES): string {
  const folder = mkdtempSync(join(scratch, "install-"));
  for (const [name, content] of Object.entries({ "nvda.exe": "exe", "library.zip": "compiled at some time", ...files })) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), content);
  }
  return folder;
}

const listed = (files: Record<string, string>) =>
  Object.entries(files).map(([name, content]) => `${createHash("sha256").update(content).digest("hex")}  ${name}`);

const run = (args: string[], input = "", env: Record<string, string> = {}) =>
  spawnSync(process.execPath, ["--import", "tsx", join(import.meta.dirname, "own-nvda-build.ts"), ...args],
    { input, encoding: "utf8", env: { PATH: process.env.PATH, ...env } });

describe("the needs are the session's", () => {
  /** An add-on that says exactly `NEEDS`, less `lacked`: its `hello` holds no other claim. */
  async function read(lacked?: Need) {
    const addon = new FakeAddon();
    const channel = addon.channel.bind(addon);
    const said = Object.fromEntries(NEEDS.filter((need) => need !== lacked).map((need) => [need, true]));
    addon.channel = (unread) => ({ ...channel(unread), hello: { v: 2, type: "hello", ...said } });
    addon.sendsMode = lacked !== "mode";
    addon.reply = () => [gesture, { ...speech(["a heading"]), ...(lacked === "strings" ? { strings: undefined } : {}) }, scriptDone, settled];
    const session = ownNvdaSession({ installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" },
      { start: addon.start, bounds: { gestureMs: 200, scriptMs: 200, pingMs: 60, bufferQuietMs: 20, bufferCeilingMs: 60 } });
    await session.start();
    await session.quietBuffer!();
    await session.press("h");
    return session.spokenPhraseLog();
  }

  test("an add-on with exactly the needs reads normally", async () => {
    expect(await read()).toEqual(["a heading"]);
  });

  test.each([...NEEDS])("an add-on without %s is refused as outdated", async (need) => {
    const error = await read(need).then(() => null, (thrown: unknown) => thrown);
    expect(faultCode(error)).toBe(FAULT.OWN_NVDA_BUILD_OUTDATED);
  });
});

describe("the table of builds", () => {
  test("each fingerprint is that of its run's own file list", () => {
    expect(BUILDS.map((build) => [build.run, fingerprintOf(listOf(build.run))])).toEqual(BUILDS.map((build) => [build.run, build.fingerprint]));
  });

  test("each listed build is found by its list, named by its run and commit, and lacks what its source does not say", () => {
    const found = BUILDS.map((build) => verdictOfList(listOf(build.run).join("\n"))).map(({ found, lacks }) => [found, lacks]);
    expect([...NEEDS]).toEqual(["strings", "mode", "bufferChanges", "focusCommand", "documentApi", "scriptSpeech", "nearLine"]);
    expect(found).toEqual([
      ["run 51164134896 (commit 562b2a9e)", ["mode", "bufferChanges", "focusCommand", "documentApi", "scriptSpeech", "nearLine"]],
      ["run 51221135139 (commit 3611bdd2)", ["bufferChanges", "focusCommand", "documentApi", "scriptSpeech", "nearLine"]],
      ["run 51751867381 (commit e364b98d)", ["bufferChanges", "focusCommand", "documentApi", "scriptSpeech", "nearLine"]],
      ["run 51789975068 (commit 3b76e11d)", ["bufferChanges", "focusCommand", "documentApi", "scriptSpeech", "nearLine"]],
      ["run 51822856618 (commit 83d28a60)", ["focusCommand", "documentApi", "scriptSpeech", "nearLine"]],
      ["run 51824972782 (commit 4649a092)", ["focusCommand", "documentApi", "scriptSpeech", "nearLine"]],
      ["run 51856297007 (commit 51651825)", ["documentApi", "scriptSpeech", "nearLine"]],
      ["run 52179708849 (commit 7aa12806)", ["scriptSpeech", "nearLine"]],
      ["run 52270420110 (commit b7a64c71)", ["nearLine"]],
      ["run 52333225670 (commit ff2fd97a)", []],
      ["run 52580393905 (commit 32c2ed92)", []],
      ["run 52845626691 (commit ccba0b1c)", []],
      ["run 53285203757 (commit dcd02f71)", []],
    ]);
  });

  test("at least one listed build is taken, and run 51221135139 is not", () => {
    expect(BUILDS.filter((build) => lackedBy(build).length === 0).map((build) => build.run)).toEqual([...BEFORE_RIGHT, RIGHT]);
    expect(lackedBy(BUILDS.find((build) => build.run === OLDER)!)).toEqual(["bufferChanges", "focusCommand", "documentApi", "scriptSpeech", "nearLine"]);
  });
});

describe("a build that is not on the box yet, from its list", () => {
  test("the older one is refused, naming both", () => {
    expect(verdictOfList(listOf(OLDER).join("\n"))).toEqual(
      { installed: null, accepted: false, found: "run 51221135139 (commit 3611bdd2)", needed: NEEDED, lacks: ["bufferChanges", "focusCommand", "documentApi", "scriptSpeech", "nearLine"] });
  });

  test("the right one is taken, among the build's other files, with a byte-order mark and CRLF", () => {
    const list = `\uFEFF${[...listOf(RIGHT).reverse(), "0".repeat(64) + "  library.zip"].join("\r\n")}\r\n`;
    expect(verdictOfList(list)).toEqual({ installed: null, accepted: true, found: NEEDED, needed: NEEDED, lacks: [] });
  });

  test("a list with no add-on in it is no answer", () => {
    expect(() => verdictOfList(`${"0".repeat(64)}  nvda.exe\n`)).toThrow("the list names no file under");
  });
});

describe("the install on this box", () => {
  const unlisted = { installed: true, accepted: false, needed: NEEDED, lacks: null };

  test("an install and its list have the same fingerprint, so an unlisted build is named by it", () => {
    const found = `an unlisted build (add-on ${fingerprintOf(listed(FILES)).slice(0, 12)})`;
    expect(verdictOfInstall({ A11Y_OWN_NVDA_DIR: installOf() })).toEqual({ ...unlisted, found });
    expect(verdictOfList(listed(FILES).join("\n")).found).toBe(found);
  });

  test("it is looked for where the worker looks, under LOCALAPPDATA", () => {
    const local = mkdtempSync(join(scratch, "local-"));
    const install = join(local, "a11ign", "own-nvda");
    mkdirSync(join(install, ADDON), { recursive: true });
    writeFileSync(join(install, "nvda.exe"), "exe");
    writeFileSync(join(install, ADDON, "manifest.ini"), "");
    expect(verdictOfInstall({ LOCALAPPDATA: local }).installed).toBe(true);
  });

  test("no nvda.exe, or no folder at all, is not installed", () => {
    const absent = { installed: false, accepted: null, found: null, needed: NEEDED, lacks: null };
    expect(verdictOfInstall({ A11Y_OWN_NVDA_DIR: mkdtempSync(join(scratch, "empty-")) })).toEqual(absent);
    expect(verdictOfInstall({ A11Y_OWN_NVDA_DIR: join(scratch, "nowhere") })).toEqual(absent);
    expect(verdictOfInstall({ LOCALAPPDATA: join(scratch, "nowhere") })).toEqual(absent);
  });

  test("an install with no add-on file, or with no add-on folder, is no answer", () => {
    expect(() => verdictOfInstall({ A11Y_OWN_NVDA_DIR: installOf({}) })).toThrow("ENOENT");
    const hollow = installOf({});
    mkdirSync(join(hollow, ADDON), { recursive: true });
    expect(() => verdictOfInstall({ A11Y_OWN_NVDA_DIR: hollow })).toThrow("there is no add-on file");
  });

  test("with no variable to say where to look, there is no answer", () => {
    expect(() => verdictOfInstall({})).toThrow("neither A11Y_OWN_NVDA_DIR nor LOCALAPPDATA is set");
  });

  // Windows ignores a mode, and root reads anyway.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a folder that cannot be read is no answer, not an absent install", () => {
    const local = mkdtempSync(join(scratch, "closed-"));
    const install = join(local, "a11ign", "own-nvda");
    mkdirSync(install, { recursive: true });
    writeFileSync(join(install, "nvda.exe"), "exe");
    try {
      // 0o000 cannot be listed; 0o400 can, and what is in it still cannot be asked about.
      for (const mode of [0o000, 0o400]) {
        chmodSync(install, mode);
        expect(() => verdictOfInstall({ LOCALAPPDATA: local })).toThrow("EACCES");
        expect(() => verdictOfInstall({ A11Y_OWN_NVDA_DIR: install })).toThrow("EACCES");
      }
    } finally {
      chmodSync(install, 0o700);
    }
  });
});

describe("run as a program", () => {
  test("--list answers in one line of JSON and exits 0, for a refused build too", () => {
    const result = run(["--list"], listOf(OLDER).join("\n"));
    expect(result.status).toBe(0);
    expect(result.stdout.trimEnd().split("\n")).toHaveLength(1);
    expect(JSON.parse(result.stdout)).toMatchObject({ accepted: false, needed: NEEDED });
  });

  test("with no argument it looks at the install", () => {
    const result = run([], "", { A11Y_OWN_NVDA_DIR: installOf() });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ installed: true, accepted: false });
  });

  test("a list with no add-on exits non-zero, with the reason on stderr and nothing on stdout", () => {
    const result = run(["--list"], "");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("own-nvda-build: the list names no file under");
    expect(result.stdout).toBe("");
  });

  test.each([[["--lists"]], [["--list", "--list"]]])("%j is refused, not read as the install", (args) => {
    const result = run(args, "", { A11Y_OWN_NVDA_DIR: installOf() });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("the only argument is --list");
  });
});
