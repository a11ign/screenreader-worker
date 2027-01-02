/** What the memory guard (`browser-guard.ts`) is given and gives. Types only. */
import type { createBrowserMemoryWatch } from "./browser-memory.ts";

export type Watch = ReturnType<typeof createBrowserMemoryWatch>;
export type Mark = (event: string, info?: Record<string, unknown>) => void;
export type WorkerMemory = { rss: number; heapUsed: number; heapTotal: number; external: number; arrayBuffers: number };

export type BrowserGuardDependencies = {
  watch: Watch;
  /** Close surplus tabs of the capture browser. May throw: the browser may be gone. */
  closeTabs: () => Promise<unknown>;
  /** End the capture browser and anything still holding its image; resolves once it has gone. */
  endBrowser: () => Promise<unknown>;
  /** Kill stray capture-profile browser processes (what the boot hygiene does). */
  killStrays: () => Promise<unknown>;
  /** `os.freemem()` in MB. A syscall, so it is read live. */
  freeMemoryMb: () => number;
  /** `process.memoryUsage()` of the worker's own node process, in bytes (A11-1245). */
  workerMemory: () => WorkerMemory;
  floorMb: number;
  recoveryMs: number;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log: (line: string) => void;
  /** Where a diagnostic mark goes: the capture's own marks while one runs. */
  mark: Mark;
};
