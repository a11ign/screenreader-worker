/** A11-1061: the errors only the box knows. */
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BOX_ERROR_KINDS, crashLineBefore, createBoxErrors, createDiskWatch, DISK_LOW_BYTES, isCrashExit, KEPT_ERRORS, noteCaptureFault, noteServerCrash, TOLD_ERRORS,
  watchBrowserExit, type BoxError, type BoxErrorKind, type BrowserErrors,
} from "./box-errors.ts";
import type { CrashDump } from "./edge-crash-dump.ts";
import { STAND_IN_FACTS } from "./edge-crash-dump-stand-in.ts";
import { captureFault, FAULT } from "./capture-faults.ts";
import { WORKER_FILES } from "./worker-files.ts";

const AT = Date.parse("2026-12-27T12:00:00.000Z");
const temp = () => join(mkdtempSync(join(tmpdir(), "box-errors-")), "box-errors.json");
const kinds = (entries: BoxError[]) => entries.map((entry) => entry.kind);

function recorder() {
  const said: BoxErrorKind[] = [];
  return { said, record: (kind: BoxErrorKind) => { said.push(kind); } };
}

/** The sample `control`'s reader is tested against too: an entry is these four fields, and a crashed browser's exit and dump besides. */
const SAMPLE = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "recent-errors.json"), "utf8")) as BoxError[];

test("the list is told in the shape control reads", () => {
  let at = "";
  const errors = createBoxErrors({ now: () => Date.parse(at) });
  for (const entry of SAMPLE) {
    const { kind, reader, id, exitCode, during, ...rest } = entry;
    const dump: Partial<BoxError> = { ...rest };
    delete dump.at;
    at = entry.at;
    errors.record(kind, reader, id, during ? { exitCode: exitCode!, during, ...dump } as Parameters<typeof errors.record>[3] : undefined);
  }
  assert.deepEqual(errors.recent(), SAMPLE);
  const own = createBoxErrors({ now: () => AT });
  own.record("disk-low");
  own.record("disk-low");
  const [first, second] = own.recent();
  assert.match(first!.id, /^[A-Za-z0-9._:-]{1,80}$/);
  assert.notEqual(first!.id, second!.id, "two events at one moment are two entries");
  assert.equal(first!.reader, "none");
});

test("200 errors are kept, 50 are told, and every kind a box tells is read back after a restart", () => {
  assert.deepEqual([KEPT_ERRORS, TOLD_ERRORS], [200, 50]);
  assert.deepEqual([...BOX_ERROR_KINDS], SAMPLE.map((entry) => entry.kind));
  const path = temp();
  writeFileSync(path, JSON.stringify(SAMPLE));
  const errors = createBoxErrors();
  errors.keepIn(path, assert.fail);
  assert.deepEqual(errors.recent(), SAMPLE);
  assert.ok(WORKER_FILES.includes("box-errors.ts"), "deployed with the worker, and in its code hash");
});

test("the list survives a restart, keeps its limit and tells the newest", () => {
  const path = temp();
  const first = createBoxErrors();
  first.keepIn(path, assert.fail);
  for (let i = 0; i < KEPT_ERRORS + 5; i += 1) first.record("disk-low", "none", `${i}`);
  assert.equal((JSON.parse(readFileSync(path, "utf8")) as unknown[]).length, KEPT_ERRORS);
  const second = createBoxErrors();
  second.keepIn(path, assert.fail);
  assert.equal(second.recent().length, TOLD_ERRORS);
  assert.equal(second.recent().at(-1)!.id, `${KEPT_ERRORS + 4}`);
  second.record("disk-low", "none", "5");
  assert.equal(second.recent().at(-1)!.id, `${KEPT_ERRORS + 4}`, "an id already kept, however old, is not added again");
});

