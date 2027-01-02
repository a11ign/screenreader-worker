import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import { afterAll, expect, test } from "@rstest/core";

import { lastLineNodes, nodeAtOffset } from "./last-line-nodes.ts";
import type { Mark, Place, TestElement } from "./last-line-nodes.types.ts";

const control = ({ id, role, tag, extra = "" }: TestElement, inner: string) =>
  `<control controlIdentifier_docHandle="7" controlIdentifier_ID="${id}" isBlock="1" IAccessible::role="${role}" IAccessible2::attribute_tag="${tag}" ${extra}>${inner}</control>`;
const text = (words: string) => `<text isBlock="0" language="en">${words}</text>`;

/** In UTF-16 units: "A<" is 2, a character outside the basic plane as its two halves 2, "mid" 3 and "end" 3. */
const HEADING = control({ id: -2, role: "34", tag: "h1" }, text('A&lt;<unich value="55357" /><unich value="56832" />'));
const LINK = control({ id: -4, role: "30", tag: "a", extra: 'name="a&gt;b"' }, text("mid"));
const FOOTER = control({ id: -3, role: "86", tag: "footer", extra: 'IAccessible2::attribute_xml-roles="contentinfo"' }, LINK);
const LAST = control({ id: -5, role: "41", tag: "p" }, text("end"));
const MARKUP = control({ id: -1, role: "15", tag: "#document" }, HEADING + FOOTER + LAST);

const heading = { role: "34", tag: "h1", uniqueID: "-2" };
const document = { role: "15", tag: "#document", uniqueID: "-1" };

test.each([
  ["the first character", 0, "-2"],
  ["the second half of a character outside the basic plane", 3, "-2"],
  ["a node in the middle, after that character", 4, "-4"],
  ["its last character", 6, "-4"],
  ["the last node", 9, "-5"],
])("the node at %s", (_where, offset, id) => {
  expect(nodeAtOffset(MARKUP, offset)?.uniqueID).toBe(id);
});

test("a node is named by role, tag and unique ID, with its ancestors from the document down", () => {
  expect(nodeAtOffset(MARKUP, 0)).toEqual({ ...heading, ancestors: [document] });
  expect(nodeAtOffset(MARKUP, 4)).toEqual({ role: "30", tag: "a", uniqueID: "-4", ancestors: [document, { role: "86 contentinfo", tag: "footer", uniqueID: "-3" }] });
  expect(nodeAtOffset(MARKUP, 10)).toBeNull();
});

const packed = deflateSync(Buffer.from(MARKUP)).toString("base64");

/** A line, `phrase`, as the record keeps it, with `more` in its tree. `before` is where the cursor stood as the key's script found it, not where the line is. */
const said = (phrase: string, before: object | null, more: object = {}) =>
  ({ phrase, from: { tree: { before, now: before, buffers: [], cut: { documentFull: 0, sessionFull: 0 }, ...more } } });
const at = (offset: number) => ({ buffer: 1, offset });
const step = (key: string, ...utterances: object[]) => ({ key, utterances });

const record = {
  event: "ownNvdaRecord",
  steps: [
    step("h", said("one", at(9), { buffers: [{ number: 1, packed }] })),
    step("h", said("two", at(0))),
    step("h", said("three", at(4))),
    step("h", said("four", { error: "the buffer went" })),
    step("k", said("", { buffer: null, offset: 5 }), said("five", { buffer: null, offset: 5 }, { cut: { documentFull: 2, sessionFull: 0 } })),
    step("k", said("six", { buffer: 9, offset: 0 })),
    step("k", said("seven", null)),
    step("ctrl+home", said("top", at(10)), { phrase: "untraced" }),
    step("d", said("last", at(0))),
  ],
  late: [{ ...said("blank", null), afterStep: 6 }, { ...said("before", null), afterStep: -1 }],
};
const capture = { capture: { diagnostics: [record] } };

