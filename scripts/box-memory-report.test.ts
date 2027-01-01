import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { test } from "@rstest/core";

import { loadJob, report, slope, verdict } from "./box-memory-report.ts";

type Made = { free: number, edge?: number, node?: number, restarted?: boolean, lowest?: number };

function diagnostics({ free, edge = 900, node = 100, restarted, lowest }: Made, i: number) {
  const tick = (freeMb: number) => ({ event: "rendererMemory", freeMb, programsMb: edge + node,
    programs: [{ name: "msedge.exe", mb: edge, count: 8 }, { name: "node.exe", mb: node, count: 1 }] });
  return [
    ...(i > 0 && !restarted ? [{ event: "sinceLastAnswer", ms: 500 }] : []),
    { event: "boxMemory", freeMb: free },
    tick(free - 1000),
    ...(lowest === undefined ? [] : [tick(lowest)]),
  ];
}

/** A fetched job of one box: the manifest and a record a capture, listed last-started first. */
function withJob(made: Made[], run: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "box-memory-"));
  try {
    const captures = made.map((m, i) => {
      const file = `p${i}.json`;
      writeFileSync(join(dir, file), JSON.stringify({ capture: { diagnostics: diagnostics(m, i) } }));
      return { box: "a11y-worker-7", startedAt: new Date(Date.UTC(2026, 11, 28, 10, i)).toISOString(), file, status: "done" };
    });
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ captures: [...captures].reverse() }));
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const run61 = (each: (i: number) => Made) => Array.from({ length: 61 }, (_, i) => each(i));

test("a steady run is within 10%, and says what was free, what each program held and the lowest inside a capture", () => {
  withJob(run61((i) => ({ free: 6000, lowest: i === 2 ? 1400 : undefined })), (dir) => {
    const text = report(loadJob(dir)).join("\n");
    assert.match(text, /^a11y-worker-7: 61 captures/);
    assert.match(text, /\n {2}programs \(MB\) at the first sample after 1, 20 and 60 captures, and growth:\n/);
    assert.match(text, /\n {2}lowest free MB inside each capture:\n {4}1: 5000 /);
    assert.match(text, /free MB at the start of each capture: 1: 6000, 2: 6000, /);
    assert.match(text, /msedge\.exe: after 1: 900, after 20: 900, after 60: 900; \+0\.0 MB a capture/);
    assert.match(text, /in no program \(approximate\): \+0\.0 MB a capture/);
    assert.match(text, /\n {4}3: 1400 \(largest msedge\.exe 900 MB\)\n {4}4: 5000 /);
    assert.match(text, /free after the 60th is 6000 MB against 6000 MB after the 5th, \+0\.0%: within 10%$/);
  });
});

test("a run losing 1% a capture is not within 10%, and the program that grows says by how much", () => {
  // Free falls 60 MB a capture: 40 into node, 20 into no program.
  withJob(run61((i) => ({ free: 6000 - 60 * i, node: 100 + 40 * i })), (dir) => {
    const captures = loadJob(dir).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    const text = report(captures).join("\n");
    assert.match(text, /node\.exe: after 1: 140, after 20: 900, after 60: 2500; \+40\.0 MB a capture/);
    assert.match(text, /in no program \(approximate\): \+20\.0 MB a capture/);
    // After the 5th is the start of the 6th (5700), after the 60th the start of the 61st (2400).
    assert.equal(verdict(captures), "free after the 60th is 2400 MB against 5700 MB after the 5th, -57.9%: NOT within 10%");
  });
});

test("a run with a restart does not count, and says before which capture", () => {
  withJob(run61((i) => ({ free: 6000, restarted: i === 30 })), (dir) => {
    assert.match(report(loadJob(dir)).join("\n"), /the run does not count: the worker restarted before capture 31$/);
  });
});

test("10% down is within, more is not, and too few captures is not known", () => {
  const withEnd = (end: number, n = 61) => {
    let said = "";
    withJob(run61((i) => ({ free: i === 60 ? end : 6000 })).slice(0, n), (dir) => {
      said = verdict(loadJob(dir).sort((a, b) => a.startedAt.localeCompare(b.startedAt)));
    });
    return said;
  };
  assert.match(withEnd(5400), /: within 10%$/);
  assert.match(withEnd(5399), /: NOT within 10%$/);
  assert.match(withEnd(6601), /: NOT within 10%$/);
  assert.match(withEnd(6000, 60), /^not known: .*captures 6 and 61$/);
});

test("a record with no marks is named and is no restart, a retried attempt's ticks count, an unsent page is no capture", () => {
  withJob([{ free: 6000 }, { free: 6000 }, { free: 6000 }], (dir) => {
    writeFileSync(join(dir, "p1.json"), JSON.stringify({ capture: { error: "no answer" } }));
    writeFileSync(join(dir, "p2.json"), JSON.stringify({ capture: { diagnostics: diagnostics({ free: 6000 }, 2),
      earlierAttempts: [{ diagnostics: [{ event: "rendererMemory", freeMb: 700, programs: [], programsMb: 0 }] }] } }));
    const manifest = { captures: [
      ...[0, 1, 2].map((i) => ({ box: "b", startedAt: `2026-12-28T10:0${i}:00Z`, file: `p${i}.json` })),
      { box: "b", startedAt: null, file: "never.json" },
    ] };
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
    const text = report(loadJob(dir)).join("\n");
    assert.match(text, /^b: 3 captures\n {2}no marks in capture\(s\) 2\n/);
    assert.match(text, /\n {4}2: -\n {4}3: 700\n/);
    assert.doesNotMatch(text, /restarted/);
  });
});