test("what was recorded before the file was named is kept, and a file that is not a list is started again", () => {
  const path = temp();
  writeFileSync(path, JSON.stringify([...SAMPLE.slice(0, 1), { id: "x", at: "t", kind: "https://secret.example", reader: "own" }, null, { id: 1 }]));
  const errors = createBoxErrors();
  errors.record("disk-low", "none", "early");
  errors.keepIn(path, assert.fail);
  assert.deepEqual(errors.recent().map((entry) => entry.id), [SAMPLE[0]!.id, "early"]);
  const whole = { id: "w", at: "2026-12-27T12:00:00.000Z", kind: "disk-low", reader: "none" };
  writeFileSync(path, JSON.stringify([{ ...whole, id: 1 }, { ...whole, at: 1 }, { ...whole, reader: "somebody" }, { ...whole, kind: "other" }, whole]));
  const checked = createBoxErrors();
  checked.keepIn(path, assert.fail);
  assert.deepEqual(checked.recent(), [whole], "each field of an entry is checked");
  writeFileSync(path, "{half");
  const again = createBoxErrors();
  again.keepIn(path, assert.fail);
  assert.deepEqual(again.recent(), []);
});

test("a file that cannot be written is said in the log, and the error is still told", () => {
  const logged: string[] = [];
  const errors = createBoxErrors({ files: { read: () => "[]", write: () => { throw new Error("disk full"); } } });
  errors.keepIn("x", (line) => logged.push(line));
  errors.record("disk-low");
  assert.deepEqual(kinds(errors.recent()), ["disk-low"]);
  assert.match(logged[0]!, /disk full/);
});

test("a browser that stopped answering and our NVDA's lost socket are recorded, and no other fault is", () => {
  const errors = createBoxErrors();
  const lost = captureFault(FAULT.BROWSER_LOST, "the page at http://secret.example stopped answering");
  noteCaptureFault(lost, "guidepup", errors);
  noteCaptureFault(captureFault(FAULT.OWN_NVDA_SOCKET_CLOSED, "closed"), "own", errors);
  for (const other of [captureFault(FAULT.SCREEN_READER_MUTE, "mute"), captureFault(FAULT.SCREEN_READER_START_FAILED, "no"), new Error("x"), "x", null]) {
    noteCaptureFault(other, "guidepup", errors);
  }
  assert.deepEqual(errors.recent().map((e) => [e.kind, e.reader]), [["browser-crashed", "guidepup"], ["reader-crashed", "own"]]);
});

test("the same socket error seen by two handlers is one entry", () => {
  const errors = createBoxErrors();
  const closed = captureFault(FAULT.OWN_NVDA_SOCKET_CLOSED, "closed");
  noteCaptureFault(closed, "own", errors);
  noteCaptureFault(closed, "own", errors);
  assert.equal(errors.recent().length, 1);
});

test("one browser has one crash and one failed start, whichever place sees it first, and the next browser its own", () => {
  const errors = createBoxErrors();
  const first = errors.browserLaunched();
  first.exited(0xc0000005);
  first.lost("guidepup");
  first.didNotStart();
  first.didNotStart();
  const second = errors.browserLaunched();
  assert.equal(errors.browser(), second);
  second.lost("own");
  second.exited(0xc0000005);
  assert.deepEqual(kinds(errors.recent()), ["browser-crashed", "browser-start-failed", "browser-crashed"]);
});

test("a browser this worker is ending does not count as lost, and an exception exit still does", () => {
  const errors = createBoxErrors();
  const browser = errors.browserLaunched();
  browser.end();
  browser.lost("guidepup");
  assert.deepEqual(errors.recent(), []);
  browser.exited(0xc0000005);
  assert.deepEqual(kinds(errors.recent()), ["browser-crashed"]);
});

test("only an exception code is a browser's crash", () => {
  for (const crash of [0x80000000, 0xc0000005, 0x80000003, 0xc0000409, -1073741819]) assert.equal(isCrashExit(crash), true, `${crash}`);
  for (const not of [null, 0, 1, 128, 0x7fffffff, 0xc000013a, -1073741510, 0x40010004, 0xffffffff, -1]) assert.equal(isCrashExit(not), false, `${not}`);
  const codes: (number | null)[] = [];
  const child = new EventEmitter();
  watchBrowserExit(child, { exited: (code) => { codes.push(code); } });
  child.emit("exit", 1);
  child.emit("exit", null);
  assert.deepEqual(codes, [1, null], "every exit is handed on; `isCrashExit` decides what it says");
});

