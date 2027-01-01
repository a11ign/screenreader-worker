/**
 * The activation parser — the part that decides whether a capture trusts the cheap focus path.
 *
 * A misparse here is expensive in both directions. Read as "focused" when it was not, the capture reads an
 * unfocused browser and produces evidence about whatever window Windows had in front. Read as "no window" when
 * there is one, every capture pays for guidepup's fallback — the WMI-and-`Get-Process` path that took 342
 * seconds on a real website and is the whole reason this module exists.
 */
import { test } from "@rstest/core";
import assert from "node:assert/strict";

import { activateScript, activateVerified, chooseActivation, parseActivation, type ActivationDeps } from "./window-focus.ts";

const TAB = "\t";

test("a window that took the foreground is found and foreground", () => {
  const parsed = parseActivation(`133742${TAB}FOREGROUND${TAB}Example Domain`);
  assert.deepEqual(parsed, { found: true, foreground: true, title: "Example Domain", handle: "133742", method: "" });
});

test("REFUSED is found but NOT foreground — a different fault with a different repair", () => {
  // Windows only grants the foreground to a process that already has it or is handling input, which is why
  // ForegroundLockTimeout is 0 on these guests. A refusal must not be reported as success, and must not be
  // reported as "no window" either: relaunching Edge cannot fix a foreground-policy refusal.
  const parsed = parseActivation(`133742${TAB}REFUSED${TAB}Example Domain`);
  assert.equal(parsed.found, true);
  assert.equal(parsed.foreground, false);
});

test("NONE means no Chromium window exists — the one case guidepup's launcher is for", () => {
  assert.deepEqual(parseActivation("NONE"),
    { found: false, foreground: false, title: "", handle: "", method: "" });
});

test("empty output is not a window", () => {
  assert.equal(parseActivation("").found, false);
  assert.equal(parseActivation("\r\n").found, false);
  assert.equal(parseActivation(undefined as unknown as string).found, false);
});

test("an --app window has an empty title and is still a window", () => {
  // Captures run with --app, which has no browser chrome and therefore no "Edge" in the title — the exact
  // case guidepup's title matching handles badly, and the reason this path matches on window CLASS.
  const parsed = parseActivation(`999${TAB}FOREGROUND${TAB}`);
  assert.equal(parsed.found, true);
  assert.equal(parsed.foreground, true);
  assert.equal(parsed.title, "");
});

test("PowerShell noise is never a focused window", () => {
  // Guarding the guard: if the script errors, its complaint lands on the same stream. Reading that as a
  // focused window would skip the fallback and capture an unfocused browser — evidence from the wrong window,
  // which is the most damaging failure this tool has.
  assert.equal(parseActivation("Exception calling \"EnumWindows\" with \"2\" argument(s)").found, false);
  assert.equal(parseActivation(`0xFF${TAB}FOREGROUND${TAB}hex is not what is printed`).found, false);
  assert.equal(parseActivation("At line:12 char:3").found, false);
});

test("a CDP success alone is never the verdict: build 26200 left the console in front (a11ign#5697)", () => {
  // Worker 12, 2026-10-17: windowsActivate {ok:true, via:"cdpBringToFront"} and documentReady titled
  // "C: WINDOWS SYSTEM 32 cmd dot exe". The OS check said REFUSED; the capture must not trust CDP over it.
  const verdict = chooseActivation({ ok: true }, parseActivation(`7${TAB}REFUSED${TAB}Example Domain${TAB}attach`));
  assert.equal(verdict.ok, false);
  assert.match((verdict as { reason: string }).reason, /refused/);
});

test("the foreground handle read back wins, whether or not CDP answered", () => {
  const fast = parseActivation(`7${TAB}FOREGROUND${TAB}Example Domain${TAB}alt`);
  assert.deepEqual(chooseActivation({ ok: true }, fast), { ok: true, via: "setForegroundWindow" });
  assert.deepEqual(chooseActivation({ ok: false }, fast), { ok: true, via: "setForegroundWindow" });
});

test("a check that could not run is not a refusal: CDP stands, as before", () => {
  const fast = { found: false, foreground: false, reason: "timed out after 15000ms" };
  assert.deepEqual(chooseActivation({ ok: true }, fast), { ok: true, via: "cdpBringToFront" });
  assert.equal(chooseActivation({ ok: false }, fast).ok, false);
});

test("no Chromium window is a failure even when CDP answered", () => {
  const verdict = chooseActivation({ ok: true }, parseActivation("NONE"));
  assert.deepEqual(verdict, { ok: false, reason: "no Chromium window found" });
});

test("the activation names the method that won, and an old three-field line still parses", () => {
  assert.equal(parseActivation(`7${TAB}FOREGROUND${TAB}t${TAB}alt`).method, "alt");
  assert.equal(parseActivation(`7${TAB}FOREGROUND${TAB}t`).method, "");
});

