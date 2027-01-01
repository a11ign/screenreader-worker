/**
 * THE STRUCTURE SELF-CHECK (A11-711): a page with structure whose sweeps found none of it is a FAILED capture.
 * The first fixture is the v0.22.5 shape: census `heading: 3, link: 12`, every sweep `browseModeNotEstablished`,
 * every structure list empty. screenreader-fleet's `gate-report` fixture is the same shape.
 */
import { strict as assert } from "node:assert";
import { test } from "@rstest/core";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createDiagnostics } from "./capture-pure.ts";
import { faultCode, FAULT } from "./capture-faults.ts";
import { isLocallyRecoverable } from "./worker-recovery.ts";
import { failIfStructureSweepsSkipped } from "./structure-self-check.ts";

const fixture = (name: string) => JSON.parse(readFileSync(resolve(import.meta.dirname, "fixtures/structure-self-check", `${name}.json`), "utf8"));

function run(name: string) {
  const { structure, diagnostics } = fixture(name);
  const diag = createDiagnostics(diagnostics);
  let thrown: unknown = null;
  try { failIfStructureSweepsSkipped(structure, diag); } catch (error) { thrown = error; }
  const mark = diag.entries.find((entry) => entry.event === "structureSelfCheck");
  return { thrown, mark };
}

const FAILS = ["v0225-skipped-empty", "skipped-but-structure", "swept-but-empty"];
const PASSES = ["no-structure-on-page", "census-not-counted", "healthy", "some-skipped-some-found"];

for (const name of FAILS) {
  test(`${name}: fails the capture as structure-sweeps-skipped`, () => {
    const { thrown } = run(name);
    assert.equal(faultCode(thrown), "structure-sweeps-skipped");
    assert.equal(faultCode(thrown), FAULT.STRUCTURE_SWEEPS_SKIPPED);
  });
}

for (const name of PASSES) {
  test(`${name}: passes`, () => {
    assert.equal(run(name).thrown, null);
  });
}

test("the v0.22.5 message names the census, the sweeps and the empty structure", () => {
  const message = (run("v0225-skipped-empty").thrown as Error).message;
  assert.match(message, /3 headings and 12 links/);
  assert.match(message, /all 6 structure sweeps stopped browseModeNotEstablished and the structure is empty/);
});

test("every case writes the structureSelfCheck mark, pass or fail", () => {
  for (const name of [...FAILS, ...PASSES]) assert.equal(run(name).mark?.checked, true, name);
  assert.deepEqual(
    { ...run("v0225-skipped-empty").mark, event: undefined, atMs: undefined },
    { event: undefined, atMs: undefined, checked: true, hasStructure: true, allSweepsSkipped: true, structureFound: 0, behindModal: null });
  assert.equal(run("census-not-counted").mark?.hasStructure, false);
});

test("the fault is not recoverable: a failed capture, not a retried one", () => {
  assert.equal(isLocallyRecoverable(run("v0225-skipped-empty").thrown), false);
});

test("modal-only (page 18605's shape): still fails, and says the page behind the modal is inert", () => {
  const { thrown, mark } = run("modal-only");
  assert.equal(faultCode(thrown), FAULT.STRUCTURE_SWEEPS_SKIPPED, "a modal-held page is not turned into a pass");
  const message = (thrown as Error).message;
  assert.match(message, /the page has 1 headings and 1 links, but the structure is empty/);
  assert.match(message, / 0 headings and 81 links are behind an open modal dialog/);
  assert.match(message, /only its own 1 headings and 1 links are reachable/);
  assert.deepEqual(mark?.behindModal, { heading: 0, link: 81, linkCounted: 0 });
});

test("a failure with no modal keeps its message free of the modal reason", () => {
  const { thrown, mark } = run("swept-but-empty");
  assert.doesNotMatch((thrown as Error).message, /modal dialog/);
  assert.equal(mark?.behindModal, null);
});

test("A11-848: a native modal's counted links behind it are taken off, so the reachable number is the dialog's own", () => {
  const diag = createDiagnostics([
    { event: "pageState", heading: 1, link: 5, behindModal: { heading: 0, link: 4, linkCounted: 3 } },
    { event: "sweep", type: "link", found: 0, prevStop: "exhausted" },
  ]);
  assert.throws(() => failIfStructureSweepsSkipped({ links: [] }, diag), /4 links are behind an open modal dialog.*its own 1 headings and 2 links are reachable/);
});

test("A11-1244: a sealing modal with no heading or link of its own fails when nothing was read, as a native modal does", () => {
  const diag = createDiagnostics([
    { event: "pageState", heading: 0, link: 0, behindModal: { heading: 0, link: 2, linkCounted: 0 } },
    { event: "sweep", type: "link", found: 0, prevStop: "exhausted" },
  ]);
  assert.throws(() => failIfStructureSweepsSkipped({ links: [] }, diag), /all of them sealed off/);
});

const sealedEmpty = (behindModal: object | null, { link = 0, formFields = [] as string[] } = {}) => {
  const diag = createDiagnostics([
    { event: "pageState", heading: 0, link, behindModal },
    { event: "sweep", type: "link", found: 0, prevStop: "exhausted" },
  ]);
  return () => failIfStructureSweepsSkipped({ links: [], formFields }, diag);
};
const INERT_SEAL = { heading: 0, link: 4, linkCounted: 0 };

test("A11-1244: an aria-modal seal with the rest inert and nothing read fails, as a native modal does", () => {
  assert.throws(sealedEmpty(INERT_SEAL), /the page has headings or links, all of them sealed off, but the structure is empty.*4 links are behind/);
});

test("A11-1244: the same page with the dialog's button read passes, and no modal and no counts passes", () => {
  assert.doesNotThrow(sealedEmpty(INERT_SEAL, { formFields: ["Accept, button"] }));
  assert.doesNotThrow(sealedEmpty(null));
  assert.doesNotThrow(sealedEmpty({ heading: 0, link: 0, linkCounted: 0 }));
});

test("A11-1244: the native shape, its links counted, still fails", () => {
  assert.throws(sealedEmpty({ heading: 0, link: 4, linkCounted: 4 }, { link: 4 }), /the page has 0 headings and 4 links/);
});
