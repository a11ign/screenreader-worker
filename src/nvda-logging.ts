/**
 * Turn NVDA's own logging up, on demand, so a mute screen reader can be explained.
 *
 * The fault this exists for: NVDA goes mute on one guest and not its clones, and NVDA's log says
 * nothing about it. At the default level the whole session log is **seven lines**, ending at
 * "Loading config", with zero errors — identical on a healthy guest and a failing one. There is
 * simply no evidence in it, which is why "reinstall NVDA" was a guess rather than a diagnosis.
 *
 * `nvda.ini` lives under the worker's own `%LOCALAPPDATA%`, so unlike the Edge policy this needs no
 * elevation — the worker can do it itself.
 *
 * **Opt-in, via `A11Y_NVDA_LOG_LEVEL`.** Debug logging is not free: NVDA writes a great deal at that
 * level, and this pipeline is sensitive enough to per-capture timing that turning it on by default
 * would change the thing being measured. Set it when diagnosing.
 *
 * **The key is `[general] loggingLevel`.** NVDA 2026.1.1 reads that key (`configSpec.py`) and ignores
 * `logLevel`, which this module wrote until A11-792, so the switch never worked.
 *
 * **It takes effect only when NVDA starts.** `core.py` calls `setLogLevelFromConfig` at start and when the
 * configuration resets, not when the file changes, and restarting only the worker leaves a running NVDA at
 * its old level (A11-790 saw this). The worker writes the file before its warm-up starts NVDA, so one
 * reboot (or a stop and start of NVDA) with the variable set is enough.
 *
 * **Clearing the variable does not undo it.** The level stays in `nvda.ini`. To finish a diagnosis, set the
 * variable to the level the guest had before (`OFF` on the boxes A11-790 read), reboot, then clear it.
 */
import { readFileSync, writeFileSync } from "node:fs";

/**
 * NVDA's own vocabulary: exactly what `setLogLevelFromConfig` accepts (logHandler.py, release-2026.1.1).
 * Anything else is refused rather than written, because NVDA swaps it for `INFO` and that would be a
 * silent no-op. `WARNING` and `ERROR` are such values.
 */
const LEVELS = new Set(["DEBUG", "IO", "DEBUGWARNING", "INFO", "OFF"]);

/** The one place the key is named: `[general] loggingLevel` is what NVDA reads, `logLevel` it ignores. */
const LOG_LEVEL_SETTING = { section: "general", key: "loggingLevel" } as const;

/**
 * A literal, safe to splice into a `RegExp` constructor string.
 *
 * `withIniSetting` builds patterns out of `section`, `key` and `value`, and every caller today passes
 * plain words ("general", "reportLanguage", "True") with nothing a regex would treat specially. Nothing
 * stops a FUTURE `CAPTURE_SETTINGS` entry from carrying a value that does -- a decimal verbosity level's
 * `.` matches any character, and a value containing `(` throws outright, both caught by `applyOne`'s
 * `catch` and logged as a failed write rather than left silently unset. Escaping now costs nothing against
 * today's values and closes that off before a setting needs it.
 */
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A literal, safe to splice into `String.replace`'s REPLACEMENT argument.
 *
 * The other half of the same defect, on the other side of the same call: `escapeRegExp` above protects the
 * PATTERN, and the replacement string has its own special syntax -- `$&`, `` $` ``, `$'`, `$1` all expand
 * inside it, which a pattern-only escape does nothing about. Reproduced: `withIniSetting(body, "speech",
 * "rate", "a$&b")` wrote the whole matched line into the middle of the value instead of the literal
 * requested, because `$&` in a replacement string means "the match", not the two characters dollar and
 * ampersand. `$$` is how `String.replace` spells a literal `$`, so escaping here is DIFFERENT from
 * `escapeRegExp` and must not be confused with it.
 */
const escapeReplacement = (text: string) => text.replace(/\$/g, "$$$$");

/**
 * The `nvda.ini` body with `loggingLevel` set, or null when nothing needs changing.
 *
 * Pure, because the risky part is editing a config file that decides whether NVDA starts at all, and a
 * malformed edit is a dead worker. Handles both "the key exists" and "there is no [general] section".
 *
 * @param {string} body current file contents
 * @param {string} level one of LEVELS
 * @returns {string | null}
 */
export function withLogLevel(body: string, level: string): string | null {
  return LEVELS.has(level) ? withIniSetting(body, LOG_LEVEL_SETTING.section, LOG_LEVEL_SETTING.key, level) : null;
}

