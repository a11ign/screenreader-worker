// Starts `serve.ts` on a free port for its two tests, and answers once it serves (A11-1130).
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";

export const SERVE = join(import.meta.dirname, "serve.ts");

const freePort = () => new Promise<number>((resolve) => {
  const probe = createServer().listen(0, () => {
    const { port } = probe.address() as { port: number };
    probe.close(() => resolve(port));
  });
});

export async function startServer(lists: string): Promise<{ server: ChildProcess; port: number }> {
  const port = await freePort();
  const server = spawn(process.execPath, [SERVE, String(port), lists]);
  for (let tries = 0; tries < 200; tries += 1) {
    if (await fetch(`http://127.0.0.1:${port}/physical-key/keys.html`).then((reply) => reply.ok, () => false)) return { server, port };
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  server.kill();
  throw new Error("serve.ts did not start");
}
