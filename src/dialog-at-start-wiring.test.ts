// A11-698: the wiring of `dialogAtStart`: the capture marks it, and the census and the focus reset share its one rule.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { markDialogAtStart } from "./capture-core.ts";
import { DOM_CENSUS_EXPRESSION, FOCUS_RESET_EXPRESSION } from "./browser-session.ts";
import { FIND_OPEN_MODAL_SOURCE } from "./dialog-at-start.ts";

const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("markDialogAtStart marks what the page said", async () => {
  const marks: [string, unknown][] = [];
  await markDialogAtStart({ mark: (event: string, detail: unknown) => { marks.push([event, detail]); } } as never, async () => ({ open: true, name: "Sign up" }));
  assert.deepEqual(marks, [["dialogAtStart", { open: true, name: "Sign up" }]]);
});

test("an unreadable page marks open: null, never no dialog", async () => {
  const marks: [string, unknown][] = [];
  await markDialogAtStart({ mark: (event: string, detail: unknown) => { marks.push([event, detail]); } } as never, async () => null);
  assert.deepEqual(marks, [["dialogAtStart", { open: null, name: null }]]);
});

test("captureWithNvda's source marks dialogAtStart before the capture's phases (the seam test drives it for real)", () => {
  const source = stripComments(readFileSync(resolve(import.meta.dirname, "./capture-core.ts"), "utf8"));
  const start = source.indexOf("export async function captureWithNvda");
  const body = source.slice(start);
  const marked = body.indexOf("await markDialogAtStart(diag)");
  assert.ok(marked > 0, "captureWithNvda must call markDialogAtStart");
  assert.ok(marked < body.indexOf("runCapturePhases("), "the mark is taken before the capture's phases");
});

test("the census embeds the one modal rule, and the focus reset no longer reads it: the walk starts at the document (A11-724)", () => {
  assert.ok(DOM_CENSUS_EXPRESSION.includes(FIND_OPEN_MODAL_SOURCE), "census openDialog uses the shared rule");
  assert.ok(!FOCUS_RESET_EXPRESSION.includes("findOpenModal"), "the focus reset does not look for a modal to start in");
});