test("a retried capture is read from its first attempt's sample, and a tracked program outside the largest is read", () => {
  withJob([{ free: 6000 }, { free: 6000 }], (dir) => {
    const tick = (mb: number) => ({ event: "rendererMemory", freeMb: 5000, programsMb: mb,
      programs: [{ name: "msedge.exe", mb }], tracked: [{ name: "msedge.exe", mb }, { name: "node.exe", mb: mb / 10 }] });
    writeFileSync(join(dir, "p1.json"), JSON.stringify({ capture: { diagnostics: [...diagnostics({ free: 6000 }, 1).slice(0, 2), tick(500)],
      earlierAttempts: [{ diagnostics: [tick(700)] }] } }));
    const text = report(loadJob(dir)).join("\n");
    assert.match(text, /msedge\.exe: after 1: 700, after 20: -, after 60: -; -200\.0 MB a capture \(named in 2 of 2\)/);
    assert.match(text, /node\.exe: after 1: 70, /);
  });
});

test("a restart after the 61st capture does not void the verdict", () => {
  withJob(Array.from({ length: 63 }, (_, i) => ({ free: 6000, restarted: i === 61 })), (dir) => {
    assert.match(report(loadJob(dir)).join("\n"), /: within 10%$/);
  });
});

test("a restart before the second capture is one", () => {
  withJob([{ free: 6000 }, { free: 6000, restarted: true }], (dir) => {
    assert.match(report(loadJob(dir)).join("\n"), /the worker restarted before capture 2$/);
  });
});

test("an older worker's ticks have no free memory and are not read; a capture with one mark did answer", () => {
  withJob([{ free: 6000 }, { free: 6000 }], (dir) => {
    writeFileSync(join(dir, "p0.json"), JSON.stringify({ capture: { diagnostics: [
      { event: "rendererMemory", largestMb: 900 }] } }));
    writeFileSync(join(dir, "p1.json"), JSON.stringify({ capture: { diagnostics: [{ event: "sinceLastAnswer" }] } }));
    const text = report(loadJob(dir)).join("\n");
    assert.doesNotMatch(text, /no marks|undefined/);
    assert.match(text, /\n {4}1: -\n {4}2: -\n/);
  });
});

test("an entry with no box or no record file is no capture, and a manifest with no captures has none", () => {
  withJob([], (dir) => {
    const startedAt = "2026-12-28T10:00:00Z";
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ captures: [{ startedAt, file: "p.json" }, { startedAt, box: "b" }] }));
    assert.deepEqual(loadJob(dir), []);
    writeFileSync(join(dir, "manifest.json"), "{}");
    assert.deepEqual(loadJob(dir), []);
  });
});

test("an ended capture whose record is missing, unparsable or holds no capture fails the report, naming the file", () => {
  withJob([{ free: 6000 }, { free: 6000 }], (dir) => {
    const file = join(dir, "p1.json");
    for (const text of ["{not json", "null", "{}", JSON.stringify({ capture: "cut" }), JSON.stringify({ capture: null })]) {
      writeFileSync(file, text);
      assert.throws(() => loadJob(dir), /unreadable record .*p1\.json: /, text);
    }
    rmSync(file);
    assert.throws(() => loadJob(dir), /unreadable record .*p1\.json: ENOENT/);
    assert.throws(() => execFileSync("node", [join(import.meta.dirname, "box-memory-report.ts"), dir], { stdio: "pipe" }),
      (e: { status: number, stderr: Buffer }) => e.status === 1 && /unreadable record .*p1\.json/.test(String(e.stderr)));
  });
});

test("a capture that has not ended, or was skipped, has no record and is no capture", () => {
  withJob([], (dir) => {
    const entry = { box: "b", startedAt: "2026-12-28T10:00:00Z", file: "not-written.json" };
    for (const status of ["pending", "dispatched", "skipped"]) {
      writeFileSync(join(dir, "manifest.json"), JSON.stringify({ captures: [{ ...entry, status }] }));
      assert.deepEqual(loadJob(dir), [], status);
    }
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ captures: [{ ...entry, status: "failed" }] }));
    assert.throws(() => loadJob(dir), /not-written\.json/);
  });
});

test("two boxes are reported apart", () => {
  const capture = (box: string) => ({ box, startedAt: "2026-12-28T10:00:00Z", answered: true, followsAnswer: false,
    startFreeMb: 6000, ticks: [] });
  const headings = report([capture("b"), capture("a")]).filter((line) => !line.startsWith(" "));
  assert.deepEqual(headings, ["a: 1 captures", "b: 1 captures"]);
});

test("the slope is MB a capture, and needs two points", () => {
  assert.equal(slope([[1, 10], [2, 13], [3, 16]]), 3);
  assert.equal(slope([[1, 10]]), null);
});

test("run as a command it prints the report, and with no directory it says how to call it", () => {
  const script = join(import.meta.dirname, "box-memory-report.ts");
  withJob([{ free: 6000 }], (dir) => {
    assert.match(execFileSync("node", [script, dir], { encoding: "utf8" }), /^a11y-worker-7: 1 captures/);
  });
  assert.throws(() => execFileSync("node", [script], { encoding: "utf8", stdio: "pipe" }),
    (e: { status: number, stderr: string }) => e.status === 2 && /usage: box-memory-report/.test(e.stderr));
  withJob([], (dir) => {
    assert.throws(() => execFileSync("node", [script, dir], { encoding: "utf8", stdio: "pipe" }),
      (e: { status: number, stderr: string }) => e.status === 1 && /no capture in these jobs/.test(e.stderr));
  });
});
