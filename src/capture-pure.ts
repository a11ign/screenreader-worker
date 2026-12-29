/**
 * The pure half of the capture path: no guidepup, no NVDA, no browser — just the functions that turn what a
 * screen reader SAID into structure, and the constants they judge it against.
 *
 * ## Why this file exists
 *
 * `@guidepup/guidepup` **throws at import time** where no screen reader exists. CI is Linux, so merely
 * importing `capture-core.ts` fails there — and six test files did exactly that to reach these pure
 * helpers, so they died with it. Node reports that per FILE, as "test failed", which reads like broken logic
 * rather than an unavailable dependency: the job had been red since 1 August, growing from 2 files to 6 as
 * more tests imported `capture-core` for pure logic.
 *
 * Nothing here may import guidepup, and `./pure-graph.test.ts` enforces that by walking the
 * import graph. `capture-core.ts` imports these and re-exports them, so every existing caller is unchanged.
 *
 * ## What belongs here
 *
 * A function belongs here when it is a pure function of a transcript, a phrase or a URL. Anything that talks
 * to NVDA, the browser or the filesystem does not — it stays in `capture-core.ts`, where it can only be
 * tested against real NVDA on the Windows worker.
 *
 * The move was computed rather than eyeballed: the transitive closure of the seven symbols the tests need is
 * exactly these 19 declarations, and it contains no guidepup symbol. An earlier attempt to do this by hand
 * broke `capture-core` — a 2,370-line module with no local test — and was reverted.
 */
import { setTimeout as sleep } from "node:timers/promises";

import { captureFault, FAULT } from "./capture-faults.ts";
import { matchesFieldName, normalise } from "./field-match.ts";

// The identity providers a login's own buttons name: `Continue with Google`, `Sign in with Apple`. ONE definition, read by the
// screen loop, which never presses one as a form's submit (a11ign#5494), and by the probe path, which never presses one under
// probe-forms (a11ign#5657). A provider added to one reader and not the other is the defect, so neither keeps a copy.
export const PROVIDER_NAME = /\b(with|using)\s+(google|apple|microsoft|github|facebook)\b/i;

// JSON from the browser or the page (a CDP reply, a `page.evaluate` result, a request body): its shape is the other end's, and
// modelling it is a job of its own. Named once here so the boundary is greppable and `no-explicit-any` still bites everywhere else.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Untyped = any;

export const MIN_CONTROL_NAME_LEN = 3; // shorter is a stray key echo ("f"), not a control name

// Submit-like button names. Used only when probing forms, because activating a
// submit button has side effects and must be opt-in.
const SUBMIT_RE = /\b(submit|sign ?up|sign ?in|log ?in|send|search|continue|save|register|join|subscribe|book|reserve|request|hire)\b/i;

// Role/state words to ignore when matching a control's NAME against the task, so
// a button is only activated when its actual label appears in the user's task.
const CONTROL_WORDS = new Set([
  "button", "link", "graphic", "image", "edit", "text", "checkbox", "radio", "combo",
  "box", "list", "clickable", "menu", "item", "heading", "level", "not", "checked",
  "pressed", "collapsed", "expanded", "selected", "of", "out",
]);

/**
 * Does the control's own NAME appear in the user's task?
 *
 * The guard that stops a task-driven activation from pressing an arbitrary button: role and state words
 * are excluded, so only a real label can match.
 */
