import { describe, expect, test } from "@rstest/core";
import { FAULT, faultCode } from "./capture-faults.ts";
import { createDiagnostics } from "./capture-pure.ts";
import { FakeAddon, buffer } from "./own-nvda/fake-addon.ts";
import { ownNvdaSession } from "./own-nvda/session.ts";
import { failIfReadThroughUia } from "./read-through-uia.ts";
import { documentApisRead, readingWith } from "./screen-reader-backend.ts";
import { isLocallyRecoverable } from "./worker-recovery.ts";

const thrown = (frames: string[], documentApis: string[]) => {
  try {
    failIfReadThroughUia({ frames, documentApis }, createDiagnostics());
    return null;
  } catch (error) {
    return error;
  }
};

describe("a capture NVDA read through UIA (A11-1046)", () => {
  test("fails when NVDA answers the frame key that the document does not support it, and is made again", () => {
    for (const said of ["Not supported in this document", "not supported in this document. "]) {
      const error = thrown([said], []);
      expect(faultCode(error)).toBe(FAULT.READ_THROUGH_UIA);
      expect(isLocallyRecoverable(error)).toBe(true);
    }
  });

  test("fails when our add-on says so, whatever the frames hold", () => {
    expect(faultCode(thrown([], ["virtualBuffer", "uia"]))).toBe(FAULT.READ_THROUGH_UIA);
  });

  test("passes a page read from a virtual buffer, with or without frames", () => {
    expect(thrown([], [])).toBe(null);
    expect(thrown(["frame, Search, Not supported in this document"], ["virtualBuffer"])).toBe(null);
  });

  test("marks both signals on every capture", () => {
    const diag = createDiagnostics();
    failIfReadThroughUia({ frames: ["frame, Search"], documentApis: ["virtualBuffer"] }, diag);
    expect(diag.entries).toMatchObject([{ event: "documentReadThrough", documentApis: ["virtualBuffer"], framesUnsupported: false }]);
  });
});

describe("what our NVDA said it read through", () => {
  test("is each API of the capture's documents, once, and none of an earlier capture's", async () => {
    const addon = new FakeAddon();
    const session = ownNvdaSession({ installDir: "/nvda", stateDir: "/nvda-state", expectedVersion: "2026.3.2" }, { start: addon.start });
    await session.start();
    readingWith(session);
    for (const api of ["virtualBuffer", "uia", "uia", null]) addon.send({ ...buffer("ready"), api });
    await session.documentFocus!.mode();
    expect(documentApisRead()).toEqual(["virtualBuffer", "uia"]);
    session.beginCapture!({});
    expect(documentApisRead()).toEqual([]);
    readingWith(null);
    expect(documentApisRead()).toEqual([]);
  });
});