/** What a place says: its `node`'s ID, or `why` there is none. */
const nodeOf = ({ node, why = node?.uniqueID }: Place) => why;

test("the last three lines of each run of the same key, each with the node it was said from and the node its key went to", () => {
  expect(lastLineNodes(capture).map((line) => [line.key, line.line, nodeOf(line), nodeOf(line.wentTo)])).toEqual([
    ["h", "two", "-2", "-4"],
    ["h", "three", "-4", "NVDA could not read the buffer: the buffer went"],
    ["h", "four", "NVDA could not read the buffer: the buffer went", 'a bound left the buffer out: {"documentFull":2,"sessionFull":0}'],
    ["k", "six", "the record does not hold buffer 9", "no later key recorded where NVDA went with this line"],
    ["k", "seven", "no tree was recorded with this line", "the offset is past the buffer's end"],
    ["k", "blank", "no tree was recorded with this line", "the offset is past the buffer's end"],
    ["ctrl+home", "top", "the offset is past the buffer's end", "-2"],
    ["ctrl+home", "untraced", "no tree was recorded with this line", "-2"],
    ["d", "last", "-2", "no later key recorded where NVDA went with this line"],
  ]);
});

test("a line of a step reads a buffer that came with that step's late speech", () => {
  const steps = [step("h", said("one", null)), step("h", said("two", at(0)))];
  const late = [{ ...said("late", null, { buffers: [{ number: 1, packed }] }), afterStep: 1 }];
  const lines = lastLineNodes({ diagnostics: [{ event: "ownNvdaRecord", steps, late } as Mark] });
  expect(lines[0]?.wentTo.node?.uniqueID).toBe("-2");
});

test("a buffer sent with speech from before the first step is read, and a step with no utterances is a silent one", () => {
  const steps = [{ key: "h" }, step("h", said("one", null)), step("h", said("two", at(0)))];
  const late = [{ ...said("early", null, { buffers: [{ number: 1, packed }] }), afterStep: -1 }];
  const [first] = lastLineNodes({ diagnostics: [{ event: "ownNvdaRecord", steps, late } as Mark] });
  expect(first).toMatchObject({ line: "one", step: 1, wentTo: { node: { uniqueID: "-2" } } });
});

test("what the bounds left out is added up as the capture goes", () => {
  const cut = { cut: { documentFull: 2 } };
  const steps = [step("h", said("one", null, cut)), step("h", said("two", { offset: 0 }, cut))];
  const [first] = lastLineNodes({ diagnostics: [{ event: "ownNvdaRecord", steps } as Mark] });
  expect(first?.wentTo.why).toBe('a bound left the buffer out: {"documentFull":4}');
});

test("a line whose node is in a buffer the record does not hold says so", () => {
  const steps = [step("h", said("one", null)), step("h", said("two", { buffer: 9, offset: 0 }))];
  const [first] = lastLineNodes({ diagnostics: [{ event: "ownNvdaRecord", steps } as Mark] });
  expect(first?.wentTo.why).toBe("the record does not hold buffer 9");
});

test("a capture our NVDA did not read is said to be one", () => {
  expect(() => lastLineNodes({ diagnostics: [] })).toThrow("no ownNvdaRecord");
  expect(() => lastLineNodes({})).toThrow("no ownNvdaRecord");
});

const folder = mkdtempSync(join(tmpdir(), "last-line-nodes-"));
afterAll(() => { rmSync(folder, { recursive: true, force: true }); });

test("run as a script, it prints one line of JSON for each traced line", () => {
  const file = join(folder, "capture.json");
  writeFileSync(file, JSON.stringify(capture));
  const script = join(import.meta.dirname, "last-line-nodes.ts");
  const printed = execFileSync(process.execPath, [script, file], { encoding: "utf8" });
  const rows = printed.trim().split("\n");
  expect(rows.map((row): unknown => JSON.parse(row))).toEqual(lastLineNodes(capture));
});