/** @param {string} phrase @param {string} task */
function taskNamesControl(phrase: string, task: string) {
  if (!task) return false;
  const taskWords = new Set(task.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  return phrase
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((w) => w.length >= MIN_CONTROL_NAME_LEN && !CONTROL_WORDS.has(w) && taskWords.has(w));
}

export const MAX_REPEATED_PHRASES = 3; // identical lines in a row => bottom of page

export const MAX_WRAP_REPEATS = 4; // already-seen substantial lines in a row => wrapped around

export const SUBSTANTIAL_PHRASE_LEN = 20; // a phrase longer than this is worth deduping on

// Consecutive silent advances that end a read-through NVDA was never going to speak into.
// Only ever consulted when NVDA was ALSO silent at startup -- see readPageInOrder.
export const MAX_SILENT_STEPS = 8;

export const DEDUPE_KEY_LEN = 80; // prefix length used to dedupe announcements

// --- Read-through phase ---------------------------------------------------

// Read the page line by line in document order (browse mode), returning the
// ordered transcript. Stops at the page bottom (repeated lines), on a wrap-around
// (a run of already-seen lines), at the step cap, or at the deadline.
/**
 * What to do with the phrase just heard: `"keep"` it, `"skip"` it, or a stop reason to end the read.
 *
 * Split out of the read loop because that loop was doing two jobs — walking the page, and deciding when
 * the walk is over — and all the subtlety is in the second. Bottom-of-page, wrap-around and silence
 * each look like an ordinary line until you count how many times in a row they happen, so the counters
 * and the rules that read them belong together.
 *
 * `tracker` is mutated: it is the running state of one read-through.
 *
 * **Silence.** An empty read is unremarkable on its own, so this needs TWO signals before concluding
 * NVDA is mute: it said nothing at startup (`silentAtStart`) AND nothing substantive has been heard
 * since. That is the same conjunction `failIfScreenReaderIsMute` uses; this only reaches the conclusion
 * sooner, which is worth ~2 minutes because a mute NVDA otherwise answers all 150 advances with
 * silence and then the read is retried in full.
 *
 * The care is because the cost of being wrong is asymmetric: stopping early on a page that WAS being
 * read would silently shorten a transcript, and short transcripts are exactly the evidence rot this
 * project has been bitten by. When NVDA spoke at startup, the silence branch is unreachable and a
 * read-through behaves precisely as it did before.
 */
/**
 * @param {string} phrase
 * @param {number} heard  how many SUBSTANTIVE phrases the read has produced so far, not a set of them
 * @param {{ silentRun: number, silentAtStart: boolean, previous: string | null,
 *           repeated: number, seen: Set<string>, wrapRun: number }} tracker
 *
 * READ off the body rather than guessed from the call sites. The first attempt at this described a
 * two-field bag and made `heard` a Set, which is the mistake `host-metrics` produced an hour earlier:
 * a shape inferred from how a value is USED describes the uses, not the value.
 */
export function phraseAction(phrase: string, heard: number, tracker: {
        silentRun: number; silentAtStart: boolean; previous: string | null;
        repeated: number; seen: Set<string>; wrapRun: number;
    }) {
  if (!phrase) {
    tracker.silentRun += 1;
    const mute = tracker.silentAtStart && heard <= 1 && tracker.silentRun >= MAX_SILENT_STEPS;
    return mute ? "silent" : "skip";
  }
  tracker.silentRun = 0;
  if (phrase === tracker.previous) {
    return ++tracker.repeated >= MAX_REPEATED_PHRASES ? "repeatBottom" : "skip";
  }
  tracker.repeated = 0;
  tracker.previous = phrase;
  const substantial = phrase.length > SUBSTANTIAL_PHRASE_LEN;
  if (substantial && tracker.seen.has(phrase)) {
    return ++tracker.wrapRun >= MAX_WRAP_REPEATS ? "wrap" : "skip";
  }
  tracker.wrapRun = 0;
  if (substantial) tracker.seen.add(phrase);
  return "keep";
}

// A mute NVDA cannot be fixed by reading harder -- stop and say so.
//
// The diagnostics of a degenerate capture name this exactly: `documentReady ok=true` (NVDA answered
// with the title), `afterStart lastSpoken=""` (it has said NOTHING), a read-through of one phrase, and
// then every sweep reporting `found: 0` after three round trips each. NVDA responded to every
// keystroke and never spoke. The runbook already names this state: "NVDA is running but not speaking".
//
// Re-anchoring cannot help, so the retry above wastes a second read, and the sweeps then spend ~45 s
// producing nothing -- 96 s in total for a capture that was never going to yield evidence.
//
// Failing here is also the SAFE way to recover. A failed capture is cleaned up with
// keepScreenReader:false, which stops NVDA, so the next capture cold-starts a fresh one. That reuses
// the existing path rather than adding another place that restarts NVDA -- which is precisely the loop
// that put modal dialogs on the guest desktop and made workers look dead.
// Exported so the gate itself can be tested. It is a pure function of (transcript, diagnostics), and
// the fault code it throws is what the worker's retry keys on — a coupling worth a test rather than a
// comment, because when it breaks nothing fails loudly: the worker just quietly stops recovering.
/**
 * THE DIAGNOSTICS RECORDER — one copy, because it was two and they were about to disagree.
 *
 * Every phase appends a timestamped entry rather than swallowing an error, so an empty capture can be
 * explained after the fact. `sink` lets the CALLER own the array: a capture abandoned by the hard timeout
 * never returns, so every phase mark it recorded died with it — which is why "the capture hung" could not
 * be narrowed to a phase on the first real website this was pointed at. The server passes an array in,
 * keeps a reference, and can report how far the capture got even when the capture never comes back.
 *
 * **`atMs` is when the mark was PUSHED.** That is right for a phase mark, whose push IS the event, and
 * wrong for anything read earlier and marked later. `sinceStart` reads the same clock WITHOUT pushing, so
 * such a reader can record the moment it actually read (#854). The three census marks are read at the top
 * of a capture and marked at the bottom: measured on 25 of 25 captures, `structureCensus.atMs` landed
 * within 60 ms of the file's LAST mark, reporting a read that happened 93–469 s earlier.
 *
 * **It lived in `capture-core.ts` AND `capture-setup.ts`**, copied deliberately to avoid an import edge
 * between them. It is here instead because both files already import this module, so the edge does not
 * exist — and because two copies of a five-line function is the shape that produced five incidents in one
 * day. Adding `sinceStart` to one and not the other would have been the sixth.
 *
 * @param {{ event: string, [key: string]: any }[]} [sink]
 * @returns {CaptureDiagnostics}
 */
export function createDiagnostics(sink?: { event: string;[key: string]: Untyped; }[]): CaptureDiagnostics {
  const entries = sink ?? [];
  const startedAt = Date.now();
  const mark = (event: string, info: Record<string, unknown> = {}) =>
    entries.push({ event, atMs: Date.now() - startedAt, ...info });
  const sinceStart = () => Date.now() - startedAt;
  return { entries, mark, sinceStart };
}

/**
 * THE CSS VIEWPORT A CAPTURE WAS READ AT, as `capture.environment` fields -- #1513, the record half.
 *
 * Captures used to launch `--start-maximized` with no window size, so the width was each worker's display:
 * caselaw's two captures matched <768px and >=992px layouts and yielded different findings (#1043), and nothing
 * recorded which. The window is pinned now (`CAPTURE_WINDOW`, #1561) and this is still the only MEASURED width --
 * Edge clamps the request to the display work area, so what was asked for and what the page got are two facts.
 * `capture-core.ts` reads the page once it settles and marks `viewport`; `server.ts` merges these fields into
 * that capture's environment only.
 *
 * THE LAST MARK WINS. `runCapture` passes one sink array to `captureWithLocalRecovery`, and a recoverable fault
 * re-runs the capture into the SAME array, so a retried capture's diagnostics hold both attempts' reads -- and the
 * result is the retry's. A last read that failed records nothing, even if an earlier attempt read a width: that
 * width is not the one this result was captured at.
 *
 * ABSENT, NEVER ZERO. No mark, or a read that did not return three positive numbers, returns `{}`, so an older
 * worker, a failed read and a real width can never be confused. STILL not a cache key and not `MUST_MATCH` after
 * #1561: what is keyed is `windowSize`, the width the worker ASKS for, because a lookup happens before the capture
 * exists and cannot know what the page was read at. This one is the OUTCOME, and it is recorded so the pin can be
 * confirmed against it rather than assumed.
 *
 * @param {{ event?: string, [key: string]: unknown }[] | undefined} diagnostics
 * @returns {{ innerWidth?: number, innerHeight?: number, devicePixelRatio?: number }}
 */
export function viewportFromMarks(diagnostics: { event?: string;[key: string]: unknown; }[] | undefined): { innerWidth?: number; innerHeight?: number; devicePixelRatio?: number; } {
  const reads = (Array.isArray(diagnostics) ? diagnostics : []).filter((m) => m?.event === "viewport");
  const last = reads[reads.length - 1];
  if (!last) return {};
  const values = [last.innerWidth, last.innerHeight, last.devicePixelRatio];
  if (!values.every((v) => typeof v === "number" && Number.isFinite(v) && v > 0)) return {};
  const [innerWidth, innerHeight, devicePixelRatio] = (values as number[]);
  return { innerWidth, innerHeight, devicePixelRatio };
}

/**
 * What a READER of the diagnostics needs. Split from the writer below because most helpers here only
 * read, and `capture-pure.corpus.test.ts` drives them with a bare `{ entries }` -- correctly, since a
 * test that had to supply a `mark` it never calls would be describing a dependency that is not there.
 */
type MarkLog = { entries: { event: string, [key: string]: Untyped }[] };

/**
 * The log plus its writer, for the one helper that records a finding as well as deciding one.
 *
 * `sinceStart` reads the same clock `mark` stamps with, WITHOUT pushing a mark -- so a value read now
 * and marked later can carry the moment it was read (#854). `mark`'s `atMs` is when the mark was
 * PUSHED, which is correct for a phase mark and wrong for anything read earlier; `structureCensus`
 * reported its read ~310 s late on every capture ever taken because those were the same field.
 *
 * Named once because five helpers here take it, and this file is where "did not need to act" and
 * "never ran" are told apart -- a shape restated five times is how those two become one.
 */
export type CaptureDiagnostics = MarkLog & { mark: (event: string, detail?: Record<string, unknown>) => void,
                       sinceStart: () => number };

/**
 * @param {string[]} transcript
 * @param {CaptureDiagnostics} diag
 */
export function failIfScreenReaderIsMute(transcript: string[], diag: CaptureDiagnostics) {
  if (transcript.length > 1) return;
  if (!screenReaderWasSilentAtStart(diag)) return; // absent or non-empty: something else is wrong
  diag.mark("screenReaderMute", { transcript: transcript.length });
  throw captureFault(FAULT.SCREEN_READER_MUTE,
    "NVDA is running but not speaking (afterStart.lastSpoken was empty and the read-through " +
    "produced " + transcript.length + " phrase(s)). Failing now so the worker cold-starts a fresh " +
    "screen reader for the next capture, rather than sweeping a silent one.");
}

/** How many lines of a read-through are not NVDA's word for an empty one. */
export const linesHeard = (transcript: string[]) => transcript.filter((phrase) => phrase !== "blank").length;

export const heardOnlyBlank = (transcript: string[]) => transcript.length > 0 && !linesHeard(transcript);

/**
 * A read-through of only `blank` lines is never a success (A11-903: 18181 read an empty editor's two lines and passed).
 * Run AFTER the wrong-window check, so a console window, which is also read as `blank`, keeps that fault's name.
 */
export function failIfReadOnlyBlank(transcript: string[], diag: CaptureDiagnostics) {
  if (!heardOnlyBlank(transcript)) return;
  diag.mark("readOnlyBlank", { transcript: transcript.length });
  throw captureFault(FAULT.READ_ONLY_BLANK,
    `the read-through heard only "blank" (${transcript.length} line(s)), after a second anchor and read`);
}

// A wrong-window capture is not a mute one, and the mute check cannot see it. NVDA is speaking -- to the
// taskbar, a console, or any other window. On 26200 the `cmd.exe` console is spoken as "blank", so `lastSpoken`
// is not empty and two phrases come back. On 22631 the taskbar was silent, and only the mute recovery (a fresh
// NVDA, then a second pass with Edge in front) hid the missing foreground.
//
// The reference is the page's own title, read from the document over CDP: a browser window's title carries the
// page's title (NVDA speaks "Example Domain - Profile 1 - Microsoft Edge"), so a spoken title that does not carry
// it (`spokenTitleCarries`) is a different window, whatever that window is called. Without a page title to compare
// with, only a shell window's title is recognised. A transcript of at most two identical phrases is what a window
// with nothing to read says; a real page does not read like that, so the transcript is the second signal, not the
// title alone.
const WRONG_WINDOW_MAX_PHRASES = 2;
const SHELL_WINDOW_TITLE = /^(taskbar|program manager|blank)$|\b(cmd(\.exe| dot exe)|powershell(\.exe| dot exe)?|windows powershell)\b/i;

// How much of the page's title has to be found. A window title can be cut short, and a page can change the tail of
// its own title between two reads; the start of it is what names the page.
const TITLE_PREFIX_CHARS = 25;

// A word starts at a letter or a digit and keeps its combining marks, which tell one Hindi word from another. A mark
// on its own, such as the one trailing an emoji, is not a word.
const TITLE_WORD = /[\p{L}\p{Nd}][\p{L}\p{M}\p{Nd}]*/gu;
const titleWords = (title: string) => title.normalize("NFKC").toLowerCase().match(TITLE_WORD) ?? [];

/**
 * Does a window title, as NVDA SPOKE it, carry the page's `document.title`?
 *
 * NVDA says symbols aloud, so the spoken title has words the document does not: "GOV.UK" is heard as "GOV dot UK",
 * "mygov.scot" as "mygov dot scot", "W3C" as "W 3C", and "|" is not heard at all (all read off fleet captures). So
 * the page's words are looked for IN ORDER, with whole spoken words allowed between them and no regard to spacing.
 *
 * Page words are matched as whole spoken words (or runs of them): one starts at a spoken word's start, or where the
 * page word before it ended, and ends at a spoken word's end, or where the next one starts. Only the last one, when
 * the 25-character prefix cut it short, may end inside a spoken word. "Ask" is not carried by "taskbar".
 *
 * A page title with no words is carried by anything, so a caller asks for words first.
 */
export function spokenTitleCarries(spokenTitle: string, pageTitle: string): boolean {
  const { spoken, wordEdges } = runTogether(spokenTitle);
  // Every place where the words so far can end. All are kept: the earliest can be a dead end.
  let ends = new Set([0]);
  let matched = 0;
  let cutByPrefix = false;
  for (const word of titleWords(pageTitle)) {
    if (matched >= TITLE_PREFIX_CHARS) break;
    const wanted = word.slice(0, TITLE_PREFIX_CHARS - matched);
    cutByPrefix = wanted.length < word.length;
    ends = endsOfWholeWords({ spoken, wordEdges }, ends, wanted);
    if (ends.size === 0) return false;
    matched += wanted.length;
  }
  return cutByPrefix || [...ends].some((end) => wordEdges.has(end));
}

// Where `wanted` can end: starting at a spoken word's start no earlier than one of `ends`, or exactly at one of
// `ends` (a mid-word end survives only that way).
function endsOfWholeWords({ spoken, wordEdges }: { spoken: string; wordEdges: Set<number> }, ends: Set<number>, wanted: string) {
  const next = new Set<number>();
  for (const end of ends) {
    const starts = wordEdges.has(end) ? [...wordEdges].filter((edge) => edge >= end) : [end];
    for (const at of starts) if (spoken.startsWith(wanted, at)) next.add(at + wanted.length);
  }
  return next;
}

// `pageTitle` is null when the document could not be read, or when the read came from a target that may not be
// this page. Then, as for a title with no letters or digits, the shell signature is all there is to go on.
function spokenWindowIsNotThePage(spokenTitle: string, pageTitle: string | null) {
  if (!pageTitle || !titleWords(pageTitle).length) return SHELL_WINDOW_TITLE.test(spokenTitle);
  return !spokenTitleCarries(spokenTitle, pageTitle);
}

/**
 * @param {string[]} transcript
 * @param {CaptureDiagnostics} diag
 * @param {string | null} pageTitle the page's own document title, or null when it is not known
 */
export function failIfCaptureIsOnWrongWindow(transcript: string[], diag: CaptureDiagnostics, pageTitle: string | null) {
  const title = String(lastMark(diag, "documentReady")?.title ?? "").trim();
  if (!spokenWindowIsNotThePage(title, pageTitle)) return;
  // A shell window's name is not a live region's: the short-transcript gate guards against a page that retitles itself,
  // and a console or taskbar is never that. A11-692: a console read as the page's sweeps (the console plus a footer)
  // passed the gate and was recorded.
  const shellWindow = SHELL_WINDOW_TITLE.test(title);
  if (!shellWindow && (transcript.length > WRONG_WINDOW_MAX_PHRASES || new Set(transcript).size > 1)) return;
  diag.mark("screenReaderWrongWindow", { title, pageTitle, transcript: transcript.length });
  throw captureFault(FAULT.SCREEN_READER_MUTE,
    "NVDA read " + JSON.stringify(title) + " rather than the page (" + transcript.length + " phrase(s)). " +
    "Failing now so the worker cold-starts a fresh screen reader and captures again with the browser in front.");
}

// ANOTHER WINDOW TOOK THE FOREGROUND, AND NVDA READ IT — A11-589. Both captures of nidirect.gov.uk read an Edge
// "Copilot" / "Microsoft 365 Copilot" window: a non-blank title and plenty of text, so every gate above passed.
//
// Three titles have to disagree: what NVDA says, the document over CDP, and the foreground window. NVDA's title
// alone is not enough (a live region on the page can replace it, see `titleSourceVerdict`), and the window's owner
// is no help (a Copilot window can be `msedge`, like the page). Anything unreadable is `null`: an unreadable probe
// never fails a capture, the rule `foregroundBlocker` follows.

/** Long enough to tell two pages apart, short enough that `GetWindowText`'s 1024-character buffer never cuts it. */
const COMPARED_TITLE_CHARS = 200;

type DocumentRead = { title: string | null; targetMatch?: string | null | undefined; candidates?: number | undefined };

export type ForeignWindow = { title: string; owner: string; handle: string };

const normaliseTitle = (title: string) => title.toLowerCase().replace(/\s+/g, " ").trim();

// Chromium wraps a right-to-left window title in direction marks, which the document's own does not carry.
const comparableTitle = (title: string) => normaliseTitle(title.replace(/\p{Cf}/gu, ""));

// The document title as the other two are compared with it, or "" when there is nothing trustworthy to compare.
function comparedDocumentTitle(document: DocumentRead) {
  if (typeof document.title !== "string" || focusTargetIsSuspect(document)) return "";
  return comparableTitle(document.title).slice(0, COMPARED_TITLE_CHARS);
}

// How many letters NVDA may put in where the page title has a symbol: its name for it ("dot", "and", "plus plus").
// Too few only costs a window probe.
const SPOKEN_SYMBOL_CHARS = 20;

// The page title's words, each with the room allowed before it: none after the word before when only white space
// parts them, and a symbol's spoken name when anything else does.
function wordsWithRoom(pageTitle: string) {
  const title = pageTitle.normalize("NFKC").toLowerCase();
  let end = 0;
  return [...title.matchAll(TITLE_WORD)].map((match) => {
    const symbolBefore = end > 0 && /\S/.test(title.slice(end, match.index));
    end = match.index + match[0].length;
    return { word: match[0], room: symbolBefore ? SPOKEN_SYMBOL_CHARS : 0 };
  });
}

// Where `word` can end, when it starts at one of `ends` or no more than `room` letters after it, and is made of
// whole spoken words: `wordEdges` holds where each of those starts and ends.
function endsAfter({ spoken, wordEdges }: { spoken: string; wordEdges: Set<number> }, ends: Set<number>,
        { word, room }: { word: string; room: number }) {
  const next = new Set<number>();
  for (const end of ends) {
    for (let at = end; at <= end + room; at++) {
      const to = at + word.length;
      if (wordEdges.has(at) && wordEdges.has(to) && spoken.startsWith(word, at)) next.add(to);
    }
  }
  return next;
}

// The spoken title's words run together, so that "W 3C" still says "W3C", with the places where one starts or ends.
function runTogether(spokenTitle: string) {
  const wordEdges = new Set([0]);
  let spoken = "";
  for (const word of titleWords(spokenTitle)) {
    spoken += word;
    wordEdges.add(spoken.length);
  }
  return { spoken, wordEdges };
}

/**
 * Does a window title, as NVDA SPOKE it, say the whole of the page's title? Extra words are allowed before it, after
 * it (the browser's name) and where it has a symbol, and nowhere else.
 *
 * Stricter than `spokenTitleCarries`: a loose match here records another window's text as evidence, and nothing after
 * it looks again. "Microsoft 365 Copilot" carries a page titled "Microsoft Copilot". No list of NVDA's symbol names
 * is kept: they depend on its language and punctuation level.
 *
 * A page title with too little to match (`tooLittleToMatch`) is the caller's to compare as written.
 */
export function spokenTitleSaysPageTitle(spokenTitle: string, pageTitle: string): boolean {
  const heard = runTogether(spokenTitle);
  // Every place where the words so far can end. All are kept, because the earliest can be a dead end. A RegExp with
  // a bounded gap per symbol would backtrack for half a minute on a title like "1.1.1.1.1.1.z".
  let ends = heard.wordEdges;
  for (const word of wordsWithRoom(pageTitle)) ends = endsAfter(heard, ends, word);
  return ends.size > 0;
}

// Matching by words drops the symbols round them. With no word, or one word and a symbol beside it ("C#"), what is
// left cannot tell the page from another window ("C: WINDOWS ...").
function tooLittleToMatch(pageTitle: string) {
  const words = titleWords(pageTitle);
  return words.length === 0 || (words.length === 1 && words[0] !== pageTitle);
}

/**
 * Does NVDA name something other than the document? The cheap half of `foreignForeground`, asked first so that the
 * window probe (a PowerShell compile, seconds on a loaded guest) runs only when the answer could matter.
 */
export function spokenTitleDisagrees(spokenTitle: string, document: DocumentRead) {
  const page = comparedDocumentTitle(document);
  const spoken = comparableTitle(spokenTitle);
  if (page === "" || spoken === "" || spoken.includes(page)) return false;
  return tooLittleToMatch(page) || !spokenTitleSaysPageTitle(spoken, page);
}

/**
 * The window that holds the foreground instead of the page, or `null`.
 *
 * The page's own window is titled with the document title, sometimes followed by a browser suffix.
 */
export function foreignForeground({ spokenTitle, document, foreground }: {
        spokenTitle: string; document: DocumentRead;
        foreground: { title: string; owner: string; handle: string; ok: boolean };
    }): ForeignWindow | null {
  if (!spokenTitleDisagrees(spokenTitle, document)) return null;
  const windowTitle = comparableTitle(foreground.title);
  if (!foreground.ok || windowTitle === "" || windowTitle.startsWith(comparedDocumentTitle(document))) return null;
  return { title: foreground.title, owner: foreground.owner, handle: foreground.handle };
}

/**
 * A11-910: of `windows` (the browser's visible ones, the page's own included), the one in the page's way at the start,
 * or `null`. Either it holds the foreground while another of them is titled for the page, or NVDA's title is its title
 * (the "Restore pages" offer, with the page's window still in front). NVDA's title alone is never enough: a live region
 * can replace it, and no window has that title. With no window titled for the page, the one in front may be the page's
 * own under a late title, so the foreground refuses nothing.
 */
export function browserWindowAtStart({ spokenTitle, document, foreground, windows }: {
        spokenTitle: string; document: DocumentRead; foreground: { handle: string; ok: boolean };
        windows: ForeignWindow[];
    }): ForeignWindow | null {
  if (!spokenTitleDisagrees(spokenTitle, document)) return null;
  const page = comparedDocumentTitle(document);
  const others = windows.filter((window) => !comparableTitle(window.title).startsWith(page));
  const spoken = comparableTitle(spokenTitle);
  const pageIsElsewhere = others.length < windows.length;
  const found = others.find((window) => pageIsElsewhere && foreground.ok && window.handle === foreground.handle)
    ?? others.find((window) => comparableTitle(window.title) === spoken);
  return found ?? null;
}

/** A console, the taskbar or the desktop: the windows `failIfCaptureIsOnWrongWindow` recovers from by itself. */
export function isShellWindowTitle(spokenTitle: string) {
  return SHELL_WINDOW_TITLE.test(spokenTitle);
}

/** The most recent diagnostic for an event, or undefined. */
/** @param {MarkLog} diag @param {string} event */
export function lastMark(diag: MarkLog, event: string) {
  return diag.entries.filter((entry) => entry.event === event).at(-1);
}

/**
 * Did NVDA say nothing at all when it started?
 *
 * On its own this is NOT proof of a mute screen reader -- see the warning at the top of this file --
 * which is why both callers pair it with "and the read-through heard nothing either".
 */
/** @param {MarkLog} diag */
export function screenReaderWasSilentAtStart(diag: MarkLog) {
  return lastMark(diag, "afterStart")?.lastSpoken === "";
}

// Walk one direction with a single quick-nav command until it runs out, the cap
// is hit, or the deadline passes, appending each new element to `out`.
// NVDA prefixes an announcement with the container it just entered, so the SAME element is
// announced two different ways depending on which direction you reach it from:
//
//   "heading, level 1, Market garden 044 guide"
//   "main landmark, heading, level 1, Market garden 044 guide"
//
// A raw prefix key treats those as two elements. It shows up as a phantom extra heading --
// harmless to the assertions, but it is noise in the evidence, and it got worse once the
// sweep stopped starting from a fixed position. Strip a leading container announcement before
// keying.
// The separator before the role may be a COMMA, not just a space. NVDA announces both shapes:
//
//   "main landmark, heading, level 1, Market garden 044 guide"           <- space
//   "Main support article, region, heading, level 2, Resetting a password"  <- comma
//
// Both are real announcements from `runs/`. They are quoted verbatim on purpose: the examples here were
// once written from memory, name-before-role, which is a shape NVDA has never produced in this corpus.
//
// Only the first was matched, so the second survived deduping and the same h2 was recorded twice --
// three headings on a page with two. Found by the CDP census (sweep 3, page 2), which is exactly the
// kind of miscount that is invisible without an independent count to compare against.
// `section` joined this list on 2026-09-05, and it is the SAME FACT that lives in three other places:
// `CONTAINER_ROLES` in announcement.ts, `CONTAINER_PREFIX` in screenreader_features.py, and the counter in
// rules.ts. `w3c/html-aria#423` made the `form` role conditional on an accessible name, so Edge 152
// announces an unnamed <form> as "section" -- measured on one unchanged page, 151 said "form, name at
// example dot com, edit" and 152 says "section, ...". Every corpus form is unnamed.
//
// The comment on the Python copy already records these drifting apart once: "one fact in two languages,
// and the copies drifted -- the shape this repo has paid for five times in a day". It was four copies,
// not two, and this browser change moved all four at once.
export const CONTAINER_PREFIX = /^(?:\w[\w\s'-]*[,\s]\s*)?(?:landmark|region|banner|navigation|main|complementary|content info|form|section|article),\s*/i;

/**
 * The key `collectPhrase` dedupes on — every container prefix removed, not just the first.
 *
 * STRIPPED REPEATEDLY since protocol 8 (known-gaps §18). `CONTAINER_PREFIX` removes ONE leading container
 * announcement, and NVDA announces EVERY container it entered, so a nested one survived and the same
 * element keyed two ways:
 *
 *   "main landmark, Home energy, region, Home energy"     reached from outside
 *   "Home energy, region, Home energy"                    reached from inside
 *
 * `structure.landmarks` then reported 3 landmarks on a page with 2. Measured across 5,304 captures: 146 of
 * 24,774 sweep announcements affected, in 34 captures, every one a `landmark-*` case. The transcript
 * channel was clean at 0 of 35,647, because `dedupeKey` is never applied to it.
 *
 * VERIFIED BEFORE APPLYING: over all 24,774 sweep announcements the repeated strip changes 146 keys and
 * reduces NONE to empty — the over-strip signature this would otherwise risk. `MAX_CONTAINER_DEPTH` bounds
 * it anyway, because a pathological announcement must not make this loop the slow part of a capture.
 */
export const dedupeKey = (phrase: string) => {
  let key = String(phrase);
  for (let depth = 0; depth < MAX_CONTAINER_DEPTH; depth += 1) {
    const stripped = key.replace(CONTAINER_PREFIX, "");
    if (stripped === key) break;
    key = stripped;
  }
  return key.slice(0, DEDUPE_KEY_LEN);
};

/**
 * How many nested containers one announcement can carry.
 *
 * NVDA announces the containers it passed through on the way in, and real pages nest a handful at most —
 * the deepest observed in 24,774 corpus announcements is two. Bounded rather than looped to a fixed point
 * so a malformed announcement cannot spin here; four is well clear of anything measured.
 */
const MAX_CONTAINER_DEPTH = 4;

/**
 * An ANTI-SPIN BACKSTOP, not a movement detector — and the distinction is the whole lesson here.
 *
 * Identical announcement text cannot tell "the cursor did not move" from "the cursor moved to something
 * announced the same way", so no threshold makes it a sound movement test. Raising it from 1 to 3 took the
 * graphic sweep on a real page from 5 items to 59 of 66; the sweeps that still stopped early were the ones
 * whose page has FOUR consecutive images announced "Joe Kearns Avatar", which is simply what a testimonial
 * row looks like. Chasing the number is chasing the wrong signal.
 *
 * What actually terminates a sweep correctly is NVDA's own answer — "no next graphic" — which the `exhausted`
 * branch catches, and which four of six sweeps on that page reported. This constant exists only so a stuck or
 * wrapping cursor cannot burn the whole budget, and `MAX_SWEEP_STEPS` plus the deadline are the real bounds.
 * So it is set well above any plausible run of identical siblings: a table of twenty identical "Edit" links is
 * ordinary markup, and losing the rest of the page to it would be the original defect in a slower form.
 */
export const MAX_CONSECUTIVE_REPEATS = 25;

/**
 * Given the speech log and how much of it we had already read, did the last quick-nav jump MOVE, and
 * if so what was announced?
 *
 * Extracted so the rule can be tested without NVDA. The bug it replaces was a reasoning error rather
 * than a coding one -- "the spoken phrase changed" was treated as proof of movement -- and a reasoning
 * error is only pinned down by a test that states the intended rule. `sweep-step.test.ts` asserts the
 * case that used to produce a phantom: NVDA silent, `lastSpokenPhrase` still holding older text.
 */
/**
 * Every reason a sweep can end, enumerated. Not decoration: as a bare `string` this does not narrow at
 * all, because `""` is a valid string and falsy, so `if (step.stop)` cannot rule the stopped branch out
 * of the `else`. Written down, the eight reasons are also the answer to "why did this sweep find
 * nothing?", which is the question `stopPhrase` was added for.
 */
type SweepStop = "cap"|"channelReset"|"deadline"|"error"|"exhausted"|"focusModeStuck"|"browseModeNotEstablished"|"placeLost"|"repeat"|"silent";

type SweepStopped = { seen: number, stop: SweepStop, phrase?: undefined, repeats?: number, silentRetries?: number };

type SweepAdvanced = { seen: number, stop?: undefined, phrase: string, repeats?: number };

/**
 * DISCRIMINATED, because the invariant is real and the caller depends on it: every return below carries
 * EITHER a `stop` or a `phrase`, and the sweep does `if (step.stop) return ...` and then reads
 * `phrase.length`. A flat optional-everything shape says that read might be undefined, which is both
 * untrue and unfixable without a guard for a case that cannot arise.
 *
 * NARROWING WAS ESTABLISHED BY COMPILING A THREE-LINE PROBE, twice, and the first answer was wrong.
 * Splitting the union across two named halves changed nothing, because the discriminant was `string`
 * and `""` is a falsy string -- so the `else` could still be the stopped branch. Only enumerating the
 * stop reasons made it decide. Reading the type would never have told me either of those things; this
 * repo's rule that escaping is settled by RUNNING it applies to type expressions exactly as it does to
 * Jinja, and for the same reason: what fails is silent.
 *
 * ONE shape for what a sweep step reports, because three places produce one and they were producing
 * three different object literals. TypeScript unions them into something on which no field is safely
 * readable -- and the caller reads `.phrase` and `.repeats` off whatever came back. `stopPhrase` exists
 * because a sweep reporting `found=0 stop=repeat` says only "nothing" while `stopPhrase: "k"` says NVDA
 * was in focus mode and this pipeline typed its own quick-nav key into the page, which went unnoticed
 * for 2,122 captures. A shape that cannot carry the field is how that happens again.
 */
export type SweepStep = SweepStopped | SweepAdvanced;

/**
 * What a speech entry says, with the spelling NVDA changes undone, so a live region's text in the page
 * ("arts + culture.") matches what NVDA spoke for it ("arts plus culture."). Letters and digits only.
 */
export function speechKey(text: string): string {
  return String(text).toLowerCase().replace(/\+/g, " plus ").replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * A POLITE LIVE REGION SPEAKS AFTER THE STEP'S OWN SPEECH, and the sweep takes the LAST entry of the step's
 * speech as the element -- so a region that updates during a step replaces that step's element with its own
 * text (A11-693). Measured on page 18107 (`<span aria-live="polite" class="fade-text" data-words="research +
 * innovation., stories of impact., arts + culture., ...">`): pass 1 recorded "arts plus culture." where
 * pass 2 recorded "PARENTS and FAMILIES, link", and the link each pass lost was found again later by the
 * other direction, in a different place. Same rows, different order.
 *
 * `liveTexts` is what the page's live regions were seen to say (the page-side log). An entry equal to one
 * is dropped, but ONLY when another entry remains: a step whose whole speech is one live text keeps it, so
 * a link that happens to be named like a live region is never turned into silence and the sweep never ends
 * early on it.
 */
export function withoutLiveRegionSpeech(spoken: string[], liveTexts: readonly string[]): string[] {
  if (spoken.length < 2 || liveTexts.length === 0) return spoken;
  const live = new Set(liveTexts.map(speechKey).filter(Boolean));
  const kept = spoken.filter((entry) => !live.has(speechKey(entry)));
  return kept.length > 0 ? kept : spoken;
}

/**
 * @param {{ log: string[], seen: number, prev?: string, repeats?: number }} state
 * @returns {SweepStep}
 */
export function sweepStepFromSpeech({ log, seen, prev, repeats = 0, liveTexts = [] }: { log: string[]; seen: number; prev?: string; repeats?: number; liveTexts?: readonly string[]; }): SweepStep {
  const entries = log ?? [];
  // Shorter than what we already consumed means the log was cleared under us: a speech-channel
  // rebuild. Slicing into it would silently invent a delta out of unrelated phrases.
  if (entries.length < seen) return { stop: "channelReset", seen: entries.length };
  const spoken = withoutLiveRegionSpeech(
    entries.slice(seen).map((phrase) => String(phrase).trim()).filter(Boolean), liveTexts);
  const advanced = entries.length;
  // The whole point: no new speech means no movement. This is the branch where the old test lied.
  if (!spoken.length) return { stop: "silent", seen: advanced };
  // The LAST entry, which is exactly what lastSpokenPhrase returned -- so a capture in which NVDA
  // speaks yields byte-identical evidence to before the fix, and 2,122 cached captures stay valid.
  const phrase = spoken[spoken.length - 1];
  if (/\bno (next|previous|more)\b/i.test(phrase)) return { stop: "exhausted", seen: advanced };
  // A repeated phrase needs CONSECUTIVE repeats, not one.
  //
  // The comment in `sweepInDirection` already named the flaw and then stopped on it anyway: silence is
  // unambiguous evidence of not moving, but an unchanged phrase is ambiguous between "did not move" and
  // "moved to something announced the same way". Stopping on the first one resolves that ambiguity the wrong
  // way, and real pages are full of the second case — a marketing page with 66 images and 47 distinct alt
  // values has four images all announced "Joe Kearns Avatar". Measured on one: the graphic sweep reported
  // `stop: repeat` after 5 items on a page whose accessibility tree contains 66 graphics, while the link
  // sweep, whose text is mostly distinct, reached 52 of 58. The sweep was not running out of page, it was
  // running into duplicate alt text.
  //
  // Note WHY this is safe: `spoken.length` was non-empty to reach this line, so NVDA said something new and
  // the cursor did move. The silent branch above already catches a cursor that did not, and `exhausted`
  // catches NVDA's own "no next graphic". This threshold is only for the remaining case — a genuine wrap or
  // a stuck position that keeps re-announcing — and `seenKeys` in the caller discards the duplicates either
  // way, so the cost of the extra steps is time, not wrong evidence.
  if (phrase === prev) {
    const consecutive = repeats + 1;
    return consecutive >= MAX_CONSECUTIVE_REPEATS
      ? { stop: "repeat", seen: advanced, repeats: consecutive }
      : { phrase, seen: advanced, repeats: consecutive };
  }
  return { phrase, seen: advanced, repeats: 0 };
}

/** Why a walk of the form fields has reached its end (A11-749). */
export type FormWalkEnd = "exhausted" | "silent" | "repeat";

/** What `formWalkEnd` remembers between steps of one walk: a fresh one per walk, and per restart of a walk. */
export type FormWalkTracker = { previous: string; repeats: number };

/** NVDA's own answer at the end of a form-field walk. Narrower than the sweep's: "No more emails" is a field name. */
const NO_FURTHER_FORM_FIELD_RE = /\bno (?:next|previous) form field\b/i;

/**
 * Has this step of a form-field walk (the fill, the `open:` walk, the `submit:` walk) reached the end of the page?
 *
 * An unchanged announcement is NOT the end: two controls NVDA announces alike ("Add to basket, button" twice) look
 * exactly like a cursor that did not move, and ending there reported every later field unbound. The end is NVDA's
 * own "no next form field" (`exhausted`), or nothing said (`silent`). The same announcement `MAX_CONSECUTIVE_REPEATS`
 * times in a row (`repeat`) is only the fallback for a cursor that is stuck or wrapping; its cost is time, never a
 * field skipped. Updates `tracker`.
 */
export function formWalkEnd(announced: string, tracker: FormWalkTracker): FormWalkEnd | null {
  if (!announced) return "silent";
  if (NO_FURTHER_FORM_FIELD_RE.test(announced)) return "exhausted";
  tracker.repeats = announced === tracker.previous ? tracker.repeats + 1 : 1;
  tracker.previous = announced;
  return tracker.repeats >= MAX_CONSECUTIVE_REPEATS ? "repeat" : null;
}

/**
 * One iteration's verdict for `waitForSpeechQuiet`'s poll loop (capture-setup.ts), pure and injectable
 * so the rule it exists to enforce is directly testable without guidepup: #635 -- a FAILED read of the
 * speech log is not silence, and must never by itself close the quiet window. Before this function
 * existed, the loop folded a failed read into the same variable a successful empty read used
 * (`.catch(() => [])`), so a dead speech channel accumulated toward `quiet: true` exactly like NVDA
 * genuinely finishing -- the "a dead channel looks like a healthy silent NVDA" shape docs/adr/0034 names
 * as this project's single most expensive fault class, recurring here in a spot that bypasses that fix.
 *
 * @param {{readOk: boolean, now: number, length: number, lastChange: number, at: number, quietWindowMs: number}} step
 * @returns {{length: number, lastChange: number, quiet: boolean}}
 */
export function speechQuietStep({ readOk, now, length, lastChange, at, quietWindowMs }: { readOk: boolean; now: number; length: number; lastChange: number; at: number; quietWindowMs: number; }): { length: number; lastChange: number; quiet: boolean; } {
  // A failed read changes nothing about what we last knew, and cannot itself start or close the window --
  // it is "we could not ask", not an observation of anything, silent or otherwise.
  if (!readOk) return { length, lastChange, quiet: false };
  if (now !== length) return { length: now, lastChange: at, quiet: false };
  return { length, lastChange, quiet: at - lastChange >= quietWindowMs };
}

// A tree ROW as NVDA announces it while focused:
//   "main, tree view item, focused, selected, expanded, 1 of 1, level 0"
// An EMPTY tree announces only the container -- "tree view, focused" -- with no item name, which is the
// signal that a type has no elements. Distinguishing those two is the whole reason this reads the
// focused item rather than counting: a silent read means "could not tell", not "none".
export const TREE_ROW_RE = /\btree view item\b/i;

/**
 * The item name, stripped of the tree-view chrome NVDA appends.
 *
 * Position and level are deliberately discarded. The obvious-looking shortcut is to parse the "1 of 1"
 * suffix as a total, and it is WRONG: the list is HIERARCHICAL (a `<main>` containing a `<form>` reads
 * "level 0 ... 1 of 1" with the form as a child), so that number counts siblings at one level, not
 * elements in the document. Reading it as a total silently undercounts every nested structure.
 */
/**
 * @param {string | undefined} phrase
 *   UNDEFINED IS A TESTED INPUT (`cross-check.test.ts`), and the body coerces before touching it. A
 *   stricter type would describe a function the callers do not have.
 */
export function elementsListRowName(phrase: string | undefined) {
  const text = String(phrase ?? "").trim();
  if (!TREE_ROW_RE.test(text)) return null;
  return text
    .replace(/,?\s*tree view item\b/i, "")
    .replace(/,?\s*\b(?:focused|selected|expanded|collapsed)\b/gi, "")
    .replace(/,?\s*\b\d+ of \d+\b/i, "")
    .replace(/,?\s*\blevel \d+\b/i, "")
    .replace(/[\s,]+/g, " ")
    .trim() || null;
}

/**
 * The oracle's count for one type, and WHICH of its two numbers it came from.
 *
 * `distinct` counts distinct NAMES; the bare entry counts elements. The sweep dedupes announcements, so
 * distinct names is the like-for-like comparison — but `distinct` may not cover every type the oracle
 * reported, and falling back silently would mix the two inside one verdict. Returning the provenance
 * beside the number is the same rule the rest of this file follows: a number carries what it came from.
 *
 * #737: `distinct` COUNTS EACH UNNAMED ELEMENT INDIVIDUALLY (correct, #699's `censusFromAXTree`) — a
 * nameless element has no name to collapse toward another one under. But that makes `distinct` itself an
 * ELEMENT count once a type has unnamed members, not the "distinct NAMES" this function's own callers
 * label it as. Measured on calendly's real graphics: `distinct.graphic` is 61 (38 unnamed, each counted
 * once, plus 23 distinct names among the 25 named ones) — reported whole as "oracleDistinctNames" would
 * call 38 nameless images 38 distinct NAMES, inflating every gap this comparison has ever announced by
 * however many unnamed elements the page has. `elementsList[`${type}Unnamed`]`, when present, is
 * subtracted -- the identical correction `conformance.ts`'s `reachableCountOf` already applies for the
 * coverage denominator, done here for the cross-check's own reported number, from the one place that has
 * both counts. `Math.max(0, ...)`: the two numbers come from one mark and cannot disagree today, but a
 * negative "distinct names" is a nonsense number, never a real answer.
 *
 * @param {Record<string, number | undefined> | undefined} elementsList
 * @param {string} type
 * @returns {{ value: number | undefined, fromDistinct: boolean }}
 */
function authoritativeCount(elementsList: Record<string, number | undefined> | undefined, type: string): { value: number | undefined; fromDistinct: boolean; } {
  const distinct = (elementsList as Untyped)?.distinct?.[type];
  if (typeof distinct !== "number") return { value: elementsList?.[type], fromDistinct: false };
  const unnamed = (elementsList as Untyped)?.[`${type}Unnamed`];
  const value = typeof unnamed === "number" ? Math.max(0, distinct - unnamed) : distinct;
  return { value, fromDistinct: true };
}

/**
 * Compare what the sweeps found against what NVDA's Elements List reports.
 *
 * Reports; decides nothing. A disagreement is evidence about the CAPTURE, not about the page, and the
 * layers that gate on evidence must be able to see the difference.
 *
 * A count may legitimately be absent on either side — a type the dialog could not be read for, or one
 * the sweep did not run — so the value type admits `undefined` deliberately. Declaring these as plain
 * numbers would be a lie about the one input the function exists to handle carefully.
 *
 * @param {{sweep: Record<string, number | undefined>, elementsList: Record<string, number | undefined>}} counts
 */
export function crossCheckStructure({ sweep, elementsList }: { sweep: Record<string, number | undefined>; elementsList: Record<string, number | undefined>; }) {
  const differences = [];
  let compared = 0;
  let usedFallback = false;
  // Whatever BOTH sides name. Previously this iterated NVDA's five Elements List types, which silently
  // ignored any type the oracle could speak about but that list cannot -- and the CDP census covers
  // graphics and links too. Comparing the intersection keeps it honest in both directions.
  for (const type of Object.keys(sweep ?? {})) {
    const found = sweep?.[type];
    // DISTINCT NAMES WHEN THE ORACLE HAS THEM, the raw element count only when it does not.
    //
    // The sweep DEDUPES — `collectPhrase` drops an announcement it has already seen — so it produces
    // distinct announcements, while the element count counts elements. Measured 2026-08-29 across 106 real
    // captures: 75% of named elements share a name with another, and every page has at least one
    // duplicate. Comparing those two numbers reported a disagreement on 97% of pages, roughly half of it
    // definitional. This compares like with like; an older capture without `distinct` falls back and is
    // marked as such by `basis`, so a stale comparison cannot pass for a current one.
    const { value: authoritative, fromDistinct } = authoritativeCount(elementsList, type);
    if (typeof authoritative === "number" && !fromDistinct) usedFallback = true;
    // Absent is not a disagreement: a type the dialog could not be read for must not be reported as
    // a mismatch against a sweep that did run. Only two KNOWN numbers that differ are evidence.
    if (typeof found !== "number" || typeof authoritative !== "number") continue;
    compared += 1;
    if (found !== authoritative) {
      differences.push({
        type,
        // NAMED FOR WHAT THEY ARE, and no `kind`. This used to render
        // `kind: found > authoritative ? "phantom" : "truncated"`, which is a VERDICT the worker cannot
        // justify: `sweep` is `structure.links.length`, an ENTRY COUNT, and `authoritative` is a count of
        // distinct NAMES. Those differ in both directions for reasons that are not defects — two links
        // sharing a name are two announcements and one name; one landmark entry can announce several
        // landmarks and some announce none.
        //
        // Measured on 675 fresh protocol-7 captures, worker-side against host-side on the same evidence:
        // the worker agreed 51% of the time and called `link` phantom 191 times, while the host's
        // `sweepCompleteness` — which parses the announcements — was exact on 60 of 60 links. Its 13
        // landmark truncations were REAL: the documented caret rule, where quick navigation cannot reach a
        // landmark containing the caret.
        //
        // The worker has no announcement grammar to do better with. `parseAnnouncement` is TypeScript and
        // this file is plain node on the guest, so the split C1 established is the answer: the WORKER
        // records what it measured, the HOST judges. Rendering a verdict it cannot compute is how a
        // diagnostic comes to be believed.
        sweepEntries: found,
        oracleDistinctNames: authoritative,
      });
    }
  }
  // `compared` is not bookkeeping, it is the difference between "checked and agreed" and "checked
  // nothing". The first version returned agrees:true when every count was unreadable, so a probe that
  // read the wrong control and parsed nothing reported AGREES -- a verification that cannot fail,
  // which is the exact defect this cross-check was built to catch elsewhere.
  // WHICH ORACLE THIS VERDICT RESTS ON. "Compared against distinct names" and "compared against raw
  // element counts" are different claims, and a reader who cannot tell them apart will read a stale
  // capture's disagreement as the same finding as a current one.
  // PER COMPARISON, not per capture. `distinct` being PRESENT does not mean it covered every type
  // compared: the lookup falls back to the raw element count type by type, so one absent entry silently
  // mixes distinct names and element counts inside a verdict labelled "distinct-names". Those two numbers
  // differ by 75% on real pages -- that measurement is the whole reason `distinct` exists -- so a reader
  // told the wrong basis is told the wrong thing about the disagreement in front of them.
  //
  // Not observed: no capture on disk carries `distinct` yet, because it lands with the recapture in
  // flight. Written this way because "the same census builds both, so they cover the same types" is an
  // assumption, and an unverifiable assumption reported as a fact is what `basis` exists to prevent.
  const basis = !elementsList?.distinct ? "element-counts"
    : usedFallback ? "mixed-distinct-names-and-element-counts"
      : "distinct-names";
  // `differsOn`, not `disagreements`, and `sameCounts`, not `agrees`. Both old names read as verdicts on
  // the PAGE; these two numbers differing is usually a fact about how they are counted. `sweepCompleteness`
  // on the host is the verdict, and `capture:explain` already reports that one and prints these as raw.
  return { sameCounts: compared > 0 && differences.length === 0, compared, differsOn: differences, basis };
}

/**
 * WHAT THIS CAPTURE ASKED, recorded beside what it heard — capture-protocol 9.
 *
 * A channel is a bare array, and a bare array cannot say why it is empty. `media` is the only field in the
 * whole capture that gets this right, and it carries a comment saying so: *"`null` means the probe did not
 * run and is NOT the same as an empty array, which means the page declares no media."* Every other channel
 * conflates the two, and the cost is measured — of 6,467 corpus captures, `formChanges` is empty on 4,830
 * and **3,006 of those were never asked**; ten of the 28 model features read only such channels.
 *
 * The capture already KNOWS. `probeForms`/`probeTables`/`probeFocus` decide what runs, and `collectByType`
 * records why every sweep stopped. Both go into `diagnostics`, which is a `FORBIDDEN_INPUT_KEY` — so the
 * capture's own record of its method is classified as debugging output. This lifts it to a first-class
 * sibling, which is a RELOCATION rather than new instrumentation.
 *
 * `exhausted` is the only sound terminus, because it is NVDA's own answer: it says "no next heading" when
 * there are none left. Every other stop — a deadline, a repeated phrase, silence, a stuck focus mode — is
 * the sweep giving up, and a sweep that gave up cannot support "the page has none of these".
 *
 * @param {{stop?: string}|undefined|null} prev  how the backward walk ended
 * @param {{stop?: string}|undefined|null} next  how the forward walk ended
 * @returns {{asked: true, complete: boolean, stop: {prev: string, next: string}}}
 */
export function sweepObservation(prev: { stop?: string; } | undefined | null, next: { stop?: string; } | undefined | null): { asked: true; complete: boolean; stop: { prev: string; next: string; }; } {
  const prevStop = prev?.stop ?? "unknown";
  const nextStop = next?.stop ?? "unknown";
  return {
    asked: true,
    // BOTH directions, because `collectByType` walks backwards then forwards and merges them. One
    // exhausted direction and one that hit a deadline is a HALF-swept page, and reading it as complete is
    // the truncation-as-absence defect this whole field exists to remove.
    complete: prevStop === "exhausted" && nextStop === "exhausted",
    stop: { prev: prevStop, next: nextStop },
  };
}

/**
 * WHERE FOCUS SAT WHEN A SWEEP STARTED, as that sweep's own `observed` record carries it -- #953.
 *
 * The instrument #951's remedy waits on, and nothing else: it changes no behaviour. `scopeAt` is the DOM
 * census `collectByType` already reads at the sweep's start (one read per sweep, no second round trip), and
 * its `focusFrame` names the frame holding focus, or is `null` in the top document.
 *
 * FOUR ANSWERS, and collapsing any two is the defect this project pays for most:
 *   `{ focusInFrame: "<frame>" }`         focus sat inside that frame
 *   `{ focusInFrame: null }`              the page was read, and focus sat in the top document
 *   `{ focusInFrameUnknown: "<why>" }`    the page was read and could not say -- a closed shadow root hides
 *                                         where focus is (worker-judge's review of #963), or the read threw
 *   `{}`                                  nobody could say: the census failed, a worker predating the field,
 *                                         or an answer of no known shape
 *
 * Only an EXPLICIT `null` is "top document": `null` is a claim, and a malformed answer is not evidence for it.
 *
 * NESTED under the sweep's record, never a top-level field: readers that take "every numeric field except
 * these" turn a new top-level number into an element type. And never a number, whatever the page returned --
 * so no reader of any shape can count it.
 *
 * @param {{ focusFrame?: unknown } | null | undefined} scopeAt the census read at the sweep's start
 * @returns {{ focusInFrame?: string | null, focusInFrameUnknown?: string }}
 */
export function focusInFrameOf(scopeAt: { focusFrame?: unknown; } | null | undefined): { focusInFrame?: string | null; focusInFrameUnknown?: string; } {
  if (!scopeAt || typeof scopeAt !== "object" || !("focusFrame" in scopeAt)) return {};
  const frame = scopeAt.focusFrame;
  if (frame === null) return { focusInFrame: null };
  if (typeof frame === "string" && frame.length > 0) return { focusInFrame: frame };
  const why = frame && typeof frame === "object" ? (frame as { cannotSay?: unknown }).cannotSay : undefined;
  return typeof why === "string" && why.length > 0 ? { focusInFrameUnknown: why } : {};
}

/** The sealing modal a reading was held by (A11-819). `inside`: focus was read back inside it as the reading started. */
export type ModalHold = { name: string; inside: boolean };

/**
 * Evidence read while a modal seals the page (A11-819) is not the page's: `exhausted` is true of the dialog at most, so it is
 * never `complete`, and `heldBy` names the modal. `insideModal` only when it started inside. A frame keeps its own `heldBy`.
 */
export function heldInModal<O>(observation: O, modal: ModalHold | null | undefined): O | (O & { insideModal?: string; complete: false; heldBy: string }) {
  if (!modal) return observation;
  const frame = (observation as { heldBy?: string }).heldBy;
  return { ...observation, ...(modal.inside ? { insideModal: modal.name } : {}), complete: false, heldBy: frame ?? modal.name };
}

/** Why a sealed capture did not run a step that presses something (A11-819). One reason for all of them. */
export const sealedModalReason = (modal: string) => `not run: the modal "${modal}" seals the page, and no key or control in it is pressed`;

/**
 * Overwrite what `recordWhatWasAsked` wrote from the flags for each channel a sealed capture was asked for and did not run.
 * A channel nobody asked for keeps its own reason.
 */
export function recordNotRunInModal(observed: Record<string, unknown>, asked: Record<string, boolean>, why: string) {
  for (const [channel, wasAsked] of Object.entries(asked)) if (wasAsked) observed[channel] = notObserved(why);
}

/**
 * SHOULD FOCUS BE RETURNED TO THE TOP DOCUMENT BEFORE THE SWEEPS? -- #972, the remedy #953 measured.
 *
 * #953's half 2 held 6 of 6: on every collapsed capture of #951's page, focus already sat inside the chat
 * widget's frame at the reading taken before the first probe, so quick navigation started in the widget and
 * every sweep type walked it instead of the page. On every healthy capture it was in the top document.
 *
 * RESTORE ONLY WHEN NOTHING OF OURS PUT IT THERE. The reading is the one `runProbeSequence` takes before its
 * FIRST step, and only a first step that is the sweep qualifies: under `probeOrder: focus-first` the Tab walk
 * runs first and may land in a frame itself, and undoing a probe's own focus is not this row -- that path is
 * named as a limit, not handled. A page that deliberately focuses a frame LATER, after a probe acts, is never
 * restored either: the decision is taken once, before any probe.
 *
 * @param {{ focusFrame?: unknown } | null | undefined} state the census read before the first probe
 * @param {string | undefined} firstStep the first probe `runProbeSequence` will run ("sweep" or "focus")
 * @returns {{ restore: true, from: string } | { restore: false, why: string }}
 */
export function focusRestoreDecision(state: { focusFrame?: unknown; } | null | undefined, firstStep: string | undefined): { restore: true; from: string; } | { restore: false; why: string; } {
  if (firstStep !== "sweep") {
    return { restore: false, why: "a probe runs before the sweeps (probeOrder), so where focus is may be its own doing" };
  }
  const { focusInFrame } = focusInFrameOf(state);
  if (typeof focusInFrame === "string") return { restore: true, from: focusInFrame };
  if (focusInFrame === null) return { restore: false, why: "focus is in the top document" };
  return { restore: false, why: "the page could not say where focus is" };
}

/**
 * What the first sweep's own `observed` record says about a restore -- `focusRestored`, #972. `left` is
 * whether focus had left the frame by the time that sweep started, read from the sweep's OWN census
 * (`focusInFrame`), so the restore costs no second read: `true` when it was in the top document, `false`
 * when it was still in a frame, `null` when the sweep could not say.
 *
 * @param {string} from the frame focus was taken out of
 * @param {{ focusInFrame?: string | null } | undefined} firstSweep the first sweep's observed record
 * @returns {{ from: string, left: boolean | null }}
 */
export function focusRestoredRecord(from: string, firstSweep: { focusInFrame?: string | null; } | undefined): { from: string; left: boolean | null; } {
  const now = firstSweep?.focusInFrame;
  return { from, left: now === null ? true : typeof now === "string" ? false : null };
}

/**
 * A SWEEP THAT STARTED INSIDE A FRAME IS NOT THE PAGE'S EVIDENCE -- #972. NVDA's `exhausted` is then true
 * about the frame, so the record is marked incomplete (`complete: false`) and names what held it
 * (`heldBy`). `stop` keeps NVDA's own answer: the directions really did exhaust, inside the frame, and
 * rewriting a stop reason would make the record say something NVDA did not.
 *
 * @template {{ complete?: boolean }} O
 * @param {O} observation the sweep's record, `focusInFrame` already on it
 * @param {{ focusInFrame?: string | null }} focus `focusInFrameOf` at the sweep's start
 * @returns {O | (O & { complete: false, heldBy: string })}
 */
export function heldInFrame<O>(observation: O, focus: { focusInFrame?: string | null; }): O | (O & { complete: false; heldBy: string; }) {
  return typeof focus.focusInFrame === "string" && focus.focusInFrame.length > 0
    ? { ...observation, complete: false, heldBy: focus.focusInFrame }
    : observation;
}

/**
 * A channel nobody asked about. Distinct from `{asked: true}` with nothing found, and that is the point.
 *
 * `why` is required rather than defaulted: "the probe is opt-in and this case did not request it" and "the
 * page had no control to activate" are different facts, and a reader who cannot tell them apart is back
 * where they started.
 *
 * @param {string} why
 */
export function notObserved(why: string) {
  return { asked: false, why };
}

/** An error of OURS that stopped a probe's work (A11-1122): what was being done, and what was thrown. */
export type ProbeFailure = { step: string; message: string };

/**
 * A channel whose probe an error of ours stopped. `failed` is the one thing a consumer reads, so "we could not" is never
 * read as "the page had none". With nothing done it was never asked; with part of the work done it is incomplete.
 */
export function failedObservation<O extends object>(observation: O | undefined, failed: ProbeFailure, done: boolean) {
  return done
    ? { ...observation, asked: true, complete: false, failed }
    : { ...notObserved(`${failed.step} failed: ${failed.message}`), failed };
}

/** What a walk's mark keeps of the direction that ended on an error: how many steps it had taken, and the message. */
export function walkError(outcome: { stop?: string; steps?: number; error?: string } | undefined | null) {
  return outcome?.stop === "error" ? { step: outcome.steps ?? 0, message: outcome.error ?? "no message" } : undefined;
}

/**
 * WHICH probes needing DOM FOCUS were asked for — stated once, as data.
 *
 * Three channels share one precondition and it was written three times: Escape, an arrow and a typed
 * character all measure the DOCUMENT rather than a control unless `probeFocusOrder` has put real focus
 * somewhere first, because a sweep is browse mode and never moves DOM focus. That fact cost the dialog
 * probe three captures to discover, and repeating it per channel is three chances for the fourth one to
 * be added without it.
 *
 * `why` names WHICH precondition was missing, because "nobody asked" and "asked without the probe that
 * makes it meaningful" need opposite fixes and a bare `false` sends you to the wrong one.
 */
const FOCUS_DEPENDENT_PROBES = Object.freeze({
  dialogEscape: {
    flag: "probeDialog",
    ownReason: "probeDialog is opt-in: it presses Escape, which changes state on a page we do not own",
    withoutFocus: "probeDialog was asked WITHOUT probeFocus, and Escape from the browse caret measures the document",
  },
  arrowNavigation: {
    flag: "probeArrows",
    ownReason: "probeArrows is opt-in: it presses keys inside whatever widget focus last landed on",
    withoutFocus: "probeArrows was asked WITHOUT probeFocus, and an arrow in browse mode navigates the DOCUMENT",
  },
  typedFeedback: {
    flag: "probeTyping",
    ownReason: "probeTyping is opt-in: it enters characters into a field, changing the page under measurement",
    withoutFocus: "probeTyping was asked WITHOUT probeFocus, and typing in browse mode sends quick-nav COMMANDS",
  },
  focusContext: {
    flag: "probeFocusContext",
    ownReason: "probeFocusContext is opt-in: it moves focus, and a page that navigates on focus is changed by "
      + "the asking",
    withoutFocus: "probeFocusContext was asked WITHOUT probeFocus, and Tab in browse mode moves the BROWSE "
      + "cursor rather than DOM focus, so nothing would be focused to change context",
  },
});

/**
 * What this capture ASKED about the OPT-IN channels — the half `collectByType` cannot record for itself.
 *
 * The sweeps record their own observation as they run, because only they know how they ended. These are
 * decided by a FLAG rather than by a walk, so they are recorded in one place at the end: a chain of `if`s
 * scattered through the caller is a chance for the next probe to be added without one.
 *
 * `activated` separates the two states the boolean cannot — asked and something happened, asked and the
 * page had nothing to activate. That is what `formProbe: {activated: 0}` on the focus cases turned out to
 * mean: not a failure, but a page with no submit control, which is a fact about the page.
 *
 * **THERE WAS NO GUARD ON THIS, AND A COMMENT SAID THERE WAS.** The call site in `capture-core` named
 * `observation-parity.test.ts`, which tests the corpus-side and rules-side predicates for arrows and
 * Escape and nothing about these flags. A comment naming a guard that guards something else is worse than
 * no comment: it stops the next reader looking, and `formState` was omitted for as long as configured
 * forms have existed. This function lives HERE rather than in `capture-core` so a test can reach it at
 * all — that file imports guidepup, which throws at module load where no screen reader exists.
 *
 * `formState` is NOT a probe flag, and its presence is what tells this function a control was activated
 * while `probeForms` stayed false. Typed as the shape's presence rather than its contents: nothing here
 * reads a field or a value, only whether the caller declared one.
 *
 * @param {{ observed: Record<string, {asked: boolean, why?: string, activated?: number,
 *                                     configured?: boolean}>,
 *           probeForms?: boolean, probeFocus?: boolean,
 *           probeNavigation?: boolean, probeDialog?: boolean, probeArrows?: boolean,
 *           probeTyping?: boolean, probeFocusContext?: boolean, probeFocusReveal?: boolean,
 *           formState?: {state: string, submit: string, fields: unknown[]} | null,
 *           interaction: { formChanges: {control: string, after: string}[] } }} ctx
 */
export function recordWhatWasAsked({ observed, probeForms, probeFocus, formState, interaction, leftOpen, emptyReason, postSubmitLeftOpen, pressNotRun, ...flags }: {
        observed: Record<string, {
            asked: boolean; why?: string; activated?: number;
            configured?: boolean; leftOpen?: string[];
        }>;
        /** `leftOpenBeforeWalk`, only when the sweep ran before the Tab walk; absent says nothing was run first. */
        leftOpen?: string[] | undefined;
        /** Why an empty Tab walk is empty (A11-666); absent when the walk had stops. */
        emptyReason?: string | undefined;
        /** `leftOpenBeforeWalk` when the press step re-read the fields after a submit (A11-808). */
        postSubmitLeftOpen?: string[] | undefined;
        /** Why the press step could offer no field (A11-808); absent when it ran, or had nothing to press. */
        pressNotRun?: string | undefined;
        probeForms?: boolean; probeFocus?: boolean;
        probeNavigation?: boolean; probeDialog?: boolean; probeArrows?: boolean;
        probeTyping?: boolean; probeFocusContext?: boolean; probeFocusReveal?: boolean;
        formState?: { state: string; submit: string; fields: unknown[]; } | null;
        interaction: { formChanges: { control: string; after: string; }[]; unmeasuredPresses?: unknown[] };
    }) {
  recordTheForm({ observed, probeForms, formState, interaction, postSubmitLeftOpen, pressNotRun });
  observed.focusOrder = probeFocus
    // On `observed` and not only the mark: a consumer may not read diagnostics, and this says which page was walked.
    ? { asked: true, ...(leftOpen ? { leftOpen } : {}), ...(emptyReason ? { emptyReason } : {}) }
    : notObserved("probeFocus is opt-in -- ~8s on a ~12s capture -- and this case did not ask");
  for (const [channel, { flag, ownReason, withoutFocus }] of Object.entries(FOCUS_DEPENDENT_PROBES)) {
    const asked = (flags as Record<string, boolean|undefined>)[flag];
    observed[channel] = asked && probeFocus
      ? { asked: true }
      : notObserved(asked ? withoutFocus : ownReason);
  }
  observed.routeChange = flags.probeNavigation
    ? { asked: true }
    // #1392 (ceo, 5655434240): navigation is ON by default in the CLI and the Action, so "opt-in" said the opposite.
    : notObserved("probeNavigation is ON by default and this capture turned it off (`--no-probe-navigation`, or "
      + "the Action's `probe-navigation: false`): it ACTIVATES A LINK and can leave the page under measurement");
}

/**
 * Every press that changed something or happened: the recorded ones, and those the two-signal wait could not measure
 * (A11-1049), which record no change. What followed a press (a reload, a re-read, the site question) follows these too.
 */
export function formPressCount({ formChanges, unmeasuredPresses = [] }: { formChanges: unknown[]; unmeasuredPresses?: unknown[] | undefined }): number {
  return formChanges.length + unmeasuredPresses.length;
}

/** `recordWhatWasAsked`'s two channels about a form: the activations and the re-read after a submit. */
function recordTheForm({ observed, probeForms, formState, interaction, postSubmitLeftOpen, pressNotRun }: {
        observed: Record<string, { asked: boolean; why?: string; activated?: number; configured?: boolean; leftOpen?: string[] }>;
        probeForms: boolean | undefined; formState: object | null | undefined; interaction: { formChanges: unknown[]; unmeasuredPresses?: unknown[] };
        postSubmitLeftOpen: string[] | undefined; pressNotRun: string | undefined;
    }) {
  // A CONFIGURED FORM IS AN ACTIVATION, and this function did not know it.
  //
  // `capture-real-pages` sends `probeForms: false` with a `formState` -- deliberately, and that posture is
  // right: the opportunistic probe presses whatever submit-like control the press step walks past, on a page we
  // do not own, while a `formState` is the page owner's own example recorded in the corpus (ADR 0024). But
  // `probeForms` was the only thing consulted here, so every configured capture recorded *"probeForms is
  // off for this capture, so no control was activated"* about a control it HAD activated, and
  // *"probeForms is off"* about a form it HAD submitted and re-read.
  //
  // That is not a cosmetic wrong `why`. `observed` is what the featurizer crosses `formChanges` and
  // `postSubmitFields` against, and absent or `asked: false` is the "never asked" row -- so the real-page
  // captures carrying the ONLY 3.3.1 and 4.1.3 evidence this corpus has would have been marked as never
  // having looked for it. The field that exists to separate "the page has none" from "we could not ask"
  // said the second about the one capture that did ask.
  //
  // So the question is "was a control activated", not "was the opportunistic probe on". `configured` is
  // reported so a reader can tell WHICH probe did the asking without inferring it from the flags.
  const activated = probeForms || Boolean(formState);
  observed.formChanges = activated
    ? { asked: true, activated: interaction.formChanges.length, configured: Boolean(formState) }
    : notObserved("probeForms is off and no formState was configured, so no control was activated");
  // A11-1049: presses that were all unmeasured say nothing about the page, so the channel is not one that was asked.
  if (activated && interaction.formChanges.length === 0 && formPressCount(interaction) > 0) {
    observed.formChanges = notObserved(`${formPressCount(interaction)} press(es) not measured: the end of speech was never signalled`);
  }
  observed.postSubmitFields = activated && formPressCount(interaction) > 0
    ? { asked: true, configured: Boolean(formState), ...(postSubmitLeftOpen ? { leftOpen: postSubmitLeftOpen } : {}) }
    : notObserved(activated
      ? (formState
        ? "a formState was configured but activated nothing -- no field matched, or the submit was not "
          + "found -- so there was no submit to re-read after"
        : "probeForms ran and activated nothing, so there was no submit to re-read after")
      : "probeForms is off and no formState was configured");
  // A11-808: `probeForms` asked, and the press step never got to ask the page.
  if (probeForms && pressNotRun) {
    observed.formChanges = notObserved(pressNotRun);
    observed.postSubmitFields = notObserved(pressNotRun);
  }
}

// CLOSING WHAT THE DISCLOSURE PROBE OPENED — A11-589. The sweep pressed "Apply filters, button, collapsed" on
// caselaw.nationalarchives.gov.uk, left the panel open, and the Tab walk that followed was of a page no visitor was
// shown. So the control is pressed once more, and what could not be shown closed is named.

// The LAST state word: NVDA says states after the name, and a name can carry one of its own.
function announcedState(phrase: string) {
  return String(phrase ?? "").match(/\b(?:expanded|collapsed)\b/gi)?.at(-1)?.toLowerCase() ?? null;
}

const announcedParts = (phrase: string) => String(phrase ?? "").split(",").map((part) => part.trim());

// The ROLE, as its own comma-separated part of the announcement, never a word inside a name.
const isButtonRole = (part: string) => /^(?:(?:menu|toggle|split) )?button$/i.test(part);

function announcesButton(phrase: string) {
  return announcedParts(phrase).some(isButtonRole);
}

/**
 * Does the focus read name the control that was pressed? The read says the name just before the role; the sweep's
 * phrase may carry a container before the name, or say the name last ("button, collapsed, Support").
 */
function namesControl(control: string, read: string) {
  const parts = announcedParts(read);
  const name = parts[parts.findIndex(isButtonRole) - 1];
  return Boolean(name) && announcedParts(control).includes(name);
}

/**
 * May the disclosure probe press again? Only a button, and only while focus reports an EXPANDED button.
 *
 * `after` is whatever holds focus (#812), and the second press is an Enter: on an expanded combo box focus had
 * moved into, it would submit a form or take a suggestion on a page we do not own. A changed NAME is allowed,
 * because "Apply filters" becomes "Hide filters" once open.
 */
export function mayPressToClose(control: string, after: string) {
  return announcesButton(control) && announcesButton(after) && announcedState(after) === "expanded";
}

/**
 * What the second press achieved, as `stateChanges[].restored`: `true` when focus then reports THE PRESSED CONTROL,
 * collapsed; `false` when it does not or the press threw. (`null`, no press tried, is the caller's.)
 *
 * The name is required because opening can move focus onto an already-expanded button inside the panel: the second
 * press closes that one, it reads "collapsed", and the panel is still open. "Apply filters" reads "Hide filters"
 * while open and its own name again once closed.
 */
export function disclosureRestore({ control, reread = "", error }: { control: string; reread?: string; error?: string }) {
  if (error !== undefined) return { restored: false, restoreError: error };
  return { restored: announcedState(reread) === "collapsed" && namesControl(control, reread) };
}

// OPENING WHAT A FORMS CONFIG NAMED, before its fields are filled — A11-639. A configured capture presses nothing
// in the sweep (A11-596), so a field behind a closed disclosure is reached only when the page's owner names the
// control that shows it (`open:`), as they name `submit:`.

/**
 * May the named control be pressed? Only a button, because a link navigates, and not one that reads expanded (or,
 * as a toggle button, pressed), because a second press closes it. A button that announces no state is still the
 * one the owner asked for.
 */
export function openVerdict(announced: string): "press" | "already-open" | "not-a-button" {
  if (!announcesButton(announced)) return "not-a-button";
  const isOn = announcedState(announced) === "expanded" || announcedParts(announced).some((part) => /^pressed$/i.test(part));
  return isOn ? "already-open" : "press";
}

export function namesButton(announced: string, name: string) {
  return announcesButton(announced) && matchesFieldName(announced, name);
}

/**
 * Is this the button `open:` named, met again by the walks that look for the fields and the submit? It can share
 * its name with either ("Search" shows a "Search" box), and binding it would type into it, or press it shut. Told
 * apart by the state it announces: a field is not a button, and a submit button carries no such state.
 */
export function isTheOpener(announced: string, open: string | undefined) {
  if (!open || !namesButton(announced, open)) return false;
  return announcedState(announced) !== null || announcedParts(announced).some((part) => /^(?:not )?pressed$/i.test(part));
}

/**
 * What became of the config's `open:`, as `interaction.formFill.open` and on the capture's marks. The host reads
 * it, so it is wire shape. `state` is read after the press, and `null` when focus moved off the control or
 * nothing was pressed. `pressed` is false when the press itself threw, and `why` then says what threw.
 */
export type OpenRecord = {
  control: string;
  found: boolean;
  pressed: boolean;
  state: "expanded" | "collapsed" | null;
  why: string | null;
};

/** The record of a control that was not pressed. */
export function notPressed({ control, found, why }: { control: string; found: boolean; why: string }): OpenRecord {
  return { control, found, pressed: false, state: null, why };
}

/**
 * The record of a press. `after` is the focus read, and opening often moves focus into the panel, so its state is
 * the control's only when it names the control. The config's casing need not be NVDA's, as `submit:` need not.
 */
export function openRecord({ control, pressed = true, after = "", error }: {
  control: string; pressed?: boolean; after?: string; error?: string;
}): OpenRecord {
  if (error !== undefined) return { control, found: true, pressed, state: null, why: `press failed: ${error}` };
  const named = namesControl(normalise(control), normalise(after));
  const state = named ? announcedState(after) as OpenRecord["state"] : null;
  const why = state === "collapsed" ? "pressed, and it still reads collapsed" : null;
  return { control, found: true, pressed, state, why };
}

// The list a sweep says it entered, which `dedupeKey` keeps: one button is "Platform, button, collapsed" from one
// direction and "list, with 6 items, Platform, button, collapsed" from the other.
const outsideItsList = (phrase: string) => dedupeKey(phrase).replace(/^.*?\blist, with \d+ items?, /i, "");

/**
 * Has this disclosure already been opened and closed? Left open, its second announcement read "expanded" and was not
 * probed; closed again it reads "collapsed", and would be recorded and pressed twice over.
 */
export function alreadyClosedAgain(stateChanges: { control: string; restored?: boolean | null }[], phrase: string) {
  return stateChanges.some(({ control, restored }) =>
    restored === true && (outsideItsList(control) === dedupeKey(phrase) || outsideItsList(phrase) === dedupeKey(control)));
}

// Case matters here: NVDA says a role in lower case, and a menu item NAMED "Edit" is not an edit.
const isFocusOnlyRole = (part: string) => /^(?:combo box|edit|tree view item)$/.test(part);

// Roles NVDA clicks. Beside one of these, "edit" is a word of the name: "View, edit, or cancel, menu item".
const isClickedRole = (part: string) =>
  isButtonRole(part) || /^(?:(?:radio |check )?menu item|(?:(?:visited|same page) )*link|tab|check box|radio button)$/.test(part);

/**
 * Is this a control that NVDA's Enter only focuses? `_activatePosition` (NVDA 2026.1.1, `source/browseMode.py`) calls
 * `setFocus` and no `doAction` for an editable object and for a role in `ALWAYS_SWITCH_TO_PASS_THROUGH_ROLES`. Only three
 * roles of that set are matched. `list` and `tree view` are in it too, but are also spoken as containers before a control:
 * "list, with 6 items, Platform, button" is a button that was clicked. A read-only tree view item is clicked as well.
 */
export function enterOnlyFocuses(control: string) {
  const parts = announcedParts(control);
  const readOnlyTreeItem = parts.includes("tree view item") && parts.includes("read only");
  return parts.some(isFocusOnlyRole) && !parts.some(isClickedRole) && !readOnlyTreeItem;
}

// What a focus read says of a control beyond what the sweep heard of it.
const ADDED_BY_FOCUS = ["focused", "selected", "blank"];

/**
 * Does the focus read show that control, collapsed? It has to: NVDA CLICKS a combo box it cannot focus
 * (`shouldPassThrough`), and focus then stays on something else, perhaps another combo box. So the read may say nothing
 * the sweep did not hear, and a read with no name is only an unnamed control's.
 */
function readsUnopened(control: string, read: string) {
  const heard = announcedParts(control);
  const said = announcedParts(read);
  const role = heard.find(isFocusOnlyRole) ?? "";
  const unnamed = (parts: string[]) => parts.slice(0, parts.indexOf(role)).every((part) => part === "clickable");
  return said.includes(role) && said.includes("collapsed")
    && said.every((part) => heard.includes(part) || ADDED_BY_FOCUS.includes(part))
    && (!unnamed(said) || unnamed(heard));
}

const pressOnlyFocused = (control: string, read: string) => enterOnlyFocuses(control) && readsUnopened(control, read);

/**
 * Every disclosure not SHOWN to be closed again when the Tab walk starts. A superset of what is open: a control
 * whose state never changed, or whose read failed, is listed because nothing proved it closed. Left out too, though
 * never pressed again: a control that Enter only focuses and that focus then read collapsed (A11-601). Nothing was
 * opened there, and one combo box in this list sets aside all of a page's Tab stops.
 */
export function leftOpenBeforeWalk(stateChanges: { control: string; after?: string | null; restored?: boolean | null }[]) {
  return stateChanges
    .filter(({ control, after, restored }) => restored !== true && !pressOnlyFocused(control, after ?? ""))
    .map((change) => change.control);
}

/**
 * Controls whose activation TOGGLES STATE and cannot navigate — see rule 5 and `SECURITY.md`.
 *
 * `radio button` is matched before the plain-button test on purpose: NVDA announces a radio as
 * "radio button", so whichever pattern reads it first decides what it is.
 *
 * `check box` is NVDA's spelling, two words. Written from real announcements rather than from the HTML
 * element name -- `announcement.ts` exists because seven partial regexes each guessed at NVDA's grammar,
 * and `checkbox` matches nothing it says.
 */
const TOGGLE_RE = /\b(check box|radio button)\b/i;

/**
 * A control announced INSIDE embedded content (#1363): NVDA's `frame` for an iframe and `embedded object` for
 * `<embed>`/`<object>`, each as a ROLE between commas -- so "Video, frame, clickable" is refused and a button
 * named "Frame size" is not.
 */
const EMBEDDED_CONTENT_ROLE_RE = /(?:^|,\s*)(?:frame|embedded object)\s*(?:,|$)/i;

/**
 * Chromium's own words for an activation that opened a window or tab (#1363). The worker's copy of
 * `@a11ign/evidence`'s `announcesANewWindow`: nothing under this package's `src/*.mjs` imports the built
 * evidence package at capture time, so `off-origin-activation.test.ts` pins the two copies to the same answers.
 */
const NEW_WINDOW_RE = /\bopening new (window|tab)\b/i;

/**
 * Did the browser leave the page's site? `true` only when BOTH URLs parse and their ORIGINS differ. A URL the
 * browser could not report, or one that does not parse, is "we could not ask" -- never "it left".
 *
 * @param {string | null | undefined} from @param {string | null | undefined} now
 */
export function leftTheOrigin(from: string | null | undefined, now: string | null | undefined) {
  if (!from || !now || !URL.canParse(String(from)) || !URL.canParse(String(now))) return false;
  return new URL(String(from)).origin !== new URL(String(now)).origin;
}

/**
 * WHETHER AN ACTIVATION TOOK THE BROWSER OFF THE PAGE'S SITE (#1363), and the record the capture carries when
 * it did. Either signal is enough. The browser's URL now has another origin; or the activation's own
 * announcement says a window or tab opened -- rehearsal 2's "Opening new window" replaced the tab, and a new
 * tab opened BESIDE the page leaves the page target's URL exactly where it was.
 *
 * @param {{ control: string, kind: string | null, after: string | null | undefined, from: string | null,
 *           now: string | null, phase: "sweep" | "focus" | "configuredForm" | "routeChange" }} activation
 * @returns {{ control: string, kind: string | null, phase: string, from: string, to: string | null,
 *             evidence: string } | null}
 */
export function activationLeftTheSite({ control, kind, after, from, now, phase }: {
        control: string; kind: string | null; after: string | null | undefined; from: string | null;
        now: string | null; phase: "sweep" | "focus" | "press" | "configuredForm" | "routeChange";
    }): {
    control: string; kind: string | null; phase: string; from: string; to: string | null;
    evidence: string;
} | null {
  const moved = leftTheOrigin(from, now);
  const opened = NEW_WINDOW_RE.test(String(after ?? ""));
  if (!moved && !opened) return null;
  return {
    control, kind, phase, from: String(from ?? ""), to: moved ? String(now) : null,
    evidence: moved ? `the browser's URL became ${now}` : String(after),
  };
}

/**
 * Is everything heard so far the CONTROL's own state rather than the PAGE's answer?
 *
 * NVDA speaks "checked" for a checkbox and "expanded" for a disclosure whatever the page does, so those
 * phrases are the screen reader describing the control, not the page responding to it.
 * `signal-predicates.mjs` makes the same distinction on the reading side in `pageResponseTo`; this is the
 * capture side. No test pins the two word lists equal (#1467 found the `toggle-state-parity.test.ts` this
 * comment named does not exist).
 *
 * Empty counts as "only state", because a page that has said nothing has certainly not answered yet.
 */
export const CONTROL_OWN_STATE = /^(?:not\s+)?(?:checked|pressed|selected|expanded|collapsed)$/i;

/** @param {unknown[]} phrases */
export function onlyControlState(phrases: unknown[]) {
  return phrases.every((phrase) => {
    const text = String(phrase ?? "").trim();
    return text === "" || CONTROL_OWN_STATE.test(text);
  });
}

/** @param {unknown} text @returns {string[]} its comma-separated parts, trimmed and lowercased */
const partsOf = (text: unknown): string[] => String(text ?? "").split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);

/**
 * A container announced on its own, with nothing inside it: "search landmark", "region", "main". Read with
 * `CONTAINER_PREFIX`, so the container vocabulary stays the one copy this file already keeps.
 * @param {string} part
 */
const isBareContainer = (part: string) => `${part}, `.replace(CONTAINER_PREFIX, "") === "";

/**
 * #1467: WHAT THE PAGE SAID after an activation, with the pressed control's own re-announcement left out.
 *
 * A press that does not navigate often makes NVDA re-announce the focused control, and it speaks that as
 * separate phrases: rehearsal 4's transcript holds "search landmark, Search:, …" and "button, graphic, Submit
 * Search" for one search form. `waitForAnnouncement` takes the first phrase after the press as "something was
 * said", so the delta caught a different piece of the control on two identical captures, "search landmark" in
 * one and "button" in the other, and `after` is compared evidence.
 *
 * A phrase is the control's own only when EVERY part of it is either a part of the control's own announcement
 * or a bare container. One part the control did not say keeps the whole phrase, so "search landmark, 3 results
 * found" is page speech. What this cannot tell apart: a page whose entire reply is one word that is also a part
 * of the control ("Search" after pressing "Search, button"), or a bare landmark the page moved focus into.
 * Both are left out, and read as a page that said nothing identifiable.
 *
 * STATE words are never left out, even when the control announced one. `waitPastControlState` already treats
 * a state-only delta as "the page has not answered yet", and a toggle's recorded "checked" is what the reading
 * side's `pageResponseTo` separates. Leaving it out here would change a toggle's evidence, which is not this.
 *
 * @param {string} control the phrase NVDA announced for the control before it was pressed
 * @param {readonly unknown[]} phrases every phrase heard after the press, in order
 * @returns {string} the page's phrases, trimmed and joined with " | ", or "" when none was the page's
 */
export function pageSpeechAfter(control: string, phrases: readonly unknown[]): string {
  const own = new Set(partsOf(control).filter((part) => !CONTROL_OWN_STATE.test(part)));
  const isControlsOwn = (phrase: string) => partsOf(phrase)
    .every((part) => own.has(part) || isBareContainer(part));
  return phrases
    .map((phrase) => String(phrase ?? "").trim())
    .filter((phrase) => phrase !== "" && !isControlsOwn(phrase))
    .join(" | ");
}

/**
 * NVDA's placeholder for a document whose accessible name has not resolved yet, on a submit that
 * navigated (#1105). Every sighting so far — the arm-2 repeat, the acceptance pair, and the 11/32
 * bounded rate the follow-up round measured across all four named populations — recorded this bare
 * word, never `"unknown, document"` or any other phrasing, so that is the literal this matches, plus
 * the role suffix as a defensive superset rather than an observed shape.
 *
 * This is NOT a page that has no title: 7 of 8 same-page repeats in the `claim` population, and every
 * repeat of `order`, read the real title. It is a race between the activation delta being read and the
 * new document's title becoming available — `activateAndCaptureDelta` reads it too early on some
 * fraction of submits and gets NVDA's own "I don't know yet" rather than an answer.
 */
export const UNRESOLVED_DOCUMENT_TITLE = /^unknown(?:,\s*document)?$/i;

/** @param {string} after */
export function isUnresolvedDocumentTitle(after: string) {
  return UNRESOLVED_DOCUMENT_TITLE.test(String(after ?? "").trim());
}

/**
 * Mark every channel the capture did not run BECAUSE it stopped at the excursion (#1363), so `observed` says
 * why rather than reading as "asked, and found nothing". Overrides whatever `recordWhatWasAsked` wrote from the
 * flags: a flag says what was requested, and this says what never ran. The wording is `@a11ign/evidence`'s
 * `leftSiteReason`, pinned by the same parity test.
 *
 * @param {Record<string, unknown>} observed @param {{ control: string }} leftSite @param {readonly string[]} notRun
 */
export function markLeftSite(observed: Record<string, unknown>, leftSite: { control: string; }, notRun: readonly string[]) {
  for (const channel of notRun) observed[channel] = notObserved(`left the site at "${leftSite.control}"`);
}

/** Every sweep a capture runs, keyed as `observed` records them. */
export const SWEPT_CHANNELS: readonly string[] = Object.freeze(["headings", "landmarks", "formFields", "graphics", "links", "lists", "frames",
  "tableCells"]);

/**
 * The channels a SKIPPED step would have filled (#1363).
 *
 * THE FOCUS PASS FILLS MORE THAN IT IS ASKED FOR (#1575). This list used to be `focusOrder` plus
 * `FOCUS_DEPENDENT_PROBES`, "exactly the set `recordWhatWasAsked` writes" -- but that set is the OPT-IN probes, the
 * channels a flag decides. The focus pass also fills `focusReveal` (1.4.13's reveal walk) and `focusEvents` (2.4.7's
 * F55 detector) without being asked for either, so a live excursion that skipped the pass recorded neither as not
 * run, and `observed` read as though those two had never been in question.
 *
 * The list is therefore the focus STEP's channels, not the flags': `@a11ign/evidence`'s `FOCUS_STEP` in
 * `left-site.ts`, which this package cannot import. `off-origin-activation.test.ts` pins the two equal, read as text.
 * @type {Record<string, readonly string[]>}
 */
const CHANNELS_OF_A_SKIPPED_STEP: Record<string, readonly string[]> = Object.freeze({
  focus: ["focusOrder", "focusReveal", "focusEvents", ...Object.keys(FOCUS_DEPENDENT_PROBES)],
  postSubmit: ["postSubmitFields"],
  routeChange: ["routeChange"],
});

/**
 * WHICH CHANNELS NEVER RAN because the capture stopped where an activation left the site (#1363): every sweep that
 * left no record of its own, and every channel of a step the sequence skipped.
 *
 * @param {{ observed: Record<string, unknown>, skipped: Iterable<string> }} capture
 * @returns {string[]}
 */
export function notRunAfterLeaving({ observed, skipped }: { observed: Record<string, unknown>; skipped: Iterable<string>; }): string[] {
  const unswept = SWEPT_CHANNELS.filter((channel) => !(channel in observed));
  const ofSkippedSteps = [...skipped].flatMap((step) => CHANNELS_OF_A_SKIPPED_STEP[step] ?? []);
  return [...new Set([...unswept, ...ofSkippedSteps])];
}

/**
 * WHICH probe an announced control earns — the safety gate on what this tool presses.
 *
 * Here rather than in `capture-core` because this is the decision that has to be TESTABLE.
 * `probe-forms` defaults on in the GitHub Action, so "reviewing a page" now means operating controls on
 * it, and the question "could this press *Delete account*?" must have an answer that does not require a
 * Windows VM. `capture-core` imports guidepup, which throws at module load without a screen reader, so
 * nothing there can be unit-tested at all.
 *
 * The rules, in order, and each one is load-bearing:
 *
 * 1. A disclosure is activated UNCONDITIONALLY, with no `probeForms` gate, because expanding something
 *    is side-effect-free — and whether the expanded state is announced at all is 4.1.2.
 * 2. Everything else needs `probeForms`, and must be a button. Activating a link navigates away.
 * 3. A submit-like NAME is activated, because an error nobody hears (3.3.1) only exists after a submit.
 * 4. Any other button only if its name shares a meaningful word with the user's task — so "show only
 *    bags" presses *Bags* and never *Delete account*. Role and state words are excluded from that match,
 *    or every button would match a task containing the word "button".
 * 5. A CHECKBOX or RADIO BUTTON under `probeForms`, with no name test — added 2026-09-01, decided in
 *    `SECURITY.md`. 4.1.3 asks whether a status message is announced, and a live region updated by a
 *    checkbox was structurally unreachable: real filters and consent toggles are checkboxes far more
 *    often than buttons.
 *
 * NO NAME TEST ON RULE 5, AND THAT IS THE DECISION RATHER THAN AN OVERSIGHT. Requiring a task word would
 * reproduce the gap it closes — a filter checkbox is named for the thing it filters, not for the task —
 * and the consent a button's name carries is doing different work there: activating a button IS its
 * purpose, so the name is the only thing standing between a probe and *Delete account*. A checkbox has no
 * such semantics to consent to; toggling it is the archetypal act of using a page.
 *
 * A `<select>`/combo box is DELIBERATELY NOT HERE. The jump-menu idiom sets `location.href` from an
 * `onchange`, so changing a select can navigate — the same reason rule 2 excludes links, and navigation is
 * what separates "we observed the page" from "we left it". `probeNavigation` is separately opt-in for that.
 *
 * @param {string} phrase the control as the screen reader announced it
 * @param {{ probeForms?: boolean, task?: string }} options
 * @returns {"disclosure" | "submit" | "task" | "toggle" | null}
 */
export function probeKindFor(phrase: string, { probeForms, task }: { probeForms?: boolean; task?: string; }): "disclosure" | "submit" | "task" | "toggle" | null {
  // Coerced ONCE. This runs per announced control on every capture, and `taskNamesControl` calls
  // `.toLowerCase()`, so a non-string reaching that far would throw inside a probe — which this pipeline
  // records as the page announcing nothing, and that is a real finding's signature.
  const announced = String(phrase ?? "");
  // #1363: NEVER A CONTROL INSIDE EMBEDDED CONTENT, checked FIRST -- before even a disclosure. Rehearsal 2's
  // task word matched "Web Accessibility Perspectives: Video Captions, region, Video, frame, clickable, ...,
  // button", the W3C's embedded YouTube player, and activating it replaced the tab with youtube.com. A frame's
  // content is another document, usually another site's; this tool examines the page it was given. Matched as
  // a ROLE, between commas, so a button NAMED "Frame size" is still a button.
  if (EMBEDDED_CONTENT_ROLE_RE.test(announced)) return null;
  // A provider's own control takes the page to the provider's login, whatever kind it would be (a11ign#5657). Checked BEFORE the
  // disclosure: a button can carry aria-expanded and still start a redirect, and its announcement does not say which it is.
  if (PROVIDER_NAME.test(announced)) return null;
  if (/\bcollapsed\b/i.test(announced)) return "disclosure";
  if (!probeForms) return null;
  // BEFORE the button test, because NVDA announces a radio as "radio button" -- so `\bbutton\b` matches it
  // and it would otherwise fall through to the submit/task rules and be silently rejected for having no
  // task word. Order is the whole of it: the same string is two roles depending on which pattern reads it
  // first, which is this repo's "one element announced with TWO roles" defect from 2026-08-25.
  if (TOGGLE_RE.test(announced)) return "toggle";
  if (!/\bbutton\b/i.test(announced)) return null;
  if (SUBMIT_RE.test(announced)) return "submit";
  if (taskNamesControl(announced, task ?? "")) return "task";
  return null;
}


/**
 * The budget ladder, and why these four numbers have to live together.
 *
 * A capture nests inside three deadlines: this budget, the worker's hard timeout, and the host's
 * per-capture timeout. They were defined in three files and nobody checked they were ordered — the budget
 * was 120 s inside a 240 s hard timeout, so a capture was cut off less than half way to the limit its own
 * worker tolerated. `budgetLadderIsSound` asserts the ordering, because an inverted ladder does not fail
 * loudly: it silently truncates evidence and the capture still returns 200.
 *
 * MEASURED on the W3C survey page, which is what these values are set from. Startup is NOT charged to the
 * budget (the deadline is taken after NVDA is up), and the read-through completed naturally:
 *
 *   read-through   61 s   89 lines, stopReason `repeatBottom`
 *   heading+landmark 8 s
 *   formField      43 s   16 fields, activating controls
 *   link/list/postSubmit  starved -- all three returned `deadline` having examined nothing
 *
 * `postSubmit` is where 3.3.1 and 4.1.3 evidence lives, so the phases carrying the criteria this tool
 * uniquely covers were the ones that starved. That is an ORDERING accident, not a page problem: the
 * deadline is shared first-come-first-served and the interaction probes run last.
 *
 * Raising the budget is close to free, which is the part that was missed for a long time: a budget is a
 * CEILING, not a cost. A page that finishes in 12 s still takes 12 s. Only pages that need more are
 * affected, and those are exactly the pages currently losing evidence.
 */
export const DEFAULT_BUDGET_MS = 420_000;

/**
 * Time held back from the read-through for everything after it.
 *
 * The deliberate trade: a truncated read-through loses the TAIL of a linear read, which is the evidence
 * most likely to repeat what the head already said, and it reports its own `stopReason`. A starved probe
 * loses 3.3.1 and 4.1.3 entirely, and nothing else in the pipeline can reach them. So when the two compete,
 * the read-through yields.
 */
export const POST_READ_RESERVE_MS = 60_000;

/**
 * Time held back from the structure sweeps for the Tab walk (A11-710). The sweeps used to spend the whole budget
 * (18112's link sweep alone ran to 448 s of 420), so the walk began at 477 s and got no stops at all. 150 stops at the measured
 * p90 pace of about 1.04 s take 156 s. The walk may run past the capture's deadline (`walkLimitAt`), so the reserve need not hold all of that.
 * Like `POST_READ_RESERVE_MS`, the trade is deliberate: a sweep that stops early reports it (`prevStop`/`nextStop`), a walk that
 * never ran records nothing about the page's tab order.
 */
export const FOCUS_WALK_RESERVE_MS = 150_000;

/**
 * Time held back from the structure sweeps for `focusContext` and `focusReveal` (after the Tab walk since A11-1046, between the sweeps
 * and the walk before it) and for the form re-read after a submit. Check B (fj-20261219T012441Z-38fa47) measured the first two at 63 s and 65 s on 18112, after a
 * sweep that ended on its cut-off exactly: the reserve covered the walk but not these, so the walk began at 382 s and ended at 503 s of a
 * 420 s budget (A11-710).
 */
export const PRE_WALK_PROBES_RESERVE_MS = 75_000;

/**
 * The two absolute times the walk's reserve fixes, both read from ONE `now` so they cannot drift apart (A11-724):
 *  - `probesEnd`: where the probes between the sweeps and the walk must stop, the walk's own reserve before the capture's deadline;
 *  - `sweepEnds`: where the structure sweeps must stop, that and the probes' own reserve before it.
 * Like `readThroughDeadline`, each reserve is at most half of what remains, so a small `maxMs` never puts a deadline in the past.
 * The pull request that first did this recomputed the probes' deadline per probe, and its half-remaining fallback then moved with the clock
 * (315 s after a sweep that ended at 210 s, 347 s after a first probe of 65 s) and let two probes eat the walk's reserve.
 *
 * `walkRuns` is whether a Tab walk follows the probes at all; `walkFollowsSweeps` is whether it also follows the sweeps (not under `focus-first`,
 * where the sweeps run last and keep the whole budget).
 */
export function preWalkDeadlines(
  captureDeadline: number,
  { walkRuns, walkFollowsSweeps }: { walkRuns: boolean; walkFollowsSweeps: boolean },
  now: number = Date.now(),
): { sweepEnds: number; probesEnd: number } {
  const remaining = captureDeadline - now;
  if (remaining <= 0) return { sweepEnds: captureDeadline, probesEnd: captureDeadline };
  const half = Math.floor(remaining / 2);
  return {
    sweepEnds: walkRuns && walkFollowsSweeps ? captureDeadline - Math.min(FOCUS_WALK_RESERVE_MS + PRE_WALK_PROBES_RESERVE_MS, half) : captureDeadline,
    probesEnd: walkRuns ? captureDeadline - Math.min(FOCUS_WALK_RESERVE_MS, half) : captureDeadline,
  };
}

/**
 * What the worker abandons a capture at. The default only; `server.ts` keeps its env override. Sized for a full Tab walk that starts late
 * (A11-1071): 50 s of start-up, the 420 s budget, the walk's `FULL_WALK_MS` (225 s) and 25 s to close. A client has to wait longer than this.
 */
export const CAPTURE_HARD_TIMEOUT_DEFAULT_MS = 720_000;

/** A quick-nav jump (next heading/landmark/field). Here, not in `capture-setup.ts`: a held page's bound reads it too. */
export const NAV_TIMEOUT_MS = 6_000;

/**
 * Worst observed time from request to NVDA being ready, which the budget does NOT include but the hard
 * timeout DOES. Measured at 44 s on a cold start that also restarted NVDA once; 50 s is that plus margin.
 */
export const WORST_CASE_STARTUP_MS = 50_000;

/**
 * The capture's budget after a login that waited for a one-time code window (A11-61). The budget starts after the login and the hard
 * timeout before it, so the wait comes out of the budget: a long capture reads less, rather than being abandoned with no result.
 * At least half is left, as `readThroughDeadline` leaves a small budget its read.
 */
export function budgetAfterLoginWait(maxMs: number, waitedMs: number): number {
  return Math.max(maxMs - waitedMs, Math.floor(maxMs / 2));
}

/**
 * When the read-through must stop, leaving the reserve for the phases after it.
 *
 * Scales down rather than going negative: a caller passing a small `maxMs` (the tests do) would otherwise
 * get a deadline in the past and read nothing at all. With little left, the read-through still gets half.
 */
/** @param {number} captureDeadline @param {number} [now] */
export function readThroughDeadline(captureDeadline: number, now: number = Date.now()) {
  const remaining = captureDeadline - now;
  if (remaining <= 0) return captureDeadline;
  const reserve = Math.min(POST_READ_RESERVE_MS, Math.floor(remaining / 2));
  return captureDeadline - reserve;
}

/**
 * THE SHARE OF WHAT REMAINS THAT THE PER-FIELD ACTIVATION MAY SPEND — #677 part 2.
 *
 * `sweepEveryStructuralType` passes `onItem: onFormField` for the `formField` sweep and for no other, and
 * `onFormField` ACTIVATES each control, presses Escape and waits for speech to settle. Measured across
 * three pages: every other sweep type costs 108-210 ms per round trip; `formField` costs 385 ms at 4
 * fields, 1,233 at 18, and **1,478 at 100**. It is third of eight sweeps, and the deadline is shared
 * first-come-first-served, so on a form-heavy page it takes everything and the five sweeps after it never
 * run at all.
 *
 * Measured on `runs/witness/2026-09-09T08-20-19-020Z-www-ikea-com.json`, 471 seconds:
 *
 *     formField  100 found  322280 ms  218 trips   prevStop=deadline nextStop=deadline
 *     graphic      0 found       0 ms    2 trips   deadline
 *     link         0 found       0 ms    2 trips   deadline
 *     list         0 found       0 ms    2 trips   deadline
 *     frame        0 found       0 ms    2 trips   deadline
 *     postSubmit   0 found       0 ms    2 trips   deadline
 *
 * **Two structural types out of eight**, and `postSubmit` is where 3.3.1 and 4.1.3 live — the criteria
 * this tool uniquely covers were the ones that starved, which is the same ordering accident
 * `POST_READ_RESERVE_MS` above was written for, one layer in.
 *
 * ONE NUMBER, NOT TWO. An absolute ceiling beside this share would be a second knob with no second
 * measurement behind it; a share is answerable from the one thing actually known — that five sweeps and a
 * post-submit rescan run after this one and must not be starvable by it. Half was the claim: **the
 * activation may take at most half of what is left when its sweep begins.** On the IKEA capture that
 * stopped the activation at roughly 60 of 100 fields and handed the remaining sweeps ~175 s, where today
 * they get none. A QUARTER IS THE CUT (#1643, Lever A of #5654). On a runner's `survey.html` with
 * `probe-forms` (run `38797684887`) the activation spent 98.2 s of the 187.6 s that half allowed, so half
 * did not bind there; a quarter allows ~94 s, and any share under ~0.26 of what remained (~375 s) binds.
 * What a lower share removes is controls no longer activated, not time that was spent on them, so the
 * recapture reads the time AND how many fields went unactivated. If the fleet measurement says the share
 * is wrong, this is the one number that moves.
 *
 * A BUDGET IS A CEILING, NOT A COST — the sentence `DEFAULT_BUDGET_MS` had to learn. A page whose fields
 * are all activated in 12 s still takes 12 s. Measured as a PRE-CHECK against the 2,178 corpus captures
 * in this checkout (a copy, and its freshness is not this session's to vouch for): the most expensive
 * `formField` sweep cost **12.1 s** and **none** stopped on `deadline`. So this cannot bind on a
 * generated corpus page, and no cached capture's evidence moves — which is the claim a protocol bump
 * would otherwise have to be paid for, and it is `orchestrator`'s to confirm against the authoritative
 * corpus rather than mine to report.
 */
export const ACTIVATION_SHARE_OF_REMAINING = 0.25;

/**
 * When the per-field activation must stop, leaving the rest for the sweeps that follow it.
 *
 * The same shape as `readThroughDeadline` and for the same reason: what runs last is what starves, so the
 * phase that runs first yields a share rather than being trusted to finish. Scales down rather than going
 * negative — with nothing left, this returns the capture deadline and the very next check skips.
 *
 * Returns a DEADLINE rather than a duration, so the caller compares clocks and never accumulates: a
 * spent-time counter would have to be threaded through `collectPhrase` and `sweepInDirection`, and every
 * path that forgot to add to it would silently grant an unlimited budget.
 *
 * No probe calls this since A11-808: the presses run after every reading, so nothing is starved by them. `lab`'s
 * budget-ladder test still imports it.
 *
 * @param {number} captureDeadline @param {number} [now]
 */
export function activationDeadline(captureDeadline: number, now: number = Date.now()) {
  const remaining = captureDeadline - now;
  if (remaining <= 0) return captureDeadline;
  return now + Math.floor(remaining * ACTIVATION_SHARE_OF_REMAINING);
}

/**
 * What the capture RECORDS about its activation budget. The worker records; the host decides.
 *
 * Deliberately NOT an `examined | partial | not-examined` verdict, though that is exactly the vocabulary
 * this feeds: that vocabulary lives in `packages/evidence/src/conformance.ts` (`examinationState`), the
 * worker ships plain `.mjs` with no build step (ADR 0031) and must not import it, and a second spelling
 * here is the fact-stated-twice shape this repo pays most for. So this carries the raw counts and the
 * evidence side derives the state from them — ADR 0021's "captures record, rules decide", applied to a
 * budget.
 *
 * `skipped > 0` is the whole point: it is the difference between "every control was activated and none
 * announced anything" and "we ran out of time and stopped asking", which are the same `formChanges: []`
 * in the evidence and need opposite responses.
 *
 * `allowed`, NOT `activated`, and the distinction is load-bearing. The budget decides whether a field is
 * OFFERED to `operateControl`; `chooseProbe` then decides whether that field gets a probe at all, and
 * declines most of them. Counting these as activations would report 100 activated controls on a page that
 * activated eleven. This mark is about the BUDGET's decisions; what the probe chose is `formProbe`'s and
 * `stateChanges`' business.
 *
 * @param {{ budgetMs: number, spentMs: number, allowed: number, skipped: number }} counts
 */
export function activationBudgetMark({ budgetMs, spentMs, allowed, skipped, notReached = 0, notReachedWhy }: {
  budgetMs: number; spentMs: number; allowed: number; skipped: number; notReached?: number; notReachedWhy?: string | undefined;
}) {
  return {
    budgetMs, spentMs, allowed, skipped,
    // NAMED, not inferred from `skipped > 0` at each reader. A budget that ran out having activated
    // everything there was is not exhausted -- there was simply nothing left to skip.
    exhausted: skipped > 0,
    // The denominator, so a reader never has to add the two and hope they are the whole population.
    fields: allowed + skipped + notReached,
    // A11-1122: never offered at all, so no budget refused them.
    ...(notReached > 0 ? { notReached, notReachedWhy } : {}),
  };
}

/** Is the ladder ordered? Exported so a test can assert it rather than a comment claiming it. */
/**
 * @param {{ budgetMs: number, hardTimeoutMs: number, hostTimeoutMs: number, startupMs: number }} ladder
 */
export function budgetLadderIsSound({ budgetMs, hardTimeoutMs, hostTimeoutMs, startupMs }: { budgetMs: number; hardTimeoutMs: number; hostTimeoutMs: number; startupMs: number; }) {
  return POST_READ_RESERVE_MS < budgetMs
    && budgetMs + startupMs < hardTimeoutMs
    && hardTimeoutMs < hostTimeoutMs;
}

/**
 * The comparable SHAPE of a structural census, or null when there is nothing to compare.
 *
 * Pulled out of `waitForPageToSettle` because it was wrong there and the wrongness was invisible.
 * `structuralCensus()` answers `{ error }` when CDP does not reply -- truthy, so a guard testing only for
 * a missing value let it through, and reading four absent counts off it produced the literal string
 * `"undefined/undefined/undefined/undefined"`. Two failures in a row therefore compared EQUAL, and the
 * settle wait returned "settled" having learnt nothing about the page.
 *
 * That matters more than it looks. This is the only non-speech wait in the capture path, and it exists
 * because speech settles just as happily on a shell as on a rendered page: the Met Office warnings page
 * captured as `"blank"` with a census of heading=0 against forty headings in its published HTML, and
 * produced two WCAG findings against a page that has neither fault. A census that cannot answer skipping
 * the wait puts that back.
 *
 * Null for "no reading", never a string, so a caller comparing consecutive shapes cannot accidentally
 * match two non-answers -- the distinction this repo keeps having to make between an empty result and an
 * absent one.
 *
 * @param {{ heading?: number, link?: number, graphic?: number, landmark?: number, error?: string }
 *         | null | undefined} census
 * @returns {string | null}
 */
export function censusShape(census: { heading?: number; link?: number; graphic?: number; landmark?: number; error?: string; } |
    null | undefined): string | null {
  if (!census || "error" in census) return null;
  return `${census.heading}/${census.link}/${census.graphic}/${census.landmark}`;
}


// --- Page identity, browser error pages, and the focus cycle -------------------------------------
//
// MOVED HERE FROM `capture-core.ts` on 2026-08-30, verbatim including their comments, for the reason
// this file exists: guidepup constructs a ScreenReader at MODULE SCOPE and throws `No available
// supported screen readers` where there is none, so importing `capture-core.ts` AT ALL fails on Linux.
//
// Four test files reached these helpers through it and died with it the moment `main` went green enough
// to run: `browser-error-page`, `focus-order-cycle`, `landed-on-page`, and `file-version-memo` via
// `server.ts`, which imports capture-core too.
//
// THAT IS known-gaps §12 A SECOND TIME. Its fix switched two files from package-name imports to relative
// ones and added `no-win32-imports.test.ts` to keep them that way — but a relative import of
// capture-core is poisoned just the same, and that guard's `isSource` EXCLUDES `.test.ts`, so it could
// never look at the four files that were failing. The remedy reached two of six, and its guard was blind
// to the rest.
//
// `capture-core.ts` imports and re-exports every one of these, so its callers are unchanged.

/** Between reads of the browser's current URL. A poll INTERVAL, not a guess at how long a load takes. */
const LANDED_POLL_MS = 100;
export const LANDED_BUDGET_MS = 30_000;
export const FOCUS_CYCLE_CONFIRM = 3;

const BROWSER_ERROR_TITLE_RE =
  /can.t reach this page|no internet|site can.t be reached|refused to connect|ERR_[A-Z_]+/i;

/**
 * Titles Edge gives its own error pages, which are not the page under test.
 *
 * Deliberately matched on the TITLE rather than on transcript content: the title is one string NVDA
 * reports before anything else, so this fails fast and cannot be confused with a site whose prose
 * happens to mention connectivity. Chromium's error titles are stable and short.
 */
/** Exported so the guard can be shown to FAIL — a check never seen to reject anything is untested. */
export const isBrowserErrorTitle = (title: unknown) => BROWSER_ERROR_TITLE_RE.test(String(title ?? ""));

/**
 * Did the browser open the page we asked for?
 *
 * The one fact that settles it, and `currentPageUrl` has been imported into this file all along to
 * answer a different question. Measured 2026-08-25: a fixture capture came back with 173 transcript
 * lines containing `"Back to Bing search"` and the title `"localhost - Search - Profile 1 - Microsoft
 * Edge"`. Edge had treated the address as a SEARCH QUERY and gone to Bing — which is a real page with a
 * real title, so every readiness check passed and it was recorded as evidence about the fixture.
 *
 * That is the THIRD distinct way one afternoon produced a capture of the wrong page, after a dead port
 * and a host the worker could not reach. The first two are caught by the error-page title guard; this
 * one cannot be, because Bing is not an error. Comparing the URL catches all three and anything else of
 * the same shape, which is why it belongs here rather than beside either specific fix.
 *
 * Compared on ORIGIN AND PATH only. A site may legitimately add a query string, a fragment or a
 * trailing slash, and failing a capture for that would be a guard that cries wolf — while a redirect to
 * a different host or path is exactly what this must catch. A capture whose URL cannot be read at all
 * makes no claim: `currentPageUrl` returns null when CDP is unreachable, which is a separate fault
 * already reported elsewhere.
 */
/**
 * Two paths that address the same document.
 *
 * A trailing slash and a `.html` extension are both things a SERVER may add or drop while serving
 * exactly what was asked for. Measured 2026-08-25, and it cost a run: `serve` logs
 * `GET /route-title-stale/bad` for a request to `/bad.html` — it resolves the extension and the browser's
 * URL then ends `/bad`, so a strict comparison rejected two captures that were completely correct. The
 * whole run reported 0/3.
 *
 * That is the guard crying wolf, which is worse than useless: a check that fails on correct input gets
 * switched off, and this one exists to catch three real ways of capturing the wrong page. Normalising
 * here keeps it able to see a redirect to a different host or a different document, which is what it is
 * for, and blind to a rewrite that changes neither.
 */
/** @param {string} a @param {string} b */
export function samePath(a: string, b: string) {
  const normalise = (path: string) => path.replace(/\/$/, "").replace(/\.html?$/i, "").replace(/\/index$/i, "");
  return normalise(a) === normalise(b);
}

/** Does what the browser is showing address the same document we asked for? PURE. */
/** @param {string} actual @param {string} url */
export function addressesSamePage(actual: string, url: string) {
  let got;
  try {
    got = new URL(actual);
  } catch {
    return null; // not a URL at all: this guard makes no claim
  }
  const want = new URL(url);
  return got.origin === want.origin && samePath(got.pathname, want.pathname);
}

/**
 * Poll until the browser is showing the requested page, or the budget runs out.
 *
 * POLLED, never read once — and the one-shot version cost five captures the day it shipped.
 *
 * `browserReady` means `browserAlive()` returned true, and that only proves **the DevTools port
 * answers**. It is not a claim that the requested URL has loaded. So reading the URL immediately after
 * `openPage` reads whatever document the browser happens to be showing, which after a recycle is the
 * previous one while the new navigation is still in flight.
 *
 * Measured 2026-08-25, from the diagnostics of five failed captures on one worker:
 *
 *     browserClosed  atMs 8153  forced: true
 *     browserReady   atMs 8163
 *     landedOnRequested atMs 8164  ok: false   <- ONE MILLISECOND later
 *
 * Every one followed `browserRecycle after: 25`, and the `actual` URL was a real page the server was
 * serving. Nothing was unreachable; the check simply looked before the navigation landed.
 *
 * This is the defect CLAUDE.md's longest section is about, committed in a new place: *"a condition must
 * be sufficient — `screenReaderResponds()` only proves the Remote port accepts a TCP connection, not
 * that NVDA's virtual buffer is navigable."* `browserAlive()` is that same insufficient condition one
 * subsystem over, and this guard was built on top of it with no poll at all.
 *
 * The budget must exceed the slowest HONEST navigation, because a wrong page is a legitimate finding and
 * a guard that gives up early turns "still loading" into "wrong page" — the same inversion a short sleep
 * once turned into "the page announced nothing". It costs nothing when the page is already right: the
 * first read matches and the loop exits.
 *
 * INJECTABLE, because the entire defect is about WHEN the URL is read and a test that cannot control
 * time cannot see it — the same reasoning as `file-version-memo.test.ts`.
 */
/**
 * @param {string} url
 * @param {{ read: () => Promise<string|null>, budgetMs?: number, pollMs?: number,
 *           now?: () => number, wait?: (ms: number) => Promise<void> }} options
 * @returns {Promise<{ok: boolean, actual: string|null, attempts: number, waitedMs: number}>}
 */
// NO `= {}` DEFAULT: `read` has none either, so an omitted options object gives `read === undefined` and
// the loop below calls it. Every one of the four call sites passes `{ read: ... }`. Same contradiction as
// `refuseUnknownFlags` had -- a default that makes a required argument optional.
export async function landedVerdict(url: string, options: {
        read: () => Promise<string | null>; budgetMs?: number; pollMs?: number;
        now?: () => number; wait?: (ms: number) => Promise<void>;
    }): Promise<{ ok: boolean; actual: string | null; attempts: number; waitedMs: number; }> {
  const {
    read, budgetMs = LANDED_BUDGET_MS, pollMs = LANDED_POLL_MS,
    now = () => Date.now(), wait = sleep,
  } = options;
  const startedAt = now();
  let actual = null;
  let attempts = 0;

  while (now() - startedAt < budgetMs) {
    attempts += 1;
    actual = await read();
    // A null URL is CDP being unreachable, which is a DIFFERENT fault reported elsewhere — but it is also
    // transient right after a launch, so it is retried rather than taken as a verdict.
    if (actual && addressesSamePage(actual, url) === true) {
      return { ok: true, actual, attempts, waitedMs: now() - startedAt };
    }
    await wait(pollMs);
  }
  return { ok: false, actual, attempts, waitedMs: now() - startedAt };
}

/**
 * The decision alone, EXPORTED so it can be shown to refuse.
 *
 * Separated from the CDP call for the reason `failIfScreenReaderIsMute` is: a guard that has never been
 * seen to reject anything is untested, and the integration path needs a Windows guest and a dead port to
 * exercise. This is a pure function of the status, so the three outcomes are provable in milliseconds and
 * the remaining risk is confined to whether `navigationOutcome` reads the right number.
 *
 * @param {string} url
 * @param {{status?: number|null} | null} outcome
 * @returns {string|null} the refusal message, or null to proceed
 */
export function pageServedRefusal(url: string, outcome: { status?: number | null; } | null): string | null {
  // "We could not ask" is not a refusal, and it is not a pass either -- the caller MARKS it. Conflating
  // absence with zero would turn a browser too old to report the status into a permanently broken worker.
  if (!outcome || outcome.status === null || outcome.status === undefined) return null;
  if (outcome.status >= 200 && outcome.status < 300) return null;
  if (outcome.status === 0) {
    return `nothing is serving ${JSON.stringify(url)} — the browser got no HTTP response at all, so what `
      + "it displayed is its own error page, not the site";
  }
  return `the server answered HTTP ${outcome.status} for ${JSON.stringify(url)}, so the document captured `
    + "is an error page rather than the page requested";
}

/** The control a stop announces: its phrase up to the first ", " (name before role and state). */
function controlName(phrase: string): string {
  const cut = phrase.indexOf(", ");
  return cut === -1 ? phrase : phrase.slice(0, cut);
}

/**
 * Have we returned to where we started? See `FOCUS_CYCLE_CONFIRM` for why this is not one comparison.
 *
 * The returning stop may read its STATE differently (crates.io's search field is `... required, parser` on the
 * first lap and `... required, selected parser` on the return), so it must only share the first stop's control
 * name. The `FOCUS_CYCLE_CONFIRM - 1` stops after it must equal stops 1 onwards word for word, which is what
 * keeps `Search, edit` then `Search, button` from reading as a lap (A11-682; the same rule as announcement-emulator's
 * `measure.py` `lap_end`).
 * @param {string[]} stops
 */
export function focusOrderCycled(stops: string[]) {
  if (stops.length < FOCUS_CYCLE_CONFIRM * 2) return false;
  const start = stops.length - FOCUS_CYCLE_CONFIRM;
  if (controlName(stops[start]!) !== controlName(stops[0]!)) return false;
  return stops.slice(start + 1).every((phrase, i) => phrase === stops[i + 1]);
}

/**
 * WHY THE TAB WALK ENDED — #863. Five exits, and the mark could name two of them.
 *
 * `cycled`, `stalled` and `truncated` are three booleans over four loop exits, so two different endings
 * arrive as the same record:
 *
 *   `cycled`    the ring returned to its start -- a COMPLETE observation of the tab ring
 *   `stalled`   the same control announced `TRAP_REPEATS` times -- Tab stopped moving
 *   `silent`    a Tab produced NO announcement, so the walk could not continue
 *   (`deadline` is gone, A11-710: the clock fails the capture, it never ends a recorded walk)
 *   `cap`       `MAX_TAB_STOPS` presses without any of the above
 *
 * **`silent` at zero stops is the one that was unreadable.** All five IKEA captures report
 * `stops: 0, cycled: false, stalled: false, truncated: false` on a page whose own `focusConfinement`
 * mark says `controlsOnPage: 265`. The first Tab after `resetFocusToDocumentStart` announced nothing and
 * the loop broke at `if (!phrase) break`. Nothing on the record separates that from a page with no tab
 * stops at all — the absence of a measurement arriving as the measurement zero, which is #677's rule one
 * probe over.
 *
 * `left-page` (A11-666): focus moved into the browser's own UI, so every page stop was seen -- a complete walk.
 * @param {"cycled"|"stalled"|"silent"|"cap"|"left-page"} stop
 * @param {number} stopCount
 */
export function focusWalkTruncated(stop: "cycled" | "stalled" | "silent" | "cap" | "left-page" | "unanswered", stopCount: number) {
  // DERIVED, so `truncated` cannot drift from the reason it is derived from. Apart from `left-page` (A11-666,
  // always complete), this reproduces the expression it replaces EXACTLY -- `!cycled && repeats < TRAP_REPEATS && stops.length > 0` -- and a
  // test drives both formulas over every combination to pin that. `truncated` deliberately keeps its old
  // meaning: `sweepOutcomes` turns it into the `cantTell` that stops 2.1.2 claiming a pass it did not
  // earn, and narrowing it here would quietly convert those into assertions.
  return stopCount > 0 && stop !== "cycled" && stop !== "stalled" && stop !== "left-page";
}

/**
 * The census roles a reveal can show up in, and the growth between two reads.
 *
 * NAMED ONCE. `focusRevealVerdict` had this list twice in its own body -- once for "did anything appear"
 * and once for "is it still there" -- and `probeFocusReveal` now needs the same question a third time,
 * once per tab stop, to decide whether to keep walking. Three copies of "what counts as revealed" is this
 * repo's most expensive shape, so the fact is stated here and the verdict reads it.
 */
export const REVEALABLE_ROLES = Object.freeze(["formControl", "link", "graphic", "heading", "landmark"]);

/**
 * Which of `REVEALABLE_ROLES` GREW between two censuses, as `[role, delta]` pairs — or `null` when either
 * read is unusable.
 *
 * A FAILED CENSUS IS NOT A READING OF ZERO, AND IT DOES NOT ARRIVE AS `null`. `structuralCensus` returns
 * `{ error }` when the CDP socket did not answer, so the obvious `if (!before)` guard passes the failure
 * straight through, every count reads 0, and a dropped connection becomes "nothing appeared on focus" --
 * which is a conformant page. That is absence read as a value, in the one place where absence IS the
 * question. `null` here is what keeps "we could not look" and "there was nothing" apart.
 *
 * @param {unknown} before
 * @param {unknown} after
 * @returns {Array<[string, number]> | null}
 */
export function censusGrowth(before: unknown, after: unknown): Array<[string, number]> | null {
  const usable = (read: unknown) =>
    (read && typeof read === "object" && !("error" in read))
      ? (read as Record<string, number>)
      : null;
  const [b, a] = [usable(before), usable(after)];
  if (!b || !a) return null;
  return REVEALABLE_ROLES
    .map((key): [string, number] => [key, Number(a[key] ?? 0) - Number(b[key] ?? 0)])
    .filter(([, delta]) => delta > 0);
}

/** How many names a reveal records. A tooltip or disclosure adds a handful; a cap keeps a runaway page bounded. */
const REVEALED_NAMES_CAP = 10;

/**
 * The names present in `after` and not in `before`, as a MULTISET difference -- a second link with a name already
 * on the page is still something that appeared (#1506). `[]` when either read carries no `names`.
 *
 * @param {unknown} before @param {unknown} after
 * @returns {string[]}
 */
export function namesThatAppeared(before: unknown, after: unknown): string[] {
  const namesOf = (read: unknown) => (read && typeof read === "object"
    && Array.isArray((read as { names?: unknown }).names))
    ? ((read as { names: unknown[] }).names).map(String) : null;
  const [b, a] = [namesOf(before), namesOf(after)];
  if (!b || !a) return [];
  const remaining = new Map();
  for (const name of b) remaining.set(name, (remaining.get(name) ?? 0) + 1);
  const appeared = [];
  for (const name of a) {
    const left = remaining.get(name) ?? 0;
    if (left > 0) remaining.set(name, left - 1);
    else appeared.push(name);
  }
  return appeared.slice(0, REVEALED_NAMES_CAP);
}

/**
 * 1.4.13 Content on Hover or Focus — what three censuses and two focus reads MEAN, decided here so the
 * decision is testable without NVDA.
 *
 * THE CRITERION COVERS KEYBOARD FOCUS, WHICH IS WHY THIS EXISTS. It was recorded `out-of-scope` on the
 * reasoning "the screen-reader path never hovers" — true of the HOVER trigger and of the Hoverable bullet,
 * and it settles neither of the other two. Verbatim: *"Where receiving and then removing pointer hover OR
 * KEYBOARD FOCUS triggers additional content to become visible and then hidden"*. We drive keyboard focus.
 *
 * DISMISSABLE is the bullet this decides: *"a mechanism is available to dismiss the additional content
 * WITHOUT MOVING pointer hover or keyboard focus"*. So the observation is three counts and two focus
 * reads — focus a control, see whether content appeared, press Escape, see whether it went, and confirm
 * focus did not move in the process. If focus moved, the dismissal is not the mechanism the criterion asks
 * for and nothing here can claim anything.
 *
 * PERSISTENT is asymmetric and is deliberately NOT decided here. *"Remains visible"* is pixels, so it can
 * never be CONFIRMED from this evidence; content vanishing while the trigger still holds focus is
 * sufficient evidence of FAILURE without being necessary. That asymmetry is reported (`vanished`) and left
 * to the rule layer to weigh, because a probe that silently folds two bullets into one verdict is how a
 * criterion comes to be reported more confidently than its evidence allows.
 *
 * WHY A COUNT AND NOT A DIFF OF NAMES. The census is an AX-tree count, and the thing that appears on focus
 * is usually a tooltip or a disclosure — new nodes, not renamed ones. Comparing counts is what the census
 * can answer honestly; comparing names would need a stable identity the tree does not give us. An
 * unchanged count with changed content reads as `revealed: false`, which is a MISS rather than an
 * invention, and that is the direction this file fails in deliberately.
 *
 * WHEN THE BASELINE WAS NOT THE UNTOUCHED DOCUMENT, NOTHING-APPEARED IS NOT AN ANSWER.
 *
 * `probeFocusContext` runs before this probe and presses Tab, which OPENS a panel that appears on focus.
 * `anchorToTop` then presses Escape. On a CONFORMANT page that Escape closes the panel, so the baseline is
 * clean and the walk re-opens it and measures correctly. On a FAILING page Escape does nothing -- that is
 * the failure under test -- so the panel is still open, the census does not grow, and the old verdict was
 * `revealed: false`, which reads as a conformant page.
 *
 * **The property that makes a page fail 1.4.13 is the property that stopped this probe seeing it**, and
 * both halves of the fixture pair came back clean for opposite reasons. Measured 2026-09-06 on the
 * real-page path, same fleet, minutes apart (issue #76):
 *
 *   good.html   revealed:true  focusHeld:true  dismissed:true     correct
 *   bad.html    revealed:false why:"nothing appeared on focus"    blind
 *
 * So an empty growth is only `false` when the baseline is TRUSTED. Otherwise it is `null` -- "we could not
 * ask" -- which is this file's own rule that an absence and a negative must never share a value.
 *
 * THE GUARD IS DELIBERATELY NARROWER THAN "the baseline was touched", and that is the whole design. A
 * touched baseline that STILL grew has proved itself adequate by growing, so `revealedBy.length > 0` is
 * unaffected and the conformant half keeps reading `dismissed: true`. Refusing on `focusReset.applied`
 * alone would blind the good page too, which trades one silent wrong answer for a louder one.
 *
 * @param {{ before: unknown, control?: unknown, onFocus: unknown, afterEscape: unknown,
 *           focusBefore: string | null, focusAfter: string | null,
 *           baselineUntouched?: boolean }} reads
 */
export function focusRevealVerdict({ before, control, onFocus, afterEscape, focusBefore, focusAfter,
  baselineUntouched = true }: {
        before: unknown; control?: unknown; onFocus: unknown; afterEscape: unknown;
        focusBefore: string | null; focusAfter: string | null;
        baselineUntouched?: boolean;
    }) {
  // A FAILED CENSUS IS NOT A READING OF ZERO, AND IT DOES NOT ARRIVE AS `null`. `structuralCensus` returns
  // `{ error }` when the CDP socket did not answer — so the obvious `if (!before)` guard passes the failure
  // straight through, every count reads 0, and a dropped connection becomes "nothing appeared on focus",
  // which is a conformant page. That is absence read as a value, in the one place where absence IS the
  // question, and `tsc` caught it in the first version of this function rather than a capture run.
  // #1506: FOCUS IS CREDITED ONLY WITH WHAT GREW SINCE THE READ TAKEN IMMEDIATELY BEFORE ITS TAB. Measured from the
  // walk's single `before`, content a late script added while the walk ran was credited to whichever control held
  // focus at that stop. A caller that passes no `control` (every caller before #1506) keeps the single-baseline
  // comparison, and `timeSeparated: false` says the verdict could not tell focus from time.
  const timeSeparated = control !== undefined;
  const revealedBy = censusGrowth(timeSeparated ? control : before, onFocus);
  if (revealedBy === null) return { asked: true, why: "census unavailable", revealed: null };
  if (revealedBy.length === 0 && timeSeparated && (censusGrowth(before, onFocus) ?? []).length > 0) {
    return { asked: true, revealed: false, timeSeparated,
      why: "the census grew before the tab, without a focus change -- content that arrived on its own is not a reveal" };
  }
  if (revealedBy.length === 0) {
    if (!baselineUntouched) {
      return { asked: true, revealed: null,
        why: "a control held focus from an earlier probe, so the baseline was not the untouched document "
          + "-- content already revealed before this probe began cannot appear in its delta" };
    }
    return { asked: true, revealed: false, timeSeparated, why: "nothing appeared on focus" };
  }
  const revealedNames = namesThatAppeared(timeSeparated ? control : before, onFocus);

  // FOCUS MUST NOT HAVE MOVED, or Escape dismissed nothing — it navigated. The criterion's wording is the
  // whole reason this is checked rather than assumed: a mechanism that moves focus is not a mechanism to
  // dismiss "without moving focus".
  const focusHeld = Boolean(focusBefore) && focusBefore === focusAfter;
  const afterGrowth = censusGrowth(before, afterEscape);
  if (afterGrowth === null) {
    return { asked: true, revealed: true, revealedBy, revealedNames, timeSeparated, focusHeld, dismissed: null,
      why: "census unavailable after Escape" };
  }
  const stillThere = afterGrowth.length > 0;
  return {
    asked: true,
    revealed: true,
    revealedBy,
    // #1506: WHAT appeared, by name, so the evidence carries its own proof rather than a count alone. Capped, and
    // absent names (a census from before the tree census carried them) read as an empty list, never as a claim.
    revealedNames,
    timeSeparated,
    focusHeld,
    // `dismissed` answers Dismissable ONLY when focus held. Reported separately from `focusHeld` so a rule
    // can tell "Escape did nothing" from "Escape worked by navigating away", which are different pages.
    dismissed: !stillThere,
    // PERSISTENT's sufficient-failure half, reported and not judged: the content went while the trigger
    // still holds focus and nobody dismissed it.
    vanished: !stillThere && !focusHeld,
  };
}

/**
 * Is the CDP target a focus-event log was read from one this pipeline actually confirmed?
 *
 * The worker-side twin of `censusTargetIsSuspect` (`packages/evidence/src/verify.ts`) — same three lines,
 * same reasoning, kept as TWO copies rather than one shared function because this file runs as plain `.mjs`
 * on the Windows guest and that one is TypeScript compiled to `dist`; `focus-target-suspect-parity.test.ts`
 * is what keeps them from drifting apart instead.
 *
 * `targetMatch === undefined` is a capture from before this field existed at all: it cannot retroactively
 * accuse evidence nobody computed this for, so it reads as NOT suspect — never as "we don't know, so
 * assume the worst", which would silently blind every capture on disk today. `"matched"` is the CDP target
 * whose URL was confirmed against the one this capture asked for, so it is never suspect regardless of how
 * many pages were open.
 *
 * **`"fallback"` is now ALWAYS suspect, regardless of `candidates`** — corrected 2026-09-06, in parity
 * with `censusTargetIsSuspect`'s own correction (see that function for the full reasoning and the
 * measurement). `candidates <= 1` used to read as safe on "exactly one page open makes fallback the only
 * page there ever was" — true only while the one known benign cause (a `.html`/trailing-slash mismatch)
 * was still open; `sameDocument`'s `samePath` normalises that now, so a surviving `fallback` means the
 * SAME single tab navigated to a different real document — exactly what a focus-event log captured from
 * the wrong page would also produce. `"no-expected-url"` is unchanged: no comparison was attempted, so
 * `candidates <= 1` remains the only information available and stays the deciding factor there.
 *
 * @param {{ targetMatch?: string | null | undefined, candidates?: number | undefined }} target
 */
export function focusTargetIsSuspect({ targetMatch, candidates }: { targetMatch?: string | null | undefined; candidates?: number | undefined; }) {
  if (targetMatch === undefined) return false;
  if (targetMatch === "matched") return false;
  if (targetMatch === "fallback") return true;
  return typeof candidates !== "number" || candidates > 1;
}

/**
 * #1918: `formChanges[].submitted` from `installSubmitEventLog`/`collectSubmitEventLog`: `true` when the
 * activation dispatched a `submit` event, `false` when a listener on the right document saw none, and
 * `undefined` (the entry carries no field) when nothing can be said. An absent field must keep meaning
 * "not asked", because every capture before protocol 21 lacks it.
 *
 * "Cannot say" covers a listener that never installed, a count that could not be read (a submit that
 * navigated replaced the document), and a read from a CDP target this capture did not confirm, which is
 * `focusTargetIsSuspect`'s question asked a third time rather than decided afresh.
 *
 * @param {{ installed: boolean, submits: number | null, targetMatch?: string | null, candidates?: number }} log
 * @returns {boolean | undefined}
 */
export function submittedVerdict({ installed, submits, targetMatch, candidates }: { installed: boolean; submits: number | null; targetMatch?: string | null; candidates?: number; }): boolean | undefined {
  if (!installed || typeof submits !== "number") return undefined;
  if (focusTargetIsSuspect({ targetMatch, candidates })) return undefined;
  return submits > 0;
}

/**
 * Which title `probeFocusContext`/`probeTypedFeedback`/`probeRouteChange` should COMPARE — PURE, so it is
 * testable without NVDA. known-gaps.md §44: NVDA's spoken report of the title is the LAST THING NVDA SAID,
 * which on a page whose focus lands in a live region (a search autocomplete, say) is that region's
 * announcement, not the title. `document.title` read over CDP cannot be confused with anything else that
 * spoke, so it is preferred whenever the CDP target it came from is one this capture actually confirmed —
 * REUSING `focusTargetIsSuspect` rather than deciding "is this the right document" a third time, exactly
 * as `focusResetOutcome` above already does for the same question.
 *
 * NVDA's own report is the fallback, not discarded: it is what a screen-reader user actually HEARS, which
 * is this project's whole subject, and it is the only answer available when the document-side read is
 * unconfirmed. `diverged` is reported only when the document read WAS trusted — comparing an unconfirmed
 * document title against what NVDA said proves nothing about either one.
 *
 * @param {{ domTitle: string | null | undefined, spokenTitle: string,
 *           targetMatch?: string | null | undefined, candidates?: number | undefined }} args
 * @returns {{ title: string, source: "document" | "spoken", diverged: boolean }}
 */
export function titleSourceVerdict({ domTitle, spokenTitle, targetMatch, candidates }: {
        domTitle: string | null | undefined; spokenTitle: string;
        targetMatch?: string | null | undefined; candidates?: number | undefined;
    }): { title: string; source: "document" | "spoken"; diverged: boolean; } {
  if (typeof domTitle === "string" && !focusTargetIsSuspect({ targetMatch, candidates })) {
    return { title: domTitle, source: "document", diverged: domTitle !== spokenTitle };
  }
  return { title: spokenTitle, source: "spoken", diverged: false };
}

/**
 * What did `resetFocusToDocumentStart` actually achieve, in words — PURE, so it is testable without NVDA.
 * architecture-audit.md §43: `revealed: false` used to mean either "this page reveals nothing on focus"
 * or "nothing was revealed from wherever a PREVIOUS probe happened to leave focus", and those need
 * opposite responses. This function is what lets `probeFocusReveal`'s mark say which kind of attempt it
 * was, rather than only whether it worked.
 *
 * REUSES `focusTargetIsSuspect` rather than re-deciding "was this evaluated against the right document" a
 * third time — `censusTargetIsSuspect` (packages/evidence/src/verify.ts) and this function's own worker-
 * side twin already answer exactly that question, and a third copy is the fact-stated-twice shape this
 * repo keeps paying for. A reset attempted against a document this pipeline never confirmed cannot be
 * trusted to have blurred the RIGHT page's control, whatever the script itself reports.
 *
 * THREE OUTCOMES, not two: `blurred: true` (a control held focus and was cleared), `blurred: false`
 * (confirmed nothing needed clearing — focus was already at `document.body`), and `blurred: null` (the
 * script did not run at all, e.g. the CDP call itself failed) — collapsing the last two would make "we
 * checked and there was nothing to do" indistinguishable from "we never checked", which is the exact
 * defect this whole file exists to keep out of every OTHER probe.
 *
 * `startMoved` IS ANOTHER SEPARATE FACT: whether the temporary element the script focuses (and removes) at
 * the start of the document moved Chromium's sequential-focus starting point, which decides where the
 * first Tab lands. `false` means the walk may start from wherever an earlier probe left that point;
 * `null` is "not reported" when `applied` is true, and always `null` when `applied` is false (nothing the
 * script reports is trusted then). It never changes `applied`, which `focusRevealVerdict` reads as
 * evidence. That focus also fires `focusin`/`focusout` under the same bracket, so it counts toward
 * `logSuppressed` even when nothing was blurred.
 *
 * `logSuppressed` IS A SEPARATE FACT FROM `blurred`, and the same discipline applies: "we suppressed our
 * own focus-event log entry" and "there was no log to suppress" must not collapse into one reading of
 * `blurred: true`. `known-gaps.md` §42 made the log watch from before this probe ever runs, which means
 * this blur's `focusout` is now real evidence to that log unless bracketed — see
 * `resetFocusToDocumentStart`'s own comment for the F55 risk this closes. A capture with `probeFocus` off
 * never installs the log at all, so `blurred: true, logSuppressed: false` there is the ordinary, safe
 * case ("nothing was watching, so nothing needed suppressing") — never a sign the bracket failed.
 *
 * @param {{ blurred: boolean | null | undefined, logSuppressed?: boolean | undefined,
 *           startMoved?: boolean | null | undefined, targetMatch: string | null | undefined, candidates: number | undefined }} outcome
 *   the return value of `resetFocusToDocumentStart` (browser-session.ts), passed straight through.
 * @returns {{ applied: boolean, logSuppressed: boolean, startMoved: boolean | null, why: string }}
 */
export function focusResetOutcome({ blurred, logSuppressed, startMoved, targetMatch, candidates }: {
        blurred: boolean | null | undefined; logSuppressed?: boolean | undefined;
        startMoved?: boolean | null | undefined;
        targetMatch: string | null | undefined; candidates: number | undefined;
    }): { applied: boolean; logSuppressed: boolean; startMoved: boolean | null; why: string; } {
  if (focusTargetIsSuspect({ targetMatch, candidates })) {
    return {
      applied: false, logSuppressed: false, startMoved: null,
      why: `reset attempted against an unconfirmed document target (targetMatch=${targetMatch ?? "?"}, `
        + `candidates=${candidates ?? "?"})`,
    };
  }
  if (blurred === null || blurred === undefined) {
    return { applied: false, logSuppressed: false, startMoved: null, why: "the reset script did not run" };
  }
  const moved = typeof startMoved === "boolean" ? startMoved : null;
  const focusMoved = blurred || moved === true;
  const suppressed = focusMoved && !!logSuppressed;
  const clauses = [
    blurred ? "a control held focus from an earlier probe and was blurred" : "confirmed nothing held focus already",
  ];
  if (moved === true) clauses.push("a temporary element moved the sequential-focus starting point to the start");
  if (moved === false) clauses.push("the sequential-focus starting point was NOT moved");
  if (focusMoved) {
    clauses.push(suppressed
      ? "the resulting focus events were kept out of the focus-event log"
      : "no focus-event log was installed to suppress");
  }
  return { applied: true, logSuppressed: suppressed, startMoved: moved, why: clauses.join("; ") };
}

/**
 * The most events kept on the capture. Was 50, sized against the only captures measured at the time (17
 * and 27 events, both synthetic). Raised to 300 on 2026-09-06 when a real page
 * (`design-system.service.gov.uk/components/details/`) measured **296** events — at 50 that page's stored
 * log held 17% of what happened and any F55 past event 50 was undetectable, silently: the same shape as
 * `collectByType`'s truncation, which CLAUDE.md already treats as "a sweep that structurally cannot see
 * one element is the same shape as a truncated one". `truncated` below is the honest half: even at 300 a
 * busier page can still overflow, and the field says so rather than letting an overflow read as a clean
 * page. At 300 events an entry (`type`, `id`, `name`, `atMs`) is ~24 KB per capture, ~67 MB across the
 * 2,796-record corpus if every capture carried one -- still under the ~40 MB dataset export already
 * fetched routinely.
 */
const FOCUS_EVENT_LOG_LIMIT = 300;

/**
 * CAPTURE RECORDS, RULES DECIDE — this function computed a VERDICT until 2026-09-06, when a false
 * positive and a false negative on the same night, on the same rule, proved that wrong on both sides.
 *
 * The original version paired `focusin(X)`→`focusout(X)` within a synchronous window and called that F55,
 * AT CAPTURE TIME. Two real captures refuted it in opposite directions:
 *
 * - `keyboard-trap-modal-escape.good` (CONFORMANT, wrongly ACCUSED): a 17-event log held two such pairs --
 *   id 0 ("Full name") held 0ms entering a modal, id 5 ("A") held 0ms as the tab ring wrapped -- and BOTH
 *   landed on a real destination (id 1, "House number") within 0-1ms. F55's own text
 *   (w3.org/WAI/WCAG22/Techniques/failures/F55) is explicit that every example is a destination-less
 *   `.blur()` and the mechanism "removes focus from the content ENTIRELY" — redirecting focus to a
 *   different real control is not this failure, however fast.
 * - `focus-removed-on-receipt-order.bad` (one of this criterion's own NINE POSITIVES, wrongly CLEARED):
 *   the real failure is not a completed pair at all. `id 1 ("Delivery instructions")` appears in its
 *   27-event log ONLY as a `focusout`, twice, with no matching `focusin` ever recorded — the script
 *   intercepts so fast the browser's own focus event never completes before the blur does. A rule keyed
 *   on completed pairs cannot see this: it is not a pair that arrived late, it is one that never formed.
 *   Measured against the exported corpus: the old verdict caught 0 of 9 positives while firing on 10
 *   conformant records.
 *
 * Both facts a decision needs — whether a receipt ever completed, and where focus went immediately after
 * — live in the RAW SEQUENCE, and a threshold-based verdict baked in here meant the next wrong call cost a
 * recapture rather than a rule change, against this project's own division: captures record, rules decide
 * (ADR 0021). So this function no longer judges anything. It reports the log itself, bounded, so
 * `addFocusEventFindings` (`rules.ts`) can walk it and decide both the orphaned-`focusout` shape and the
 * redirect-destination shape from the same evidence. The arithmetic for the bound: an event is
 * `{type, id, name, atMs}`, the cap is `FOCUS_EVENT_LOG_LIMIT`, so this is under 4 KB per capture at the
 * cap and real captures measured so far (17, 27 events) are far under it.
 *
 * THE SEAM THIS CLOSED, 2026-09-06 (unaffected by the shape change above): `choosePageTarget` picking the
 * wrong CDP target — the Cookiebot-iframe shape `censusTargetIsSuspect` (`packages/evidence/src/verify.ts`)
 * exists for — reaches this detector through the identical `pageTarget()` machinery the census reads.
 * `focusTargetIsSuspect` below is the WORKER-SIDE TWIN of `censusTargetIsSuspect`, kept as two copies
 * because this file is plain `.mjs` on the Windows guest and that one is TypeScript compiled to `dist`;
 * `focus-target-suspect-parity.test.ts` pins them equal instead.
 *
 * @param {{ events: {type: string, id: number, name: string, atMs: number}[] | null | undefined,
 *           error?: string | undefined, targetMatch?: string | null | undefined,
 *           candidates?: number | undefined }} log
 */
export function focusEventVerdict({ events, error, targetMatch, candidates }: {
        events: { type: string; id: number; name: string; atMs: number; }[] | null | undefined;
        error?: string | undefined; targetMatch?: string | null | undefined;
        candidates?: number | undefined;
    }) {
  if (!Array.isArray(events)) {
    return { asked: true, checked: false, why: error || "no event log", log: null };
  }
  if (focusTargetIsSuspect({ targetMatch, candidates })) {
    // "Cannot say", never "no findings" -- identical to the no-log branch above, and for the same reason:
    // a reading computed from the wrong document is not evidence about the right one. `mapping: "secondary"`
    // in `rules.ts` already means a referral rather than an assertion, but a wrong referral is still wrong.
    return {
      asked: true, checked: false,
      why: `focus-event log target unconfirmed (targetMatch=${targetMatch}, candidates=${candidates})`,
      log: null,
    };
  }
  // `truncated` is the honest half of raising the cap rather than trusting it: a busier page than any
  // measured so far must say it overflowed, not read as a clean one. `addFocusEventFindings` still reports
  // any F55 it finds within the visible slice -- a real finding in the part that DID arrive is still real
  // -- but a caller reading the ABSENCE of a finding on a truncated log knows not to bank that absence.
  return {
    asked: true, checked: true, events: events.length,
    log: events.slice(0, FOCUS_EVENT_LOG_LIMIT),
    truncated: events.length > FOCUS_EVENT_LOG_LIMIT,
  };
}

/**
 * Should the focus-event listener install NOW, before anything else touches the page — rather than
 * later, immediately before `probeFocusOrder` walks the tab order, which is where it installed until
 * `known-gaps.md` §42.
 *
 * THE DEFECT THIS CLOSES: the listener used to attach right before `probeFocusOrder`, which runs AFTER
 * the sweep, `probeFocusContext` and `probeFocusReveal` — every one of which can move real DOM focus
 * before the listener ever existed to see it (a sweep activating a control under `probeForms`;
 * `probeFocusContext`/`probeFocusReveal` each walking the tab order themselves, per their own comments in
 * `capture-probes.ts`'s `runFocus`). `probeFocusOrder`'s own `anchorToTop()` then blurs whatever was left
 * focused, and that blur is the log's first event — a `focusout` with no matching `focusin`, byte-for-byte
 * the F55 signature and nothing of the kind. Measured on the real-page corpus: 37 of 37 conformant pages
 * carried exactly this shape at `log[0]` (`not-working.md` §22). `rules.ts`'s `focusLossEvidence` excluded
 * `log[0]` as a trade rather than fixing the cause; this is the fix, and the exclusion comes out with it.
 *
 * THE PREDICATE, not just the call site, because installing unconditionally would attach a page-level
 * listener — and pay a CDP round trip — on every capture, including the majority that never ask for
 * `probeFocus` at all and so can never reach a step that would have needed it. `PROBE_FLAGS` above already
 * treats `probeFocus` as the gate for the whole focus-evidence family; this reads the identical flag for
 * the identical reason, not a new judgement about when focus evidence matters.
 *
 * @param {{ probeFocus?: boolean } | null | undefined} opts
 */
export function shouldInstallFocusEventListenerEarly(opts: { probeFocus?: boolean; } | null | undefined) {
  return Boolean(opts?.probeFocus);
}

/**
 * The plain boolean probe flags the worker's request boundary accepts.
 *
 * LIVES HERE, NOT IN `server.ts`, so a test can READ it. `probe-chain.test.ts` used to regex that file
 * for `^    probeX:` lines inside `captureOptions`; extracting those flags into a list on 2026-09-05 --
 * to get the function back under the complexity gate -- reduced the scan to one match, and the suite's own
 * message named the diagnosis: "the scan is broken, not the code clean". A test deriving its expectations
 * from source TEXT is this repo's anti-pattern, and importing `server.ts` to fix it would start an HTTP
 * server. This module is pure and already exported.
 *
 * NAMED rather than forwarded by prefix, and that is deliberate at THIS hop specifically: it is the
 * REQUEST BOUNDARY, so an unknown `probe*` key arriving over the wire must not become an option the
 * capture acts on. The prefix-forwarding rule applies to the hops between our own code, not to input.
 *
 * `probeOrder` is absent because it is a NAME ("focus-first"), not a boolean.
 */
export const PROBE_FLAGS = Object.freeze([
  "probeForms",
  "probeFocus",
  "probeTables",
  // Activates the first link and asks NVDA for the page title before and after. 2.4.2's single-page-app
  // failure, where the route changes and the title does not.
  "probeNavigation",
  // Cross-check against NVDA's own Elements List totals. Opens a modal dialog on the guest, so it is
  // never on by default.
  "probeElementsList",
  // Presses arrows inside whatever widget the focus probe landed on. Meaningless without `probeFocus`,
  // because browse mode owns the arrows and one pressed there navigates the DOCUMENT.
  "probeArrows",
  // TYPES into the focused field, which changes the page under measurement.
  "probeTyping",
  "probeFocusContext",
  "probeDialog",
  "probeFocusReveal",
]);

/**
 * Where a navigation WE INITIATED actually landed, from the redirect chain it followed — PURE, so the
 * bracketing rule is testable without a browser.
 *
 * ## Why this is not "trusting the browser's report", which is the objection it has to answer
 *
 * `sameDocument`'s own comment (browser-session.ts) rejects comparing against CDP's `target.url`:
 * *"exactly the value this function exists to doubt, so trusting it as the oracle would remove the check
 * it is performing."* That objection is right and this does not walk into it. A `Page.frameNavigated` seen
 * BETWEEN our own `Page.navigate` and its `Page.loadEventFired` is a CAUSAL event tied to a navigation we
 * ourselves initiated — not a free-floating report of where some target happens to be sitting.
 *
 * **THE BRACKETING IS THE WHOLE OF IT.** The chain is only rooted at the requested URL if the events are
 * taken from the moment the navigate is sent and no later than its load event. Take "the last
 * `frameNavigated` we saw" without those brackets and the objection returns wearing a new event name.
 *
 * Three rules, each of which is a way to get it wrong:
 *
 *   - **MAIN FRAME ONLY.** `frameNavigated` fires for subframes too, and a consent iframe navigating is
 *     exactly the noise this exists to cut through. A main frame has no `parentId`.
 *   - **THE LAST ONE, NOT THE FIRST.** A redirect chain emits several; the first is where we were sent, the
 *     last is where we arrived.
 *   - **AFTER `loadEventFired` IS A DIFFERENT FINDING.** A page that navigates itself post-load is real and
 *     worth recording, but it is not where our request resolved to — folding it in would let a page's own
 *     later navigation rewrite what we believe we asked for. It is returned separately, never merged.
 *
 * @param {{ events: {method?: string, params?: {frame?: {url?: string, parentId?: string}}}[],
 *           requested: string }} ctx
 * @returns {{ url: string, redirected: boolean, afterLoad: string | null, hops: number }}
 *   `url` is the resolved destination — the requested one when nothing redirected, so a caller never has
 *   to decide what "no events" means. `afterLoad` is the separate finding, `null` when there was none.
 */
export function resolvedNavigationUrl({ events, requested }: {
        events: { method?: string; params?: { frame?: { url?: string; parentId?: string; }; }; }[];
        requested: string;
    }): { url: string; redirected: boolean; afterLoad: string | null; hops: number; } {
  const mainFrameUrl = (event: Untyped) => {
    if (event?.method !== "Page.frameNavigated") return null;
    const frame = event?.params?.frame;
    // A main frame has no parent. Checked as ABSENT rather than falsy-or-empty: a subframe with an empty
    // parentId is not a thing CDP produces, and treating "" as main frame would silently admit one.
    if (!frame || frame.parentId !== undefined) return null;
    return typeof frame.url === "string" ? frame.url : null;
  };
  const loadAt = events.findIndex((event) => event?.method === "Page.loadEventFired");
  const inWindow = loadAt === -1 ? events : events.slice(0, loadAt);
  const chain = inWindow.map(mainFrameUrl).filter((url) => url !== null);
  const after = loadAt === -1 ? [] : events.slice(loadAt + 1).map(mainFrameUrl).filter((url) => url !== null);
  return {
    url: chain.length ? (chain[chain.length - 1] as string) : requested,
    redirected: chain.length > 0 && chain[chain.length - 1] !== requested,
    afterLoad: after.length ? (after[after.length - 1] as string) : null,
    hops: chain.length,
  };
}

/**
 * How many times the focus read after a Tab is attempted before the capture records that it has no reading.
 * TWO, not more: a read that fails twice in a row is the screen reader not answering, and every attempt costs
 * the capture's deadline.
 */
export const FOCUS_READ_ATTEMPTS = 2;

/**
 * #1497: ONE TAB, THEN THE FOCUS READ -- RETRIED, AND A FAILED READ NAMED RATHER THAN RECORDED AS NOTHING.
 *
 * Measured on 2026-09-14 (orchestrator's lab reading on #1497): `skip-link-target-replaced`'s bad capture
 * followed the skip link and recorded `routeChange.nextFocusAfter: null`, because the focus read after the Tab
 * threw. Its six variants, on the same page pair, measured "News and updates, link, focused, linked", and the
 * case had read OK in 30 of 31 gate runs. So one failed read made release-gate stage 8 call a working signal
 * BLIND, and nothing in the capture said the read had failed.
 *
 * The retry RE-READS; it never presses Tab again. A second Tab moves focus one stop further, and would record
 * the wrong control as where the skip link left the user -- a plausible, wrong reading, which is worse than none.
 *
 * `""` stays a reading (focus went somewhere silent is an observation). `null` means every read failed, and
 * `unmeasured` then says why -- including a Tab that itself failed -- so the record carries the reason instead
 * of a bare null. Pure: the Tab and the read are injected, so this is testable where no screen reader exists.
 *
 * @param {{ pressTab: () => Promise<unknown>, readFocused: () => Promise<string | null | undefined> }} io
 * @returns {Promise<{ nextFocusAfter: string | null, unmeasured: string | null }>}
 */
export async function readFocusAfterTab({ pressTab, readFocused }: { pressTab: () => Promise<unknown>; readFocused: () => Promise<string | null | undefined>; }): Promise<{ nextFocusAfter: string | null; unmeasured: string | null; }> {
  const failures: string[] = [];
  try {
    await pressTab();
  } catch (error) {
    failures.push(`Tab: ${error instanceof Error ? error.message : String(error)}`);
  }
  for (let attempt = 1; attempt <= FOCUS_READ_ATTEMPTS; attempt += 1) {
    try {
      return { nextFocusAfter: (await readFocused()) || "", unmeasured: null };
    } catch (error) {
      failures.push(`read ${attempt}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return {
    nextFocusAfter: null,
    unmeasured: `no focus reading after Tab (${FOCUS_READ_ATTEMPTS} reads failed): ${failures.join(" | ")}`,
  };
}

/**
 * NVDA's own confirmation that an activation reached a NEW top-level document: the title, then the role
 * "document" (`"Energy results, document"`), plus that confirmation followed by the transient "busy" state
 * (`"...document, busy"`, the two `disinfectants-defra-gov-uk*.json` near-misses #1850's own measurement
 * named -- a genuine navigation the unwidened pattern under-matched). The worker's copy of
 * `packages/lab/src/training/route-change-identity.mjs`'s `announcementIdentitySignal`
 * (`packages/evidence/src/verify.ts`'s `DOCUMENT_ANNOUNCEMENT`, `/,\s*document$/i`): nothing under this
 * package's `src/*.mjs` imports either at capture time (`field-match.ts`'s comment explains why), so this
 * is a THIRD copy rather than a pin against one of the other two -- the ", busy" widening is deliberately
 * NOT applied to `verify.ts`'s pattern, whose own header explains that relaxing it needs a fresh corpus
 * measurement behind it, which `submitNavigatedTheDocument`'s established oracle does not have yet.
 */
const DOCUMENT_ANNOUNCEMENT_RE = /,\s*document(?:,\s*busy)?$/i;

/**
 * `probeRouteChange`'s activation reached NVDA's own confirmation of a new document -- what `navigated`
 * now reports in place of the unconditional `true` literal it used to write on every successful
 * activation (#1850).
 *
 * #142's own measurement also found captures where a genuinely real navigation's confirmation never
 * arrived within the observation window, and NVDA had announced only `"Loading page"` when this probe
 * stopped listening. `"Loading page"` does not match `DOCUMENT_ANNOUNCEMENT_RE`, so those read `false`
 * here, the same as an activation that announced its own state and genuinely went nowhere -- ACCEPTED
 * rather than chased: widening the wait is a capture-timing change with its own fleet cost, and #1790's
 * own measurement already carried these captures as disagreements against the heading proxy rather than
 * dropping them silently. Named here, in writing, rather than left for a reader to discover as an
 * implicit consequence of reusing the pattern.
 *
 * @param {string | null | undefined} announced
 * @returns {boolean}
 */
export function routeChangeNavigated(announced: string | null | undefined): boolean {
  return DOCUMENT_ANNOUNCEMENT_RE.test(String(announced ?? ""));
}

/** What runs before a probe step: the caret anchor (first step) or browse mode re-established (later steps). */
export type ProbePreparation = "anchor-caret" | "establish-browse-mode";

/**
 * The preparation each step of a probe sequence gets, so that no step starts from wherever the last thing left the caret (A11-693).
 *
 * Step 0 is `anchor-caret`: the caret goes to the document's end and nothing else, because the read-through just left NVDA in
 * browse mode and the mode remedies are a toggle. Every later step is `establish-browse-mode`. Before A11-693 step 0 had none,
 * and the structure sweep's list, which is reverse(before the caret) then after it, started from a different caret on each pass
 * of a page whose read-through ended `wrap`.
 *
 * @param {readonly string[]} sequence the steps in the order they run
 * @returns {ProbePreparation[]} one preparation per step
 */
export function probeSequencePlan(sequence: readonly string[]): ProbePreparation[] {
  return sequence.map((_, i) => (i === 0 ? "anchor-caret" : "establish-browse-mode"));
}

/**
 * How long a document may take to become readable before we call it a failure.
 *
 * Far longer than the old 6 s title timeout, because that number was measuring the wrong thing: it bounded how
 * long NVDA had to ANSWER, on a page where NVDA had not finished reading the document into its buffer. A real
 * marketing page exceeded it while working correctly.
 */
export const BUFFER_READY_BUDGET_MS = 90_000;
