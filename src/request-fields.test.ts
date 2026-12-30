/** A11-1160: the published list of request fields is what the REAL `POST /capture` reads from a request, no more and no fewer. */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { rs } from "@rstest/core";
import * as captureCore from "./capture-core.ts" with { rstest: "importActual" };
import * as desktopPrepare from "./desktop-prepare.ts" with { rstest: "importActual" };

rs.mock("./capture-core.ts", () => ({
  ...captureCore,
  captureWithNvda: async () => ({ transcript: ["words"], diagnostics: [] }),
  endCaptureBrowser: async () => undefined,
  prepareNextStart: async () => undefined,
  endPreparedStart: async () => undefined,
}));
rs.mock("./desktop-prepare.ts", () => ({ ...desktopPrepare, prepareDesktop: async () => undefined }));

import { server } from "./server.ts";
import { CAPTURE_REQUEST_FIELDS, FIELDS_WITHOUT_EFFECT } from "./request-fields.ts";

const MARK = "a11-1160-fields-read";

/** Sends one capture, and says which fields of its request the server asked for. */
async function fieldsRead(): Promise<Set<string>> {
  const read = new Set<string>();
  const parse = JSON.parse;
  JSON.parse = ((text: string, ...rest: []) => {
    const value = parse(text, ...rest) as Record<string, unknown>;
    if (value?.task !== MARK) return value;
    return new Proxy(value, { get: (target, key) => { if (typeof key === "string") read.add(key); return Reflect.get(target, key); } });
  }) as typeof JSON.parse;
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const { port } = server.address() as AddressInfo;
    const answer = await fetch(`http://127.0.0.1:${port}/capture`, { method: "POST", body: JSON.stringify({ url: "http://127.0.0.1/", task: MARK }) });
    assert.equal(answer.status, 200, await answer.text());
  } finally {
    JSON.parse = parse;
    server.close();
  }
  return read;
}

test("the list holds every field the server reads, and only those beside the ones said to do nothing", async () => {
  const read = await fieldsRead();
  assert.deepEqual([...read].filter((field) => !CAPTURE_REQUEST_FIELDS.includes(field)), [], "read by the server and not in the list");
  assert.deepEqual(CAPTURE_REQUEST_FIELDS.filter((field) => !read.has(field)), [...FIELDS_WITHOUT_EFFECT], "in the list and never read");
});

test("no field is listed twice, and a field that never existed is not listed", () => {
  assert.equal(new Set(CAPTURE_REQUEST_FIELDS).size, CAPTURE_REQUEST_FIELDS.length);
  assert.equal(CAPTURE_REQUEST_FIELDS.includes("maxMs"), false);
});
