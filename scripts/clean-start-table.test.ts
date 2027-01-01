import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "@rstest/core";

import { loadJob, rowsOf, scoredLists, table, type Entry, type Job } from "./clean-start-table.ts";

const PAGE = "http://pages.test:18160/", OTHER = "http://pages.test:18101/";
const LISTS = { transcript: ["a"], "structure.headings": ["h"], focusOrder: ["f"] };
const entry = (over: Partial<Entry>): Entry => ({ page: PAGE, box: "box-1", status: "done", startedAt: "2026-01-01T00:00:02Z", lists: LISTS, ...over });
const job = (pages: string[], entries: Entry[], over: Partial<Job> = {}): Job => ({ id: "j", release: "1.0.0", backend: "own", pages, entries, ...over });
const before = entry({ page: OTHER, startedAt: "2026-01-01T00:00:01Z" });
const alone = job([PAGE], [entry({})]);
const after = (reading: Partial<Entry> = {}, first: Entry = before) => job([OTHER, PAGE], [first, entry(reading)]);

test("a pair with the same three kinds of list counts as the same", () => {
  assert.deepEqual(rowsOf([after(), alone]), [{ release: "1.0.0", backend: "own", page: PAGE, same: 1, pairs: 1, notCompared: [], differs: [] }]);
});

test("a pair is different when any one list differs or is missing, and the row names it", () => {
  for (const [name, lists] of [
    ["transcript", { ...LISTS, transcript: ["b"] }],
    ["structure.headings", { ...LISTS, "structure.headings": [] }],
    ["focusOrder", { transcript: ["a"], "structure.headings": ["h"] }],
  ] as const) {
    const [row] = rowsOf([alone, after({ lists })]);
    assert.deepEqual([row.same, row.pairs, row.differs], [0, 1, [name]]);
  }
});

test("a pair is not compared when a reading failed, or the other page did not come first", () => {
  const cases: [Job, Job, string][] = [
    [job([PAGE], [entry({ status: "failed", lists: null })]), after(), "box-1: no reading alone"],
    [alone, after({ status: "failed", lists: null }), "box-1: no reading after"],
    [alone, after({}, { ...before, status: "failed" }), "box-1: the other page did not come first"],
    [alone, after({}, { ...before, startedAt: "2026-01-01T00:00:03Z" }), "box-1: the other page did not come first"],
    [alone, job([OTHER, PAGE], [entry({})]), "box-1: the other page did not come first"],
  ];
  for (const [first, second, why] of cases) {
    const [row] = rowsOf([first, second]);
    assert.deepEqual([row.same, row.pairs, row.notCompared], [0, 0, [why]]);
  }
});

test("each box gives one pair, and a box in one job only is not compared", () => {
  const two = job([PAGE], [entry({}), entry({ box: "box-2" })]);
  const [row] = rowsOf([two, after()]);
  assert.deepEqual([row.same, row.pairs, row.notCompared], [1, 1, ["box-2: no reading after"]]);
});

test("releases and backends are not paired with each other, and a lone or doubled job is refused", () => {
  assert.throws(() => rowsOf([alone]), /no "after" job/);
  assert.throws(() => rowsOf([after()]), /no "alone" job/);
  assert.throws(() => rowsOf([alone, { ...after(), release: "2.0.0" }]), /no "after" job/);
  assert.throws(() => rowsOf([alone, { ...after(), backend: "guidepup" }]), /no "alone" job for 1\.0\.0 guidepup/);
  assert.throws(() => rowsOf([alone, alone]), /two "alone" jobs/);
});

test("the scored lists are the transcript, every structure list and focusOrder, and nothing else", () => {
  const lists = scoredLists({ transcript: ["a"], structure: { links: ["l"] }, interaction: { focusOrder: ["f"], focusContext: ["no"] } as never });
  assert.deepEqual(lists, { transcript: ["a"], "structure.links": ["l"], focusOrder: ["f"] });
});

test("a fetched job is read from its manifest and records, and the table holds counts and no page's words", () => {
  const root = mkdtempSync(join(tmpdir(), "clean-start-table-"));
  try {
    const write = (name: string, pages: string[], trial: { version: string } | null) => {
      const dir = join(root, name);
      mkdirSync(dir);
      const captures = pages.map((page, i) => ({ page, box: "box-1", status: "done", startedAt: `2026-01-01T00:00:0${i}Z`, file: `${i}.json` }));
      pages.forEach((_, i) => writeFileSync(join(dir, `${i}.json`), JSON.stringify({ capture: { transcript: ["secret words"] } })));
      writeFileSync(join(dir, "manifest.json"), JSON.stringify({ job: name, pages, trial, body: {}, captures }));
      return loadJob(dir);
    };
    const jobs = [write("fj-1", [PAGE], { version: "1.0.0" }), write("fj-2", [OTHER, PAGE], { version: "1.0.0" })];
    assert.deepEqual([jobs[0].release, jobs[0].backend, write("fj-3", [PAGE], null).release], ["1.0.0", "guidepup", "manifest"]);
    const printed = table(rowsOf(jobs));
    assert.equal(printed[2], "| 1.0.0 | guidepup | 18160 | 1 of 1 | none | none |");
    assert.doesNotMatch(printed.join("\n"), /secret/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a job with a second reading of a page on a box is refused, not counted from the first", () => {
  const twice = job([OTHER, PAGE], [before, entry({}), entry({ lists: { ...LISTS, transcript: ["b"] } })]);
  assert.throws(() => rowsOf([alone, twice]), /two readings of/);
});
