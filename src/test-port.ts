/**
 * The one port rule of the test files (A11-1258): a port is claimed, so that no two test processes that are alive ask for the
 * same one. Not a test, and not deployed.
 *
 * A port made from the process id was shared by two processes whose ids differed by a file's offset, or by the modulus, and
 * one test then drove another's browser. A Chromium whose port is taken does not exit: it says so and stays.
 */
import { createServer, type Server } from "node:net";

/** With the claims above them, the ports stay below Linux's ephemeral ones. */
const FIRST = 10_000;
const COUNT = 10_000;
/** A claim on a port is a listener this far above it, which the system closes when the process ends. */
const CLAIM_ABOVE = COUNT;

/** A server on `port`, `null` when something else listens there. */
const listening = (port: number) => new Promise<Server | null>((resolve, reject) => {
  const server = createServer();
  server.once("error", (error: NodeJS.ErrnoException) => { if (error.code === "EADDRINUSE") resolve(null); else reject(error); });
  server.listen(port, "127.0.0.1", () => resolve(server));
});

const closed = (server: Server) => new Promise((resolve) => server.close(resolve));

/** The first port from `from` on that can be claimed, held until this process ends. */
export async function claimPort(from = FIRST + (process.pid % COUNT)): Promise<number> {
  for (let step = 0; step < COUNT; step += 1) {
    const port = FIRST + ((from - FIRST + step) % COUNT);
    if (await claimed(port)) return port;
  }
  throw new Error(`no port from ${FIRST} to ${FIRST + COUNT - 1} can be claimed`);
}

/** Whether `port` is now this process's: claimed by no other, and with nothing listening on it. */
async function claimed(port: number) {
  const claim = await listening(port + CLAIM_ABOVE);
  if (!claim) return false;
  claim.unref();
  const free = await isFree(port);
  if (!free) await closed(claim);
  return free;
}

async function isFree(port: number) {
  const probe = await listening(port);
  if (probe) await closed(probe);
  return probe !== null;
}