/** What one launched browser says of the box, after `what` happens to it. */
function saidBy(what: (browser: BrowserErrors) => void) {
  const errors = createBoxErrors();
  what(errors.browserLaunched());
  return errors.recent().map(({ kind, reader, exitCode, during }) => ({ kind, reader, exitCode, during }));
}
const crash = (exitCode: string | null, during: string, reader = "none") => ({ kind: "browser-crashed", reader, exitCode, during });

test("an exit this worker asked for is no crash, whatever its code short of an exception", () => {
  for (const code of [0, 1, 0xc000013a, 0x40010004, 0xffffffff, null]) {
    assert.deepEqual(saidBy((b) => { b.taken(); b.closing(); b.exited(code); }), [], `${code}`);
  }
});

test("a real crash is one entry with its code and its moment: waiting, in a capture, or closing", () => {
  assert.deepEqual(saidBy((b) => b.exited(0xc0000005)), [crash("0xc0000005", "waiting")]);
  assert.deepEqual(saidBy((b) => { b.taken(); b.exited(-1073741819); }), [crash("0xc0000005", "capture")]);
  assert.deepEqual(saidBy((b) => { b.taken(); b.closing(); b.exited(0x80000003); }), [crash("0x80000003", "closing")]);
  assert.deepEqual(saidBy((b) => { b.end(); b.exited(0xc0000005); }), [crash("0xc0000005", "closing")], "ending it is asking it to close");
});

test("a crash seen by both the exit and the capture's fault is one entry, with the code", () => {
  assert.deepEqual(saidBy((b) => { b.taken(); b.exited(0xc0000409); b.closing(); b.lost("own"); }), [crash("0xc0000409", "capture")]);
});

test("a browser that ended by itself with no exception code is lost with that code", () => {
  assert.deepEqual(saidBy((b) => { b.taken(); b.exited(0); b.closing(); b.lost("guidepup"); }), [crash("0x00000000", "capture", "guidepup")]);
  assert.deepEqual(saidBy((b) => { b.taken(); b.exited(1); b.end(); b.lost("own"); }), [crash("0x00000001", "capture", "own")]);
});

test("a hung browser our own taskkill then ended is lost with no code, never our 1", () => {
  assert.deepEqual(saidBy((b) => { b.taken(); b.closing(); b.exited(1); b.lost("own"); }), [crash(null, "capture", "own")]);
  assert.deepEqual(saidBy((b) => { b.lost("own"); }), [crash(null, "waiting", "own")]);
});

test("an entry kept before A11-1151, with no code and no moment, is still read", () => {
  const old = { id: "crash-1", at: new Date(AT).toISOString(), kind: "browser-crashed", reader: "none" };
  const errors = createBoxErrors({ files: { read: () => JSON.stringify([old]), write: () => undefined } });
  errors.keepIn("x", assert.fail);
  assert.deepEqual(errors.recent(), [old]);
});

const start = "[run-server] starting C:\\Program Files\\nodejs\\node.exe at Sun 12/27/2026 12:00:00.00";
const exited = (code: number) => `[run-server] node exited with ${code} at Sun 12/27/2026 12:30:00.00`;
const log = (...lines: string[]) => lines.join("\r\n");

test("the launcher's line for the run before this one says whether it crashed", () => {
  for (const code of [1, 134, -1073741819]) assert.equal(crashLineBefore(log(start, "stack", exited(code), "trim", start)), exited(code), `${code}`);
  for (const code of [0, -1, -1073741510, 0x40010004]) assert.equal(crashLineBefore(log(start, exited(code), start)), null, `${code}`);
  assert.equal(crashLineBefore(log(start, exited(1), start, start)), null, "an earlier run's exit was the earlier start's to tell");
  assert.equal(crashLineBefore(log(start, start)), null, "a run killed with its launcher left no line");
  assert.equal(crashLineBefore(log(exited(1), start)), null, "one start: there is no run before this one to speak of");
  assert.equal(crashLineBefore(""), null);
});