/**
 * Set one key in one section of an NVDA ini, or return null when it already says that.
 *
 * Extracted from `withLogLevel` when a SECOND setting needed writing, and generalised rather than copied:
 * editing the file that decides whether NVDA starts at all is the risky part, and two hand-written
 * versions of that edit is this repo's most-repeated defect aimed at a config parser.
 *
 * Handles the three states a section-based ini can be in — the key exists, the section exists without the
 * key, and neither exists. Returning `null` for "already correct" is what keeps the caller idempotent: a
 * boot that rewrites the file every time is a boot that can corrupt it every time.
 *
 * @param {string} body current file contents
 * @param {string} section without brackets, e.g. "general"
 * @param {string} key e.g. "reportLanguage"
 * @param {string} value written verbatim, so the caller owns NVDA's spelling ("True", not "true")
 * @returns {string | null}
 */
export function withIniSetting(body: string, section: string, key: string, value: string): string | null {
  // SCOPED TO THE SECTION, and the first version was not — which shipped an inert setting twice over.
  //
  // It searched for `key = ...` anywhere in the file. On a guest that already carried
  // `[documentFormatting] reportLanguage = True` from an earlier mistake, asking for
  // `[speech] reportLanguage = True` FOUND THE WRONG ONE, rewrote it in place, and reported success. The
  // ini is section-based and a key name means nothing without its section: `reportLanguage` is a real
  // setting in `[speech]` and a dead letter anywhere else, and NVDA carries several names that appear in
  // more than one section.
  const bounds = sectionBounds(body, section);
  if (!bounds) return `${body}${body.endsWith("\n") || body === "" ? "" : "\n"}[${section}]\n\t${key} = ${value}\n`;
  const [start, end] = bounds;
  const within = body.slice(start, end);
  if (new RegExp(`^\\s*${escapeRegExp(key)}\\s*=\\s*${escapeRegExp(value)}\\s*$`, "mi").test(within)) return null;
  const anyValue = new RegExp(`^\\s*${escapeRegExp(key)}\\s*=.*$`, "mi");
  const updated = anyValue.test(within)
    ? within.replace(anyValue, `\t${escapeReplacement(key)} = ${escapeReplacement(value)}`)
    : within.replace(new RegExp(`^\\[${escapeRegExp(section)}\\]`, "mi"),
        `[${escapeReplacement(section)}]\n\t${escapeReplacement(key)} = ${escapeReplacement(value)}`);
  return body.slice(0, start) + updated + body.slice(end);
}

/**
 * Where one section's text starts and ends — the header line through to the next header, or the end.
 *
 * @param {string} body
 * @param {string} section
 * @returns {[number, number] | null}
 */
function sectionBounds(body: string, section: string): [number, number] | null {
  const header = new RegExp(`^\\[${escapeRegExp(section)}\\]\\s*$`, "mi");
  const found = header.exec(body);
  if (!found) return null;
  const next = /^\[[^\]]+\]\s*$/m.exec(body.slice(found.index + found[0].length));
  const end = next ? found.index + found[0].length + next.index : body.length;
  return [found.index, end];
}

/**
 * Apply `A11Y_NVDA_LOG_LEVEL` to every nvda.ini found. Returns the files changed.
 *
 * @param {string[]} configPaths from diagnostics.screenReaderState
 * @param {(line: string) => void} log
 */
export function applyRequestedLogLevel(configPaths: string[], log: (line: string) => void) {
  const level = (process.env.A11Y_NVDA_LOG_LEVEL || "").toUpperCase();
  if (!level) return [];
  if (!LEVELS.has(level)) {
    log(`A11Y_NVDA_LOG_LEVEL=${level} is not an NVDA log level; ignoring it`);
    return [];
  }
  // THROUGH `applyOne`, which was extracted for the capture settings and does exactly this: read, patch,
  // write, and record the failure rather than swallow it. Two copies of "edit every nvda.ini safely" is
  // the shape this file already fixed once at the patcher level — `withLogLevel` became a wrapper around
  // `withIniSetting` — and leaving the loop duplicated would have kept half of it.
  //
  const changed = configPaths.flatMap((path) =>
    applyOne(path, { ...LOG_LEVEL_SETTING, value: level }, log));
  if (changed.length) log(`NVDA loggingLevel set to ${level} in ${changed.length} config(s); NVDA reads it at start, so reboot to apply`);
  return changed;
}

