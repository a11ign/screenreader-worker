import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import { afterAll, expect, test } from "@rstest/core";

import { lastLineNodes, nodeAtOffset } from "./last-line-nodes.ts";
import type { TestElement } from "./last-line-nodes.types.ts";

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
const said = (phrase: string, now: object | null, more: object = {}) =>
  ({ phrase, from: { tree: { now, buffers: [], cut: { documentFull: 0, sessionFull: 0 }, ...more } } });

const record = {
  event: "ownNvdaRecord",
  steps: [
    { key: "h", utterances: [said("one", { buffer: 1, offset: 0 }, { buffers: [{ number: 1, packed }] })] },
    { key: "h", utterances: [said("two", { buffer: 1, offset: 4 })] },
    { key: "h", utterances: [said("three", null)] },
    { key: "h", utterances: [said("", { buffer: 1, offset: 0 }), said("four", { buffer: null, offset: 5 }, { cut: { documentFull: 2, sessionFull: 0 } })] },
    { key: "k", utterances: [said("five", { buffer: 9, offset: 0 })] },
    { key: "k", utterances: [{ phrase: "six" }] },
  ],
  late: [{ ...said("blank", { buffer: 1, offset: 10 }), afterStep: 5 }, { ...said("before", null), afterStep: -1 }],
};
const capture = { capture: { diagnostics: [record] } };

test("the last three lines of each run of the same key, each with its node or why it has none", () => {
  expect(lastLineNodes(capture).map(({ key, line, node, why }) => [key, line, node?.uniqueID ?? why])).toEqual([
    ["h", "two", "-4"],
    ["h", "three", "NVDA had no ready buffer"],
    ["h", "four", 'a bound left the buffer out: {"documentFull":2,"sessionFull":0}'],
    ["k", "five", "the record does not hold buffer 9"],
    ["k", "six", "no tree was recorded with this line"],
    ["k", "blank", "the offset is past the buffer's end"],
  ]);
});

test("a capture our NVDA did not read is said to be one", () => {
  expect(() => lastLineNodes({ diagnostics: [] })).toThrow("no ownNvdaRecord");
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
