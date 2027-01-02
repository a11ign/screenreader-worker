/**
 * A11-1250: the only element of a type that sits where the caret is. The real `sweepEveryStructuralType`, its real walks and
 * guard, over a fake NVDA whose quick navigation, like NVDA's, never reaches the element the caret is in. No NVDA runs here,
 * so this says nothing about the words a real one speaks.
 */
import assert from "node:assert/strict";

import { beforeEach, rs, test } from "@rstest/core";

import { sweepEveryStructuralType } from "./capture-probes.ts";
import { createDiagnostics, failedObservation } from "./capture-pure.ts";
import type { Command, HoldEscape, Line, Mark, World } from "./only-item-under-the-caret.types.ts";
import { readOnlyLine } from "./sweep-only-line.ts";

const world = rs.hoisted(() => {
  const state: World = { lines: [], caret: 0, log: [], census: {}, isLineReadFailing: false, lineReads: 0, escapes: 0 };
  const TYPES: Record<string, string> = { Heading: "heading", Landmark: "landmark", Link: "link", FormField: "form field", List: "list", Frame: "frame", Graphic: "graphic" };
  const keyboardCommands: Record<string, Command> = { readLine: "line" };
  for (const [name, type] of Object.entries(TYPES)) {
    keyboardCommands[`moveToPrevious${name}`] = { type, by: -1 };
    keyboardCommands[`moveToNext${name}`] = { type, by: 1 };
  }
  const textAt = (at: number) => state.lines[at]?.text ?? "";
  const readLine = () => {
    state.lineReads += 1;
    if (state.isLineReadFailing) throw new Error("no answer");
    state.log.push(textAt(state.caret));
  };
  const move = ({ type, by }: Exclude<Command, "line">) => {
    const further = state.lines.map((line, at) => ({ line, at })).filter(({ line, at }) => (at - state.caret) * by > 0 && line.is?.includes(type));
    const found = by === 1 ? further[0] : further.at(-1);
    state.caret = found?.at ?? state.caret;
    state.log.push(found ? textAt(found.at) : `no ${by === 1 ? "next" : "previous"} ${type}`);
  };
  const nvda = {
    keyboardCommands,
    press: async (key: string) => {
      switch (key) {
        case "Escape": { state.escapes += 1; break; }
        case "Control+Home": { state.caret = 0; break; }
        case "Control+End": { state.caret = state.lines.length - 1; break; }
      }
    },
    perform: async (command: Command) => (command === "line" ? readLine() : move(command)),
    lastSpokenPhrase: async () => state.log.at(-1) ?? "",
    spokenPhraseLog: async () => [...state.log],
    readingMode: { current: async () => "browse" },
  };
  return { state, nvda };
});

rs.mock("./capture-setup.ts", () => ({
  nvda: world.nvda,
  ensureGuidepup: async () => undefined,
  withTimeout: <T>(promise: Promise<T>) => promise,
  errMsg: (error: Error) => error.message,
  anchorToTop: async (holdEscape?: HoldEscape) => {
    if (!(await holdEscape?.())) await world.nvda.press("Escape");
    await world.nvda.press("Control+Home");
  },
  waitForSpeechQuiet: async () => ({ quiet: true, waitedMs: 0, reads: 1, readFailures: 0 }),
  waitForBufferQuiet: async () => ({ quiet: true, waitedMs: 0 }),
  NAV_TIMEOUT_MS: 1000, QUERY_TIMEOUT_MS: 1000, STATE_POLL_MS: 1,
}));

rs.mock("./browser-session.ts", () => ({
  readOpenDialog: async () => ({ open: false, name: null }),
  openPageSession: () => {
    const focus = { hasFocus: true, crossOrigin: false, tag: "body", type: "", role: "", editable: false };
    return { evaluate: async () => focus, send: async () => ({ result: { value: { focus, scroll: null, waitedMs: 0 } } }), close: () => undefined };
  },
  domCensus: async () => ({ ...world.state.census }),
  readLiveTextSnapshot: async () => null,
  installLiveTextLog: async () => true,
  readLiveTexts: async () => [],
}));

