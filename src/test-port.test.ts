/** The port rule of the test files, asked by processes of their own, as two test files at once do (A11-1258). */
import assert from "node:assert/strict";
import { type ChildProcess,spawn } from "node:child_process";
import { once } from "node:events";
import { type AddressInfo,createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

import { onTestFinished, test } from "@rstest/core";

import { claimPort } from "./test-port.ts";

const RULE = pathToFileURL(join(import.meta.dirname, "test-port.ts")).href;

/** A process that claims a port from `from` on, and holds it until it is ended. */
async function claimer(from: number) {
  const script = `const { claimPort } = await import(${JSON.stringify(RULE)}); console.log(await claimPort(${from})); process.stdin.resume();`;
  const child: ChildProcess = spawn(process.execPath, ["--input-type=module", "--eval", script], { stdio: ["pipe", "pipe", "inherit"] });
  const ended = once(child, "exit");
  const end = async () => { child.kill("SIGKILL"); await ended; };
  onTestFinished(end);
  assert.ok(child.stdout);
  const [line] = await once(createInterface({ input: child.stdout }), "line");
  return { port: Number(line), end };
}

const FROM = 15_000;

test("two processes that ask from the same port at once get two different ports", async () => {
  const [first, second] = await Promise.all([claimer(FROM), claimer(FROM)]);
  assert.notEqual(first.port, second.port);
});

test("the DevTools port of this test file is claimed: a process that asks from it gets another", async () => {
  const mine = Number(process.env.A11Y_CDP_PORT);
  assert.ok(mine >= 10_000, `this file was given a port, ${mine}`);
  const other = await claimer(mine);
  assert.notEqual(other.port, mine);
});

test("a claim ends with its process, so the port can be claimed again", async () => {
  const first = await claimer(FROM + 100);
  await first.end();
  const second = await claimer(FROM + 100);
  assert.equal(second.port, first.port);
});

test("a port that something else listens on is passed over", async () => {
  const from = await claimPort(FROM + 200) + 1;
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(from, "127.0.0.1", resolve));
  onTestFinished(() => { server.close(); });
  assert.notEqual(await claimPort(from), (server.address() as AddressInfo).port);
});

test("a claim does not keep its process from ending", async () => {
  const script = `const { claimPort } = await import(${JSON.stringify(RULE)}); await claimPort(${FROM + 300});`;
  const child = spawn(process.execPath, ["--input-type=module", "--eval", script], { stdio: "inherit", timeout: 20_000 });
  const [code] = await once(child, "exit");
  assert.equal(code, 0);
});
