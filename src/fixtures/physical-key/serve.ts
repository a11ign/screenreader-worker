// Serves `src/fixtures/` to a box and writes down what `keys.html` sends, one file a run (A11-1130).
// Usage: node src/fixtures/physical-key/serve.ts <port> <folder for the lists>
import { appendFile, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, normalize } from "node:path";

const [port, lists] = process.argv.slice(2);
if (!port || !lists) throw new Error("usage: serve.ts <port> <folder for the lists>");
const root = join(import.meta.dirname, "..");

createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://fixtures");
  if (request.method === "POST" && url.pathname === "/keys") {
    const run = (url.searchParams.get("run") ?? "").replace(/[^a-z0-9-]/gi, "") || "unnamed";
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      void appendFile(join(lists, `${run}.jsonl`), `${body}\n`).then(() => response.writeHead(204).end());
    });
    return;
  }
  // `normalize` of a path that starts with `/` cannot climb above it, so nothing outside `root` is read.
  readFile(join(root, normalize(url.pathname))).then(
    (page) => response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page),
    () => response.writeHead(404).end(),
  );
}).listen(Number(port), "0.0.0.0");