beforeEach(() => { Object.assign(world.state, { lines: [], caret: 0, log: [], census: {}, isLineReadFailing: false, lineReads: 0, escapes: 0 }); });

/** A census that counts nothing. */
const NOTHING = { heading: 0, landmark: 0, link: 0, graphic: 0, formField: 0, tabbable: 0 };

/** The Escapes the sweeps of these `lines` send under this `census`, which is put back to nothing after. */
async function escapesFor(lines: Line[], census: Partial<typeof NOTHING>) {
  world.state.escapes = 0;
  await sweep(lines, census);
  return world.state.escapes;
}

/** Sweeps the page of these `lines` and this `census`, with the caret at its end as `runProbeSequence` leaves it. */
async function sweep(lines: Line[], census: Partial<typeof NOTHING>) {
  Object.assign(world.state, { lines, caret: lines.length - 1, census: { ...NOTHING, ...census } });
  const structure = { headings: [], landmarks: [], formFields: [], graphics: [], links: [], lists: [], tableCells: [], frames: [] } as Parameters<typeof sweepEveryStructuralType>[0]["structure"];
  const diag = createDiagnostics();
  const observed: Parameters<typeof sweepEveryStructuralType>[0]["observed"] = {};
  await sweepEveryStructuralType({ structure, diag, observed, deadline: Date.now() + 60_000, trips: { count: 0, performMs: 0, logMs: 0, quietMs: 0, itemMs: 0 } });
  const marks = diag.entries as Mark[];
  const mark = (type: string) => marks.find((entry) => entry.event === "sweep" && entry.type === type) ?? {};
  return { structure, observed, mark };
}

test("a form-field list whose only field is the page's last line holds it, and does not say complete without it", async () => {
  const { structure, mark } = await sweep(
    [{ text: "link, Home", is: ["link"] }, { text: "link, Shop", is: ["link"] }, { text: "Search:, edit", is: ["form field"] }],
    { link: 2, formField: 1, tabbable: 3 });
  assert.deepEqual(structure.formFields, ["Search:, edit"]);
  assert.equal(mark("formField").forward, "fromTop");
});

test("quick navigation F also reaches buttons, so a page with tab stops and no form field is asked from the top too", async () => {
  const { structure } = await sweep([{ text: "Welcome" }, { text: "Subscribe, button", is: ["form field"] }], { tabbable: 1 });
  assert.deepEqual(structure.formFields, ["Subscribe, button"]);
});

test("a landmark that holds where the landmark sweep starts is listed", async () => {
  const { structure, mark } = await sweep([{ text: "Welcome" }, { text: "contentinfo landmark, Imprint", is: ["landmark"] }], { landmark: 1 });
  assert.deepEqual(structure.landmarks, ["contentinfo landmark, Imprint"]);
  assert.equal(mark("landmark").forward, "fromTop");
});

test("a landmark sweep that found something keeps its walk from where the caret is", async () => {
  const { mark } = await sweep([{ text: "banner landmark, Shop", is: ["landmark"] }, { text: "Welcome" }], { landmark: 1 });
  assert.equal(mark("landmark").forward, "fromHere");
});

for (const [type, channel, line] of [
  ["link", "links", "same page, link, Privacy"],
  ["heading", "headings", "heading, level 1, Welcome"],
  ["graphic", "graphics", "graphic, A red bicycle"],
] as const) {
  test(`a page that is one ${type} lists it, in the words of the line NVDA read`, async () => {
    const { structure, observed, mark } = await sweep([{ text: line, is: [type] }], { [type]: 1 });
    assert.deepEqual(structure[channel], [line]);
    assert.equal(mark(type).head, "line");
    assert.equal(mark(type).found, 1);
    assert.equal(observed?.[channel]?.complete, true);
    assert.equal(world.state.lineReads, 1);
  });
}