/**
 * Settings this project deliberately turns ON, because a default hides evidence a real user can see.
 *
 * **`reportLanguage` is here by a product decision taken 2026-09-03, and the reasoning is worth keeping
 * because it overturned a rule this repo had been applying too broadly.**
 *
 * WCAG 3.1.2 fails when a passage in another language carries no `lang`. At NVDA's defaults that failure
 * is announced by a CHANGE OF VOICE and no text at all — so a pipeline that captures speech as text is
 * structurally blind to it, and 3.1.2 was recorded as out of reach. With Report Language on, NVDA speaks
 * the language and it lands in the transcript like anything else.
 *
 * The rule that had blocked it — *"record settings; do not tune them, because NVDA's defaults are what a
 * real user experiences"* — is **wrong as stated**, and that is the decision. Screen reader users are
 * heavy configurers: speech rate, verbosity, punctuation and symbol level are all routinely moved far
 * from default, and a tool that only ever describes an unconfigured user is not describing a real one.
 * What matters is not whether a setting is default, but whether the evidence it produces is DECLARED and
 * cannot silently blend with evidence produced under a different setting.
 *
 * So the real rule, and the one this list is governed by: **a setting that changes what NVDA SAYS is a
 * cache-key input.** `screenReaderSettingsDigest` carries it into `environmentKey`, and
 * `fleet-consistency` treats it as MUST_MATCH, exactly as `browserVersion` and `guidepupVersion` are —
 * for the identical reason, which is that two guests disagreeing about it produce two kinds of evidence
 * that must never share a cache entry.
 *
 * **And turning it on is what makes it recordable.** Measured 2026-09-02: `getSettings()` returns only
 * sections NVDA has actually WRITTEN, so at defaults there is no `documentFormatting` section and "off"
 * is indistinguishable from "never asked" — you cannot record the setting without first setting it.
 * Writing it resolves that: the value becomes readable, so every capture can state what it was taken
 * under rather than assuming.
 *
 * NVDA's own spelling, verbatim — the ini takes `True`, not `true`.
 */
export const CAPTURE_SETTINGS = Object.freeze([
  // `[speech]`, NOT `[documentFormatting]` — and the first version of this line had it wrong, which is
  // the reason `screenReaderDefaults` was built rather than a nicety.
  //
  // Written to `documentFormatting` it LOOKED applied: `getSettings()` returned
  // `documentFormatting.reportLanguage: True`, read back off a live guest. NVDA reads it from `[speech]`,
  // so the setting was inert — a remedy that is present, reported, and does nothing, which is exactly
  // `refreshBrowseBuffer` guarding on a flag nobody set. **Verifying that a setting was WRITTEN is not
  // verifying it is IN EFFECT**, and the two look identical from the outside.
  //
  // It also invalidated the measurement taken from it. The before/after capture that came back
  // byte-identical was read as "reportLanguage is evidence-neutral on monolingual content". The simpler
  // explanation was that nothing had changed at all.
  //
  // Read from NVDA's own `configSpec.py` — `[speech] reportLanguage = boolean(default=false)`.
  { section: "speech", key: "reportLanguage", value: "True",
    why: "3.1.2 Language of Parts is announced as a VOICE change and no text unless this is on" },
  //
  // DO NOT MERGE THIS ENTRY, OR THE ONE BELOW, ALONE. `screenReaderSettingsDigest` is a capture cache
  // key: adding either invalidates every cached capture, which is a real recapture and must ride with a
  // key change already paying for one rather than being spent by itself.
  //
  // Read from NVDA's own `configSpec.py`, both in `[speech]` beside `reportLanguage` -- confirmed
  // rather than assumed, because it would have been easy to guess `[documentFormatting]` again:
  // `autoLanguageSwitching = boolean(default=true)`, `reportNotSupportedLanguage = option("speech",
  // "beep", "off", default="speech")`.
  //
  // Their actual relationship was RESEARCHED from `source/speech/languageHandling.py` rather than
  // inferred from the sibling `[documentFormatting]` incident, and it corrects an assumption this repo
  // had made: `autoLanguageSwitching` is NOT the precondition for `reportLanguage` firing at all.
  // `shouldMakeLangChangeCommand()` -- the gate that decides whether NVDA even inserts a language-change
  // marker into the speech sequence -- is `autoLanguageSwitching OR reportLanguage`, so `reportLanguage`
  // alone still causes the language name to be spoken. What `autoLanguageSwitching` genuinely
  // preconditions is `reportNotSupportedLanguage`: `shouldReportNotSupported()` is
  // `autoLanguageSwitching AND reportNotSupportedLanguage != "off"`, so with it off the setting below
  // really is inert, the `[documentFormatting]` shape one setting over. And it has its OWN direct effect
  // on `reportLanguage`'s own announcement: `getLangToReport()` reports the passage's language as its
  // ROOT code ("es" from "es_ES") when `autoLanguageSwitching` is on and `autoDialectSwitching` (default
  // off) is not, and the FULL code otherwise -- a different string spoken for the identical page.
  { section: "speech", key: "autoLanguageSwitching", value: "True",
    why: "the precondition for reportNotSupportedLanguage below, and it changes reportLanguage's own "
      + "announcement to a root code (\"es\") rather than a full one (\"es_ES\") for the same passage" },
  // A passage whose language the synthesiser cannot voice is announced "<language> (not supported)" —
  // or, set to "beep", a tone with no language name at all — only when `autoLanguageSwitching` (above)
  // is also on. Off entirely, NVDA says nothing about the mismatch. Three settings, three different
  // transcripts for the same page: this is not a smaller version of the `reportLanguage` case, it is the
  // same failure mode with a third value instead of two.
  { section: "speech", key: "reportNotSupportedLanguage", value: "speech",
    why: "a passage in a language the synthesiser cannot voice is announced \"(not supported)\", "
      + "beeped, or silently skipped, depending on this value alone" },
  // NOT `documentFormatting.reportEmphasis`, and the reason is a browser limit rather than a decision.
  //
  // It was added here on 2026-09-03 with its corpus case, and the case came back CONTAMINATED: the signal
  // fired on BOTH variants, because NVDA said "emphasised" on neither. NVDA's emphasis reporting is
  // implemented only for the MSHTML rendering engine — Internet Explorer, or Edge in IE mode — and this
  // project captures in Chromium Edge, where NVDA does not announce `<em>` or `<strong>` at all.
  // See nvaccess/nvda#17216 and TPGi's "Screen Readers support for text level HTML semantics".
  //
  // So it is a NO-OP here, and an inert entry in this list is worse than an absent one: it would move
  // `screenReaderSettings`, which is a cache-key input, and invalidate every capture in exchange for
  // nothing. The finding is recorded in known-gaps rather than the setting kept "in case".
]);

