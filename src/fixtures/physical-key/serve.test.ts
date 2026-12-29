// The server of A11-1130's measurement: what it serves, and what it writes down of `keys.html`'s keys.
import { afterAll, beforeAll, describe, expect, test } from "@rstest/core";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";

const SERVE = join(import.meta.dirname, "serve.ts");
const lists = mkdtempSync(join(tmpdir(), "physical-key-"));
let server: ChildProcess;
let port: number;

const freePort = () => new Promise<number>((resolve) => {
  const probe = createServer().listen(0, () => {
    const { port: free } = probe.address() as { port: number };
    probe.close(() => resolve(free));
  });
});

const at = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init);
const post = (path: string, body: string) => at(path, { method: "POST", body });
const written = (run: string) => readFileSync(join(lists, `${run}.jsonl`), "utf8");

beforeAll(async () => {
  port = await freePort();
  server = spawn(process.execPath, [SERVE, String(port), lists]);
  for (let tries = 0; tries < 200; tries += 1) {
    if (await at("/physical-key/keys.html").then(() => true, () => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("serve.ts did not start");
});

afterAll(() => {
  server.kill();
  rmSync(lists, { recursive: true, force: true });
});

describe("serve.ts", () => {
  test("serves a fixture as a page, with its query left out of the file's name", async () => {
    const page = await at("/physical-key/keys.html?run=own");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await page.text()).toContain("navigator.sendBeacon");
    expect((await at("/focus-place/keyed-slider.html")).status).toBe(200);
  });

  test("a file that is not there is a 404, and nothing above the fixtures is read", async () => {
    expect((await at("/physical-key/absent.html")).status).toBe(404);
    expect((await at("/%2e%2e/server.ts")).status).toBe(404);
  });

  test("each key sent is a line of its run's list", async () => {
    expect((await post("/keys?run=own", `{"n":0}`)).status).toBe(204);
    await post("/keys?run=own", `{"n":1}`);
    await post("/keys?run=guide-pup2", `{"n":2}`);
    expect(written("own")).toBe(`{"n":0}\n{"n":1}\n`);
    expect(written("guide-pup2")).toBe(`{"n":2}\n`);
  });

  test("a run name is stripped to letters, digits and dashes, and none is `unnamed`", async () => {
    await post("/keys?run=..%2FUp", "a");
    await post("/keys", "b");
    await post("/keys?run=%2F", "c");
    expect(written("Up")).toBe("a\n");
    expect(written("unnamed")).toBe("b\nc\n");
  });

  test("only a POST to /keys is written down", async () => {
    expect((await at("/keys?run=got")).status).toBe(404);
    expect((await post("/physical-key/keys.html", "x")).status).toBe(200);
    expect(() => written("got")).toThrow("ENOENT");
  });

  // The boxes are other machines, so the loopback address alone would serve none of them.
  const outside = Object.values(networkInterfaces()).flat().find((face) => face?.family === "IPv4" && !face.internal);
  test.skipIf(!outside)("answers on the host's own network address", async () => {
    expect((await fetch(`http://${outside!.address}:${port}/physical-key/keys.html`)).status).toBe(200);
  });

  test("without a port or a folder it says how to run it", async () => {
    for (const args of [[], ["1"]]) {
      const child = spawn(process.execPath, [SERVE, ...args]);
      let said = "";
      child.stderr.on("data", (chunk) => { said += chunk; });
      const status = await new Promise((resolve) => child.on("close", resolve));
      expect(status).toBe(1);
      expect(said).toContain("usage: serve.ts <port> <folder for the lists>");
    }
  });
});