test("a crash read twice is one entry, and no launcher log is no error", () => {
  const path = temp();
  writeFileSync(path, log(start, exited(1), start));
  const errors = createBoxErrors();
  noteServerCrash(path, errors);
  noteServerCrash(path, errors);
  noteServerCrash(`${path}.absent`, errors);
  assert.deepEqual(kinds(errors.recent()), ["capture-server-crashed"]);
  assert.match(errors.recent()[0]!.id, /^exit-[0-9a-f]{24}$/);
  writeFileSync(path, log(start, exited(0), start));
  const clean = createBoxErrors();
  noteServerCrash(path, clean);
  assert.deepEqual(clean.recent(), []);
});

test("a disk under 5 GB is told when it goes low, not while it stays, and a disk that cannot be read says nothing", async () => {
  assert.equal(DISK_LOW_BYTES, 5 * 1024 ** 3);
  const free: (number | Error)[] = [DISK_LOW_BYTES, DISK_LOW_BYTES - 1, 0, new Error("unreadable"), 0, DISK_LOW_BYTES, 0];
  const { said, record } = recorder();
  const check = createDiskWatch({ record, freeBytes: async () => {
    const next = free.shift()!;
    if (next instanceof Error) throw next;
    return next;
  } });
  const told: number[] = [];
  while (free.length) { await check(); told.push(said.length); }
  assert.deepEqual(told, [0, 1, 1, 1, 1, 1, 2]);
});

test("a frozen browser is told once as edge-frozen with the reader, and not as crashed", () => {
  const errors = createBoxErrors();
  errors.browserLaunched().taken();
  const frozen = captureFault(FAULT.EDGE_FROZEN, "frozen at http://secret.example");
  noteCaptureFault(frozen, "own", errors);
  noteCaptureFault(frozen, "own", errors);
  errors.browser().end();
  errors.browser().exited(1);
  assert.deepEqual(errors.recent().map((entry) => [entry.kind, entry.reader]), [["edge-frozen", "own"]]);
});

test("A11-1183: a crash's entry is made once, when its dump has been read, at the time of the exit and with what the dump said", async () => {
  let at = AT;
  const errors = createBoxErrors({ now: () => at });
  const browser = errors.browserLaunched();
  let read!: (dump: CrashDump) => void;
  browser.taken();
  browser.exited(0xc0000005, new Promise((done) => { read = done; }));
  at = AT + 4_000;
  browser.lost("own");
  assert.deepEqual(errors.recent(), [], "not before the read, or the entry would be sent without it");
  read(STAND_IN_FACTS);
  await new Promise((done) => setImmediate(done));
  const { id, ...entry } = errors.recent()[0]!;
  assert.deepEqual(entry, { at: new Date(AT).toISOString(), kind: "browser-crashed", reader: "none", exitCode: "0xc0000005", during: "capture", ...STAND_IN_FACTS });
  browser.lost("own");
  assert.equal(errors.recent().length, 1, id);
});

test("A11-1183: a browser lost that did not crash says it has no dump", () => {
  const errors = createBoxErrors();
  errors.browserLaunched().lost("guidepup");
  assert.deepEqual([errors.recent()[0]!.dump, errors.recent()[0]!.module], ["none", null]);
});

test("A11-1183: a dump is asked for only when the exit is a crash", () => {
  let asked = 0;
  const child = new EventEmitter();
  watchBrowserExit(child, { exited: () => undefined }, () => { asked += 1; return new Promise<CrashDump>(() => undefined); });
  for (const code of [0, 1, 0xc000013a, null]) child.emit("exit", code);
  assert.equal(asked, 0);
  child.emit("exit", 0xc0000005);
  assert.equal(asked, 1);
});
