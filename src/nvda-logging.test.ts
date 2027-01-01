// Editing nvda.ini decides whether NVDA starts at all, so a malformed edit is a dead worker. These are
// the boundaries of the only function that writes to it.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withLogLevel, withIniSetting, applyRequestedLogLevel } from "./nvda-logging.ts";

const INI = "[general]\n\tlanguage = Windows\n\tshowSpeechViewerAtStartup = False\n\n[speech]\n\tsynth = oneCore\n";

test("an existing loggingLevel is replaced, not duplicated", () => {
  const updated = withLogLevel("[general]\n\tloggingLevel = INFO\n", "DEBUG")!;
  assert.match(updated, /loggingLevel = DEBUG/);
  assert.equal(updated.match(/loggingLevel/g)!.length, 1);
});

test("a missing loggingLevel is added under [general], leaving the rest intact", () => {
  const updated = withLogLevel(INI, "DEBUG")!;
  assert.match(updated, /\[general\]\n\tloggingLevel = DEBUG/);
  assert.match(updated, /synth = oneCore/, "other settings must survive");
  assert.match(updated, /showSpeechViewerAtStartup = False/, "the Speech Viewer fix must survive");
});

test("a config already at the requested level is left untouched", () => {
  // Returning null means "no write", which keeps a boot from rewriting the file every time.
  assert.equal(withLogLevel("[general]\n\tloggingLevel = DEBUG\n", "DEBUG"), null);
});

test("an unrecognised level is refused rather than written into the config", () => {
  // A bad value here can stop NVDA starting; guessing is not an option.
  assert.equal(withLogLevel(INI, "VERBOSE"), null);
  assert.equal(withLogLevel(INI, ""), null);
});

test("a config with no [general] section still gets a valid one, APPENDED", () => {
  // APPENDED, where this used to assert PREPENDED — a deliberate change, made when the patcher was
  // generalised to write any section and scoped to write inside it.
  //
  // Prepending a header puts it above everything, and any key at the top of the file that belonged to no
  // section would silently become part of the new one. That cannot happen in guidepup's config today, and
  // "cannot happen today" is how a config writer acquires a latent bug. Appending re-parents nothing.
  const updated = withLogLevel("[speech]\n\tsynth = oneCore\n", "DEBUG")!;
  assert.match(updated, /\[general\]\n\tloggingLevel = DEBUG/);
  assert.match(updated, /^\[speech\]\n\tsynth = oneCore/, "what was there must stay where it was");
});

test("a value containing a regex metacharacter is not confused with a similar-looking wrong value", () => {
  // `withIniSetting` builds its "already set" check out of `section`, `key` and `value` by splicing them
  // into a `RegExp` constructor string. Every value written today (`"True"`, log levels) has nothing a
  // regex treats specially, but nothing stops a future setting from carrying one -- a numeric verbosity
  // level, say. Unescaped, `.` in "1.5" is a WILDCARD, so a file that actually holds the wrong value
  // "1X5" would ALSO match "already set to 1.5" and be left in place, silently wrong.
  const wrongValue = "[speech]\n\tsymbolLevel = 1X5\n";
  const updated = withIniSetting(wrongValue, "speech", "symbolLevel", "1.5");
  assert.notEqual(updated, null,
    "the file holds 1X5, not 1.5 -- it must be rewritten, not read as already correct");
  assert.match(updated!, /symbolLevel = 1\.5/);
});

test("a value containing a $ is written literally, not expanded as a replacement pattern", () => {
  // The other half of the same defect. `escapeRegExp` protects the PATTERN; `String.replace`'s
  // REPLACEMENT string has its own syntax where `$&` means "the whole match" -- so writing an existing
  // key wrote the matched line into the middle of the value instead of the two characters requested.
  const updated = withIniSetting("[speech]\n\trate = 50\n", "speech", "rate", "a$&b");
  assert.match(updated!, /rate = a\$&b/, "the literal $& must survive, not expand to the matched line");
});

test("a value containing a $ survives when the key is new but the section already exists", () => {
  // The SECOND `.replace` call -- taken when the section exists but the key does not, which is the one
  // that also rewrites the section header line -- has the identical exposure through `section` and `key`
  // as well as `value`. (A section that does not exist at all takes the template-literal append path at
  // the top of the function, which never calls `.replace` and was never exposed.)
  const updated = withIniSetting("[speech]\n\tsynth = oneCore\n", "speech", "rate", "$1$`x");
  assert.match(updated!, /rate = \$1\$`x/, "the literal must survive through the new-key-in-existing-section path too");
});

// The boot path names the key itself, so a test of `withLogLevel` alone could pass with the bug still there.
function withTempIni(body: string, level: string | undefined, run: (path: string, lines: string[]) => void) {
  const dir = mkdtempSync(join(tmpdir(), "nvda-logging-"));
  const path = join(dir, "nvda.ini");
  const previous = process.env.A11Y_NVDA_LOG_LEVEL;
  try {
    writeFileSync(path, body, "utf8");
    if (level === undefined) delete process.env.A11Y_NVDA_LOG_LEVEL;
    else process.env.A11Y_NVDA_LOG_LEVEL = level;
    run(path, []);
  } finally {
    if (previous === undefined) delete process.env.A11Y_NVDA_LOG_LEVEL;
    else process.env.A11Y_NVDA_LOG_LEVEL = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

const OFF_INI = "[general]\n\tloggingLevel = OFF\n\tlanguage = Windows\n\n[speech]\n\tsynth = oneCore\n";

test("the boot path writes loggingLevel, once, and never logLevel", () => {
  withTempIni(OFF_INI, "debug", (path, lines) => {
    const changed = applyRequestedLogLevel([path], (line) => lines.push(line));
    const written = readFileSync(path, "utf8");
    assert.deepEqual(changed, [`general.loggingLevel`]);
    assert.match(written, /^\tloggingLevel = DEBUG$/m);
    assert.equal(written.match(/loggingLevel/g)!.length, 1);
    assert.doesNotMatch(written, /\blogLevel\b/);
    assert.match(written, /language = Windows/);
    assert.match(written, /synth = oneCore/);
    assert.match(lines.join("\n"), /loggingLevel/);
    assert.match(lines.join("\n"), /reboot/);
  });
});

test("IO is a level NVDA accepts, so it is written", () => {
  withTempIni(OFF_INI, "IO", (path) => {
    applyRequestedLogLevel([path], () => {});
    assert.match(readFileSync(path, "utf8"), /^\tloggingLevel = IO$/m);
  });
});

test("WARNING and ERROR are refused: NVDA would replace them with INFO", () => {
  for (const level of ["WARNING", "ERROR"]) {
    withTempIni(OFF_INI, level, (path, lines) => {
      assert.deepEqual(applyRequestedLogLevel([path], (line) => lines.push(line)), []);
      assert.equal(readFileSync(path, "utf8"), OFF_INI);
      assert.match(lines.join("\n"), /not an NVDA log level/);
    });
  }
});

test("with the variable unset nothing about the level is written", () => {
  withTempIni(OFF_INI, undefined, (path) => {
    assert.deepEqual(applyRequestedLogLevel([path], () => {}), []);
    assert.equal(readFileSync(path, "utf8"), OFF_INI);
  });
});