test("the script retries a refusal with Alt and then an attached input queue, verifying after each", () => {
  // Text pin only: no Windows here, so the retry ladder is read on a 26200 box by the host-run smoke capture.
  assert.match(activateScript(), /keybd_event\(18, 0, 0/);
  assert.match(activateScript(), /AttachThreadInput/);
  assert.equal(activateScript().match(/GetForegroundWindow\(\) -ne \$best/g)?.length, 2);
});

test("A11-643: focusing maximises the window, and never restores it to a smaller one", () => {
  // Text pin only, like the one above. SW_RESTORE (9) takes a maximised window back to its restored size, so
  // the focus step would undo `--start-maximized` before every capture. SW_MAXIMIZE is 3, and it also
  // repairs a window that guidepup's launcher restored, because this script runs again after that launch.
  assert.deepEqual([...activateScript().matchAll(/::ShowWindow\(\$best, (\d+)\)/g)].map((m) => m[1]), ["3"]);
});

/** Fakes for the sequence: `focus` is what the window check reads, in call order. */
function fakeDeps(over: { cdp?: { ok: boolean; reason?: string }; focus: string[]; launch?: () => Promise<void> }) {
  const calls: string[] = [];
  const reads = [...over.focus];
  const deps: ActivationDeps = {
    bringToFront: async () => { calls.push("cdp"); return over.cdp ?? { ok: true }; },
    focusWindow: async () => { calls.push("focus"); return parseActivation(reads.shift() ?? "NONE"); },
    launchBrowser: async () => { calls.push("launch"); await (over.launch ?? (async () => {}))(); },
    now: () => 0,
  };
  return { deps, calls };
}
const FG = `7${TAB}FOREGROUND${TAB}t${TAB}alt`;
const REFUSED = `7${TAB}REFUSED${TAB}t${TAB}attach`;

test("the sequence stops at a verified foreground and never launches", async () => {
  const { deps, calls } = fakeDeps({ focus: [FG] });
  const result = await activateVerified(deps, 60_000);
  assert.deepEqual([result.ok, result.via], [true, "setForegroundWindow"]);
  assert.deepEqual(calls, ["cdp", "focus"]);
});

test("guidepup resolving is not the verdict either: a refused foreground after the launcher fails (review of #75)", async () => {
  // The 26200 shape: CDP resolves, the window check says REFUSED, guidepup's activate resolves, and the console
  // still holds the foreground. Reporting ok here is the blank capture again.
  const { deps, calls } = fakeDeps({ focus: [REFUSED, REFUSED] });
  const result = await activateVerified(deps, 60_000);
  assert.equal(result.ok, false);
  assert.equal(result.via, "guidepup");
  assert.match(result.error, /still not the browser/);
  assert.deepEqual(calls, ["cdp", "focus", "launch", "focus"]);
});

test("guidepup that really brings the browser forward is accepted once the foreground says so", async () => {
  const { deps } = fakeDeps({ focus: [REFUSED, FG] });
  assert.deepEqual(await activateVerified(deps, 60_000), { ok: true, via: "guidepup", error: "", fastReason: "SetForegroundWindow refused" });
});

test("a launcher that rejects fails with its own message, and is not read back", async () => {
  const { deps, calls } = fakeDeps({ focus: ["NONE"], launch: async () => { throw new Error("windowsActivate timed out"); } });
  const result = await activateVerified(deps, 60_000);
  assert.deepEqual([result.ok, result.error], [false, "windowsActivate timed out"]);
  assert.deepEqual(calls, ["cdp", "focus", "launch"]);
});

test("no time left means nothing is attempted", async () => {
  const { deps, calls } = fakeDeps({ focus: [FG] });
  assert.equal((await activateVerified(deps, 0)).ok, false);
  assert.deepEqual(calls, []);
});

test("a preferred title picks the page's own window over another titled one of the same class (A11-589)", () => {
  const script = activateScript("nidirect");
  assert.match(script, /\$t\.StartsWith\(\$prefer, \[System\.StringComparison\]::OrdinalIgnoreCase\)/);
  assert.match(script, /\$isPage -and -not \$preferred/);
  assert.equal(preferredIn(script), "nidirect");
  assert.match(activateScript(), /\$prefer = ''\n/);
});

test("the page's title is never spliced into the script", () => {
  const title = "x'; Remove-Item C:\\ -Recurse; '$(calc) " + "y".repeat(500);
  const script = activateScript(title);
  assert.doesNotMatch(script, /Remove-Item|calc/);
  assert.equal(preferredIn(script), title.slice(0, 200), "decoded on the guest, and bounded");
});

/** What the script decodes into `$prefer`. */
function preferredIn(script: string) {
  const encoded = /\$prefer = .*FromBase64String\('([A-Za-z0-9+/=]*)'\)/.exec(script)?.[1] ?? "";
  return Buffer.from(encoded, "base64").toString("utf8");
}