/**
 * The settings this guest captures under, as one comparable value for the cache key.
 *
 * Derived from `CAPTURE_SETTINGS` rather than hand-written, so adding a setting cannot fail to move the
 * key — which is the failure that would matter: a new setting changing the evidence while every old
 * capture stays reusable. The `why` is deliberately NOT in the digest; the digest answers "is this the
 * same evidence", and a reworded comment is not a different capture.
 *
 * Lives beside `CAPTURE_SETTINGS` rather than in `server.ts`, which imports `capture-core.ts` and
 * therefore guidepup — unsafe to import from a portable test on any host without a screen reader.
 * `capture-settings.test.ts` needs this reachable on its own to prove the digest actually moves.
 *
 * @returns {string}
 */
export function captureSettingsDigest(): string {
  return CAPTURE_SETTINGS
    .map((setting) => `${setting.section}.${setting.key}=${setting.value}`)
    .sort()
    .join(",");
}

/**
 * Apply `CAPTURE_SETTINGS` to every nvda.ini found, at boot.
 *
 * Not opt-in, unlike the log level above, and the difference is what each one costs. Debug logging
 * changes TIMING on a pipeline that measures timing, so it is set only while diagnosing. This changes
 * what NVDA SAYS, which is the thing being measured — so it must be on for every capture or the corpus
 * holds two kinds of evidence, and it must be in the cache key so it cannot blend with the old kind.
 *
 * @param {string[]} configPaths from diagnostics.screenReaderState
 * @param {(line: string) => void} log
 */
export function applyCaptureSettings(configPaths: string[], log: (line: string) => void) {
  const changed = configPaths.flatMap((path) =>
    CAPTURE_SETTINGS.flatMap((setting) => applyOne(path, setting, log)));
  if (changed.length) {
    log(`NVDA capture settings applied (${[...new Set(changed)].join(", ")}); NVDA restarts to pick them up`);
  }
  return changed;
}

/**
 * One setting into one file. Split out so the loop above reads as what it does rather than as four
 * levels of nesting, and so the failure of one setting cannot skip the others.
 *
 * @param {string} path
 * @param {{section: string, key: string, value: string}} setting
 * @param {(line: string) => void} log
 * @returns {string[]} what changed — empty when it already said that, and empty when it could not be written
 */
function applyOne(path: string, setting: { section: string; key: string; value: string; }, log: (line: string) => void): string[] {
  try {
    const updated = withIniSetting(readFileSync(path, "utf8"), setting.section, setting.key, setting.value);
    if (!updated) return [];
    writeFileSync(path, updated, "utf8");
    return [`${setting.section}.${setting.key}`];
  } catch (error) {
    // RECORDED, never swallowed. A setting that failed to write means this guest captures under different
    // conditions from its peers, and `screenReaderSettings` in the cache key would then be a claim the
    // file does not support — so the log line is the only thing that can explain a fleet reading
    // INCONSISTENT afterwards.
    log(`could not set NVDA ${setting.section}.${setting.key} in ${path}: `
      + `${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}
