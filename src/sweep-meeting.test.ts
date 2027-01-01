/** A11-804: where a forward walk from the top meets the backward walk. Pure. */
import { strict as assert } from "node:assert";

import { test } from "@rstest/core";

import { findMeeting, maybeRepeatedRows, sameElement, watchMeeting } from "./sweep-meeting.ts";

const links = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `Link ${from + i}`);
const reversed = (from: number, to: number) => links(from, to).reverse();

test("two announcements are the same element when equal or when one ends with the other after a comma", () => {
  assert.equal(sameElement("Link 1", "Link 1"), true);
  assert.equal(sameElement("list, with 5 items, Link 1", "Link 1"), true);
  assert.equal(sameElement("Link 1", "navigation landmark, Link 1"), true);
  assert.equal(sameElement("Link 11", "Link 1"), false);
  assert.equal(sameElement("MyLink 1", "Link 1"), false);
});

test("a run of 4 distinct names agrees with the census: met at the right place", () => {
  const backward = reversed(32, 79);
  const forward = links(0, 35);
  assert.deepEqual(findMeeting({ backward, forward, census: 80 }), { met: true, run: 4, start: 32 });
  assert.equal(findMeeting({ backward, forward: forward.slice(0, 35), census: 80 }).met, false, "3 steps of the run are not enough");
});

test("without a census, 10 steps with 8 names are needed", () => {
  const backward = reversed(50, 99);
  assert.equal(findMeeting({ backward, forward: links(0, 58), census: null }).met, false);
  assert.deepEqual(findMeeting({ backward, forward: links(0, 59), census: null }), { met: true, run: 10, start: 50 });
});

test("a run of one repeated name, however long, is never met", () => {
  const same = Array.from({ length: 30 }, () => "Read more");
  assert.equal(findMeeting({ backward: same, forward: same, census: 30 }).met, false);
  assert.equal(findMeeting({ backward: same, forward: same, census: null }).met, false);
});

test("a wrong or missing census never meets on a run shorter than 4", () => {
  const backward = reversed(10, 57);
  for (const census of [null, 0, 58, 10_000]) {
    assert.equal(findMeeting({ backward, forward: links(0, 12), census }).met, false, String(census));
  }
  // a census that agrees still needs 4 steps
  assert.equal(findMeeting({ backward, forward: links(0, 12), census: 58 }).met, false);
  assert.equal(findMeeting({ backward, forward: links(0, 13), census: 58 }).met, true);
});

test("a census that disagrees by more than 1 does not shorten the run", () => {
  assert.equal(findMeeting({ backward: reversed(32, 79), forward: links(0, 40), census: 90 }).met, false);
  assert.equal(findMeeting({ backward: reversed(32, 79), forward: links(0, 40), census: 81 }).met, true);
});

test("a header menu that repeats the footer menu's 7 links does not meet, and the walk goes on past it", () => {
  const menu = ["Home", "About", "Pricing", "Docs", "Blog", "Jobs", "Contact"];
  // backward walk: ... body, then the footer menu read bottom to top; it stopped at the footer menu's first link
  const body = links(1, 40);
  const backward = [...menu].reverse();
  const forward = [...menu, ...body];
  assert.equal(findMeeting({ backward, forward: forward.slice(0, 7), census: 300 }).met, false);
  assert.equal(findMeeting({ backward, forward, census: 300 }).met, false);
});

test("several 'Read more' links: only the run in exact order meets", () => {
  const page = links(0, 79).map((name, i) => ([10, 33, 36, 40].includes(i) ? "Read more" : name));
  const backward = page.slice(32).reverse();
  const forward = page.slice(0, 36);
  assert.deepEqual(findMeeting({ backward, forward, census: 80 }), { met: true, run: 4, start: 32 });
});

test("an overlap of 3 is not met and its rows are marked", () => {
  const backward = reversed(45, 92);
  const forward = links(0, 47);
  assert.equal(findMeeting({ backward, forward, census: 93 }).met, false);
  const rows = [...backward, ...forward.map((name, i) => (i >= 45 ? `list, with 9 items, ${name}` : name))];
  assert.deepEqual(maybeRepeatedRows(rows, backward.length, backward), [48 + 45, 48 + 46, 48 + 47]);
});

test("the watch removes the rows its run recorded and keeps those before it", () => {
  const backward = reversed(32, 79);
  const rows = [...backward];
  const watch = watchMeeting({ backward, census: 80, rowsAtStart: rows.length });
  let met = false;
  for (let i = 0; i < 48 && !met; i++) {
    rows.push(i >= 32 ? `list, with 9 items, Link ${i}` : `Link ${i}`);
    met = watch.hear(rows.at(-1)!, rows.length);
  }
  assert.equal(met, true);
  assert.deepEqual(watch.settle(rows), { met: true, run: 4, rowsRemoved: 4, maybeRepeated: [] });
  assert.deepEqual(rows, [...backward, ...links(0, 31)]);
});
