/** A11-1161: which DevTools calls are still open, over a stand-in socket. */
import { afterEach, beforeEach, test } from "@rstest/core";
import assert from "node:assert/strict";
import { forgetAbandonedCdpCalls, forgetCdpCalls, openCdpCalls, openCdpSocket } from "./cdp-calls.ts";

class StandInSocket extends EventTarget {
  sent: string[] = [];
  closed = false;
  send(data: string) { this.sent.push(data); }
  close() { this.closed = true; }
  reply(message: unknown) { this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(message) })); }
}

const real = globalThis.WebSocket;
beforeEach(() => { globalThis.WebSocket = StandInSocket as unknown as typeof WebSocket; forgetCdpCalls(); });
afterEach(() => { globalThis.WebSocket = real; });

const open = () => {
  const socket = openCdpSocket("ws://stand-in");
  return { socket, standIn: socket as unknown as StandInSocket };
};
const call = (socket: WebSocket, id: number, method: string, extra: object = {}) => socket.send(JSON.stringify({ id, method, params: { url: "https://secret.example" }, ...extra }));
const listed = () => openCdpCalls().first.map(({ method, waiting }) => [method, waiting]);

test("a call is listed by its method until its reply comes, and the message is sent unchanged", () => {
  const { socket, standIn } = open();
  call(socket, 1, "Page.enable");
  call(socket, 2, "Page.navigate");
  call(socket, 2, "Runtime.evaluate", { sessionId: "S" });
  assert.equal(standIn.sent.length, 3);
  assert.match(standIn.sent[1]!, /secret\.example/);
  standIn.reply({ method: "Page.loadEventFired" });
  standIn.reply({ id: 2, result: {} });
  assert.deepEqual(listed(), [["Page.enable", true], ["Runtime.evaluate", true]]);
  standIn.reply({ id: 2, sessionId: "S", result: {} });
  assert.deepEqual(listed(), [["Page.enable", true]]);
  assert.doesNotMatch(JSON.stringify(openCdpCalls()), /secret/);
});

test("a call the worker stopped waiting for stays listed until the port next answers", () => {
  const abandoned = open();
  const still = open();
  call(abandoned.socket, 1, "Accessibility.getFullAXTree");
  call(still.socket, 1, "Runtime.evaluate");
  abandoned.socket.close();
  assert.equal(abandoned.standIn.closed, true);
  assert.deepEqual(listed(), [["Accessibility.getFullAXTree", false], ["Runtime.evaluate", true]]);
  still.standIn.dispatchEvent(new Event("close"));
  assert.deepEqual(listed(), [["Accessibility.getFullAXTree", false], ["Runtime.evaluate", false]]);
  forgetAbandonedCdpCalls();
  assert.deepEqual(openCdpCalls(), { count: 0, first: [] });
});

test("the record names the 20 oldest, counts them all, and keeps no more than a bounded list", () => {
  const { socket } = open();
  for (let id = 1; id <= 250; id += 1) call(socket, id, "Runtime.evaluate");
  socket.send("not a message");
  call(socket, 251, "a method that is page text");
  const calls = openCdpCalls();
  assert.equal(calls.count, 250);
  assert.equal(calls.first.length, 20);
});