test("a line that does not name the type adds no row: the census may count what NVDA does not hold", async () => {
  const { structure, mark } = await sweep([{ text: "Read about our linking policy, link text" }], { link: 1 });
  assert.deepEqual(structure.links, []);
  assert.equal(mark("link").nextStop, "exhausted");
  assert.equal(mark("link").head, "unknown");
  assert.equal(world.state.lineReads, 1);
});

test("a line read that fails adds no row, says why on the mark, and the list is not complete", async () => {
  world.state.isLineReadFailing = true;
  const { structure, observed, mark } = await sweep([{ text: "link, Privacy", is: ["link"] }], { link: 1 });
  assert.deepEqual(structure.links, []);
  assert.equal(mark("link").nextStop, "error");
  assert.equal((mark("link").nextError as Error).message, "no answer");
  assert.deepEqual(observed?.links, failedObservation(undefined, { step: "the links walk, forward, after 0 steps", message: "no answer" }, false));
});

test("no line is read for a type the census does not count, nor for a form field", async () => {
  const { structure, mark } = await sweep([{ text: "Search:, edit", is: ["form field"] }], { formField: 1, tabbable: 1 });
  assert.deepEqual(structure.formFields, []);
  assert.equal(mark("formField").forward, "fromTop");
  assert.equal(world.state.lineReads, 0);
});

test("a page with no form field and no tab stop keeps the tail check", async () => {
  const { mark } = await sweep([{ text: "Welcome" }], {});
  assert.equal(mark("formField").forward, "tail");
  assert.equal(mark("landmark").forward, "fromHere");
});

test("a speech log that could not be read makes the line unread, never a row made of earlier speech", async () => {
  const logs = [undefined, ["link, Home"]];
  const walked = { forward: "fromTop" as const, prevOutcome: { stop: "exhausted" }, nextOutcome: { stop: "exhausted" } };
  const io = { mustStop: () => null, anchorTop: async () => undefined, spoken: async () => logs.shift(), pressReadLine: async () => null };
  assert.deepEqual(await readOnlyLine({ type: "link", walked, rows: 0, census: 1 }, io), { unread: { stop: "error", error: "the speech log could not be read" } });
});

test("the walks from the top and the line read added here send no Escape while NVDA is in browse mode: it would reach the page", async () => {
  const lines = [{ text: "link, Home", is: ["link"] }];
  assert.equal(await escapesFor(lines, { link: 1, landmark: 1, formField: 1 }), await escapesFor(lines, {}));
});

test("the line is asked for only for an empty, counted heading, link or graphic sweep that walked from the top", async () => {
  const walked = { forward: "fromTop" as const, prevOutcome: { stop: "exhausted" }, nextOutcome: { stop: "exhausted" } };
  const asked = { type: "link", walked, rows: 0, census: 1 };
  const io = { mustStop: () => null, anchorTop: async () => undefined, spoken: async () => [], pressReadLine: async () => null };
  assert.deepEqual(await readOnlyLine(asked, io), {}, "the line is asked for");
  for (const other of [{ type: "formField" }, { census: 0 }, { walked: { ...walked, forward: "fromHere" as const } }]) {
    assert.equal(await readOnlyLine({ ...asked, ...other }, io), null, JSON.stringify(other));
  }
});

test("a line read the sweep's guard refuses is unread, so the list is not complete", async () => {
  const walked = { forward: "fromTop" as const, prevOutcome: { stop: "exhausted" }, nextOutcome: { stop: "exhausted" } };
  const io = { mustStop: () => null, anchorTop: async () => undefined, spoken: async () => [], pressReadLine: async () => "refused" as const };
  assert.deepEqual(await readOnlyLine({ type: "link", walked, rows: 0, census: 1 }, io), { unread: { stop: "browseModeNotEstablished" } });
});
