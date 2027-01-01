// The worker's code hash is computed on the guest (server.ts) and on the host (check-worker-code.mjs), and
// the two must cover identical files in an identical order or the comparison is meaningless.
//
// It used to be two literal lists kept in step by a comment saying "must match server.ts codeVersion()
// exactly", plus a third derived by regex in deploy-worker.mjs. That held until a new worker file was added and
// only one list learned about it: the deploy check then reported a worker as up to date while it was running a
// different version of that file. The first test below was written to catch that.
//
// `worker-files.ts` now defines the list once and all three import it, so divergence is no longer possible to
// express — a better fix than checking for it. What is still worth asserting is that nobody reintroduces a
// second copy, and that the list actually covers what the guest runs.
//
// Note what may not be imported here: `server.ts` needs guidepup, which refuses to import without a
// screen reader. It does NOT bind a port on import — that was true before the `IS_MAIN` guard and the
// claim outlived it, repeated in six files. Verified 2026-09-05: it imports cleanly on macOS with
// nothing listening. `check-worker-code.mjs` runs its
// check on import, so those two are read as TEXT. `worker-files.ts` is a bare constant and safe to import,
// which is the point of it being its own module.
import { test } from "@rstest/core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { posix, resolve } from "node:path";

import { WORKER_FILES } from "./worker-files.ts";

const LITERAL_LIST = /for \(const file of \[["']/;

test("there is exactly ONE definition of the worker file list, and one hasher", () => {
  // A reintroduced literal is the regression: two lists that must agree, kept in step by hope.
  // The two fleet-side files (`check-worker-code.mjs`, `deploy-worker.mjs`) were checked here while this package shared a
  // repository with `worker-fleet`. They moved to their own repository, which owns the half of this claim that reads them.
  for (const path of ["src/server.ts"]) {
    const source = readFileSync(resolve(process.cwd(), path), "utf8");
    assert.ok(!LITERAL_LIST.test(source),
      `${path} has its own literal worker-file list again. Import WORKER_FILES from worker-files.ts — a `
      + `second copy is how a file came to deploy without the parity check noticing.`);
    // Either the shared list or the shared hasher, by relative path OR by package name — the fleet imports it
    // as `@a11ign/screenreader-worker` since M6 put those scripts in their own package. What matters is that it
    // comes from the one definition, not how it is spelled.
    assert.match(source, /worker-files\.ts|code-version\.ts|@a11ign\/screenreader-worker/,
      `${path} should get the worker file list, or the hash itself, from the shared module`);

    // AND it must not compute the hash ITSELF. The assertion above only proved the shared module was
    // imported for something -- deploy-worker.mjs imported it for WORKER_FILES and then hand-rolled its
    // own sha256 over raw bytes, satisfying this test while `codeVersion()` normalises CRLF. A worker
    // whose repo was git-cloned on Windows therefore hashed differently on the two sides and the deploy
    // verification reported STALE for ever: measured 31979b551b7a2cfa against 22822b7a3a08969c.
    //
    // "One hasher" is the claim in this test's own name; this is the half that enforces it.
    assert.ok(!/createHash\s*\(/.test(source),
      `${path} builds its own hash. Call codeVersion() from code-version.ts instead — a second `
      + `implementation of the comparison is a second chance for the two sides to disagree, and the `
      + `whole purpose of this check is that they agree.`);
  }
});

test("the hash covers every worker source file the guest runs", () => {
  // A new .mjs in this package that the worker runs but nobody hashes is invisible to
  // `npm run worker:code` — the only check that a deploy actually landed. It must follow imports
  // TRANSITIVELY: capture-faults.ts is imported by capture-core, not by server.ts, so a check that only
  // looked at server.ts's own imports would have missed it and reported a stale guest as fresh.
  const hashed = new Set(WORKER_FILES);
  const seen = new Set<string>();
  const queue = ["server.ts"];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(resolve(process.cwd(), "src", file), "utf8");
    // Into folders too (A11-1126): `own-nvda/` was never followed, so a file of it could deploy unhashed.
    for (const [, specifier] of source.matchAll(/from "(\.\.?\/[\w./-]+\.ts)"/g)) {
      const imported = posix.join(posix.dirname(file), specifier!);
      assert.ok(hashed.has(imported), `${file} imports ${imported} but it is not in the code-version hash`);
      queue.push(imported);
    }
  }
  // Guard the guard: if the walk stopped following imports it would pass having examined almost nothing.
  assert.ok(seen.size >= 5, `the import walk only reached ${seen.size} file(s); it is not following imports`);

  // NAMED, not just counted. A threshold on `seen.size` would still pass if the walk reached five
  // UNRELATED files and missed both of these — a count is where an investigation stops, and it is where
  // a false confirmation stops too. `capture-core.ts` split into these plus itself on 2026-09-05; this
  // asserts the walk actually followed capture-core.ts's two new imports rather than happening to clear
  // the threshold some other way. Mutation-checked: removing either from `worker-files.ts` fails this
  // assertion by name, not just the generic "imports X but it is not in the hash" one two lines up.
  assert.ok(seen.has("capture-setup.ts") && seen.has("capture-probes.ts"),
    `the import walk from server.ts did not reach both of capture-core.ts's 2026-09-05 split targets `
    + `(reached: ${[...seen].sort().join(", ")}) — capture-setup.ts and capture-probes.ts would then `
    + `be able to drift from the hash with nothing here noticing`);
});

test("the list contains itself, so a change to it is deployed", () => {
  // `worker-files.ts` is a file the guest runs. If it were absent from its own list, editing it would change
  // no hash — `worker:code` would report every worker current while they served the old list.
  assert.ok(WORKER_FILES.includes("worker-files.ts"));
  assert.equal(new Set(WORKER_FILES).size, WORKER_FILES.length, "a duplicate would be hashed twice");
});
