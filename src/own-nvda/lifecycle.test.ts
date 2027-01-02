// Our NVDA's start and stop (A11-814, step 4), against a fake process and a fake add-on on a real loopback socket.
import { afterEach, beforeEach, describe, expect, test } from "@rstest/core";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type NvdaProcess, type OwnNvda, type OwnNvdaOptions, startOwnNvda, type System, windowsSystem } from "./lifecycle.ts";

const VERSION = "2026.3.2";
const SETTINGS = join("addons", "nvdaSpeechStream", "globalPlugins", "nvdaSpeechStream", "settings.json");

class FakeProcess extends EventEmitter implements NvdaProcess {
  gone = false;
  kills = 0;
  pid: number | undefined;
  unkillable = false;
  onExit: () => void = () => {};

  constructor(pid: number | undefined) {
    super();
    this.pid = pid;
  }

  kill(): boolean {
    this.kills += 1;
    if (!this.unkillable) this.exit(null, "SIGKILL");
    return true;
  }

  exit(code: number | null, signal: string | null = null): void {
    if (this.gone) return;
    this.gone = true;
    this.onExit();
    setImmediate(() => this.emit("exit", code, signal));
  }
}

/** What the fake NVDA and its add-on do. */
interface Behaviour {
  startsAfterMs?: number;
  hello?: (token: string) => object | null;
  quitHangs?: boolean;
  unkillable?: boolean;
  spawnFails?: boolean;
  spawnThrows?: "--config-path" | "--quit";
  exitsAfterMs?: number;
}

const goodHello = () => ({ v: 2, type: "hello", nvda: VERSION });

class FakeSystem implements System {
  readonly spawned: { executable: string; args: string[]; process: FakeProcess }[] = [];
  readonly tokens: string[] = [];
  readonly killedPids: number[] = [];
  /** PID to executable, for processes this system did not start. */
  readonly others = new Map<number, string>();
  cannotAsk = false;
  private readonly servers: Server[] = [];
  private readonly sockets = new Set<Socket>();
  behaviour: Behaviour;

  constructor(behaviour: Behaviour = {}) {
    this.behaviour = behaviour;
  }

  spawn(executable: string, args: string[]): NvdaProcess {
    if (args[0] === this.behaviour.spawnThrows) throw new Error("spawn UNKNOWN");
    const child = new FakeProcess(this.behaviour.spawnFails ? undefined : 1000 + this.spawned.length);
    this.spawned.push({ executable, args, process: child });
    if (args[0] === "--quit") this.quit(child);
    else if (this.behaviour.spawnFails) setImmediate(() => child.emit("error", new Error("spawn ENOENT")));
    else this.startNvda(child, args[1] as string);
    return child;
  }

  async processPath(pid: number): Promise<string | null> {
    if (this.cannotAsk) throw new Error("cannot tell what the PID runs");
    return this.others.get(pid) ?? null;
  }

  killPid(pid: number): void {
    this.killedPids.push(pid);
    this.others.delete(pid);
  }

  get nvda(): FakeProcess {
    return (this.spawned.find((s) => s.args[0] === "--config-path") as { process: FakeProcess }).process;
  }

  close(): void {
    for (const socket of this.sockets) socket.destroy();
    for (const server of this.servers) server.close();
  }

  private quit(quitter: FakeProcess): void {
    if (this.behaviour.quitHangs) return;
    this.nvda.exit(0);
    quitter.exit(0);
  }

  private startNvda(child: FakeProcess, configDir: string): void {
    child.unkillable = this.behaviour.unkillable ?? false;
    const settings = JSON.parse(readFileSync(join(configDir, SETTINGS), "utf8")) as { port: number; token: string };
    this.tokens.push(settings.token);
    const server = createServer((socket) => this.serve(socket, settings.token));
    this.servers.push(server);
    const listening = setTimeout(() => server.listen(settings.port, "127.0.0.1"), this.behaviour.startsAfterMs ?? 0);
    child.onExit = () => {
      clearTimeout(listening);
      server.close();
      for (const socket of this.sockets) socket.destroy();
    };
    if (this.behaviour.exitsAfterMs !== undefined) setTimeout(() => child.exit(3), this.behaviour.exitsAfterMs);
  }

  private serve(socket: Socket, token: string): void {
    this.sockets.add(socket);
    socket.on("error", () => {});
    socket.once("data", (line) => {
      const auth = JSON.parse(line.toString()) as { type: string; token: string };
      if (auth.type !== "auth" || auth.token !== token) return void socket.destroy();
      const hello = (this.behaviour.hello ?? goodHello)(token);
      if (hello) socket.write(`${JSON.stringify(hello)}\n{"after":1}\n`);
    });
  }
}

let root: string;
let options: OwnNvdaOptions;
const systems: FakeSystem[] = [];

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "own-nvda-"));
  const installDir = join(root, "install");
  mkdirSync(join(installDir, "userConfig", SETTINGS, ".."), { recursive: true });
  writeFileSync(join(installDir, "userConfig", "nvda.ini"), "schemaVersion = 22\n");
  options = {
    installDir,
    stateDir: join(root, "state"),
    expectedVersion: VERSION,
    port: await freePort(),
    startTimeoutMs: 3000,
    quitTimeoutMs: 100,
    killTimeoutMs: 100,
  };
});

afterEach(() => {
  for (const system of systems.splice(0)) system.close();
  rmSync(root, { recursive: true, force: true });
});

function fake(behaviour: Behaviour = {}): FakeSystem {
  const system = new FakeSystem(behaviour);
  systems.push(system);
  return system;
}

/** What is left in the state folder: nothing, after a session that ended well. */
const left = () => readdirSync(options.stateDir);

describe("start", () => {
  test("starts nvda.exe by absolute path with a new configuration folder for each session", async () => {
    const system = fake();
    const first = await startOwnNvda(options, system);
    const firstDir = system.spawned[0]?.args[1] as string;
    expect(system.spawned[0]?.executable).toBe(join(options.installDir, "nvda.exe"));
    expect(system.spawned[0]?.args).toEqual(["--config-path", firstDir, "--log-level", "20"]); // INFO, whatever the copied configuration says
    expect(readFileSync(join(firstDir, "nvda.ini"), "utf8")).toBe("schemaVersion = 22\n");
    expect(JSON.parse(readFileSync(join(firstDir, SETTINGS), "utf8"))).toEqual({ commands: true, port: options.port, token: system.tokens[0] });
    await first.stop();

    const again = fake();
    const second = await startOwnNvda(options, again);
    expect(again.spawned[0]?.args[1]).not.toBe(firstDir);
    expect(again.tokens[0]).not.toBe(system.tokens[0]);
    await second.stop();
  });

  test("writes the add-on's treeRecording setting for a session asked to record the tree, and only for it (A11-1258)", async () => {
    const system = fake();
    const nvda = await startOwnNvda({ ...options, treeRecording: true }, system);
    const written = join(system.spawned[0]?.args[1] as string, SETTINGS);
    const settings: unknown = JSON.parse(readFileSync(written, "utf8"));
    expect(settings).toEqual({ commands: true, port: options.port, token: system.tokens[0], treeRecording: true });
    await nvda.stop();
  });

  test("hands over the connection the hello came on, with what followed it", async () => {
    const nvda = await startOwnNvda(options, fake());
    expect(nvda.channel.hello.nvda).toBe(VERSION);
    expect(nvda.channel.unread).toBe('{"after":1}\n');
    expect(nvda.channel.socket.isPaused()).toBe(true);
    await nvda.stop();
  });

  test("waits for a slow start without blocking the event loop", async () => {
    let ticks = 0;
    const ticker = setInterval(() => (ticks += 1), 50);
    const nvda = await startOwnNvda(options, fake({ startsAfterMs: 600 }));
    clearInterval(ticker);
    expect(ticks).toBeGreaterThan(5);
    await nvda.stop();
  });

});

describe("a start that fails", () => {
  const notReady: [string, Behaviour["hello"]][] = [
    ["an open port that says nothing", () => null],
    ["a protocol 1 hello", () => ({ v: 1, type: "hello", nvda: VERSION })],
    ["a first line that is not a hello", () => ({ v: 2, type: "speech" })],
  ];
  test.each(notReady)("is not ready on %s, and ends what it started", async (_name, hello) => {
    const system = fake({ hello });
    await expect(startOwnNvda({ ...options, startTimeoutMs: 500 }, system)).rejects.toThrow("not ready in 500 ms");
    expect(system.nvda.gone).toBe(true);
    expect(left()).toEqual([]);
  });

  test("refuses another NVDA version at once", async () => {
    const system = fake({ hello: () => ({ v: 2, type: "hello", nvda: "2026.1.1" }) });
    await expect(startOwnNvda({ ...options, startTimeoutMs: 60_000 }, system)).rejects.toThrow("NVDA is 2026.1.1, expected 2026.3.2");
    expect(system.nvda.gone).toBe(true);
    expect(left()).toEqual([]);
  });

  test("fails as soon as NVDA leaves, not at the deadline", async () => {
    const system = fake({ hello: () => null, exitsAfterMs: 300 });
    await expect(startOwnNvda({ ...options, startTimeoutMs: 60_000 }, system)).rejects.toThrow("left while starting: code 3");
    expect(left()).toEqual([]);
  });

  test("names why nvda.exe did not start", async () => {
    await expect(startOwnNvda(options, fake({ spawnFails: true }))).rejects.toThrow("spawn ENOENT");
    expect(left()).toEqual([]);
  });

  test("leaves no folder behind when the spawn throws at once", async () => {
    await expect(startOwnNvda(options, fake({ spawnThrows: "--config-path" }))).rejects.toThrow("spawn UNKNOWN");
    expect(left()).toEqual([]);
  });

  test("keeps why the start failed when the cleanup fails too", async () => {
    const system = fake({ hello: () => null, unkillable: true });
    await expect(startOwnNvda({ ...options, startTimeoutMs: 300 }, system)).rejects.toThrow(/not ready in 300 ms.*cleaning up failed.*still running/);
    expect(left()).toContain("nvda-process.json");
    system.nvda.unkillable = false;
    system.nvda.kill();
  });

  test("refuses a relative install folder before starting anything", async () => {
    const system = fake();
    await expect(startOwnNvda({ ...options, installDir: "nvda" }, system)).rejects.toThrow("not an absolute path");
    expect(system.spawned).toEqual([]);
  });
});

describe("stop", () => {
  const quits = (system: FakeSystem) => system.spawned.filter((s) => s.args[0] === "--quit");

  test("asks NVDA to quit and removes the session's folder", async () => {
    const system = fake();
    const nvda = await startOwnNvda(options, system);
    expect(await nvda.stop()).toBe("quit");
    expect(await nvda.stop()).toBe("quit");
    expect(quits(system).map((s) => s.executable)).toEqual([join(options.installDir, "nvda.exe")]);
    expect(system.nvda.kills).toBe(0);
    expect(left()).toEqual([]);
  });

  test("kills the process it started when the quit hangs, and the quit with it", async () => {
    const system = fake({ quitHangs: true });
    const nvda = await startOwnNvda(options, system);
    expect(await nvda.stop()).toBe("killed");
    expect(system.nvda.kills).toBe(1);
    expect(quits(system)[0]?.process.gone).toBe(true);
    expect(system.killedPids).toEqual([]);
    expect(left()).toEqual([]);
  });

  test("fails, and keeps the record, when NVDA outlives the kill", async () => {
    const system = fake({ quitHangs: true, unkillable: true });
    const nvda = await startOwnNvda(options, system);
    await expect(nvda.stop()).rejects.toThrow("still running");
    expect(left()).toContain("nvda-process.json");
    system.nvda.unkillable = false;
    expect(await nvda.stop()).toBe("killed");
    expect(left()).toEqual([]);
  });

  test("kills what it started when the quit cannot even be spawned", async () => {
    const system = fake({ spawnThrows: "--quit" });
    const nvda = await startOwnNvda(options, system);
    expect(await nvda.stop()).toBe("killed");
    expect(system.nvda.kills).toBe(1);
    expect(left()).toEqual([]);
  });

  test("of a session that already left does not forget the next session's process", async () => {
    const first = fake();
    const crashed = await startOwnNvda(options, first);
    first.nvda.exit(1);
    await crashed.exited;
    first.close();
    const second = await startOwnNvda(options, fake());
    await crashed.stop();
    expect(left()).toContain("nvda-process.json");
    await second.stop();
    expect(left()).toEqual([]);
  });

  test("reports an NVDA that leaves in the middle of a step, and then sends no quit", async () => {
    const system = fake();
    const nvda: OwnNvda = await startOwnNvda(options, system);
    system.nvda.exit(1);
    expect(await nvda.exited).toEqual({ code: 1, signal: null });
    expect(await nvda.stop()).toBe("already-exited");
    expect(quits(system)).toEqual([]);
    expect(left()).toEqual([]);
  });
});

describe("a leftover of an earlier worker", () => {
  const executable = () => join(options.installDir, "nvda.exe");

  function leaveBehind(pid: number): string {
    const configDir = join(options.stateDir, "config-old");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(options.stateDir, "nvda-process.json"), JSON.stringify({ pid, executable: executable(), configDir }));
    return configDir;
  }

  test("is ended by its recorded PID when that PID still runs our nvda.exe", async () => {
    leaveBehind(77);
    const system = fake();
    system.others.set(77, executable().toUpperCase());
    const nvda = await startOwnNvda(options, system);
    expect(system.killedPids).toEqual([77]);
    expect(left()).not.toContain("config-old");
    await nvda.stop();
  });

  test("is left alone when the PID now runs something else", async () => {
    leaveBehind(77);
    const system = fake();
    system.others.set(77, "C:\\Program Files\\NVDA\\nvda.exe");
    const nvda = await startOwnNvda(options, system);
    expect(system.killedPids).toEqual([]);
    expect(left()).not.toContain("config-old");
    await nvda.stop();
  });

  test("stops the start when what the PID runs cannot be asked: nothing killed, nothing forgotten", async () => {
    leaveBehind(77);
    const system = fake();
    system.cannotAsk = true;
    await expect(startOwnNvda(options, system)).rejects.toThrow("cannot tell");
    expect(system.killedPids).toEqual([]);
    expect(system.spawned).toEqual([]);
    expect(left().sort()).toEqual(["config-old", "nvda-process.json"]);
  });

  test("never has a folder outside the state folder removed for it", async () => {
    mkdirSync(options.stateDir, { recursive: true });
    writeFileSync(join(options.stateDir, "nvda-process.json"), JSON.stringify({ pid: 77, executable: executable(), configDir: options.installDir }));
    const nvda = await startOwnNvda(options, fake());
    expect(readdirSync(options.installDir)).toContain("userConfig");
    await nvda.stop();
  });
});

describe("the Windows system", () => {
  test("starts a process with no shell, so its arguments arrive as written", async () => {
    const script = "process.exit(process.argv[1] === 'a b & $(c)' ? 0 : 1)";
    const child = windowsSystem().spawn(process.execPath, ["-e", script, "a b & $(c)"]);
    expect(await new Promise((resolve) => child.on("exit", resolve))).toBe(0);
  });

  test("reads what a PID runs, and keeps 'nothing' apart from 'could not ask'", async () => {
    const asked: string[] = [];
    const answering = (stdout: string) => windowsSystem(async (command) => (asked.push(command), { ok: true, stdout }));
    expect(await answering("C:\\nvda\\nvda.exe\r\n").processPath(12)).toBe("C:\\nvda\\nvda.exe");
    expect(await answering("").processPath(12)).toBeNull();
    expect(asked[0]).toMatch(/Get-Process -Id 12 .*exit 0$/);
    const failing = windowsSystem(async () => ({ ok: false, reason: "timed out", stdout: "" }));
    await expect(failing.processPath(12)).rejects.toThrow("cannot tell what PID 12 runs: timed out");
  });
});

// A11-1046: the debug log for timing a start, and how often a refusing port is asked.
test("a log file starts NVDA at debug level writing to it, and the spawn is announced before the hello", async () => {
  const system = new FakeSystem();
  systems.push(system);
  const logFile = join(root, "start.log");
  const seen: number[] = [];
  const nvda = await startOwnNvda({ ...options, logFile, onSpawned: () => seen.push(system.tokens.length) }, system);
  expect(system.spawned[0]!.args.slice(2)).toEqual(["--log-level", "10", "--log-file", logFile]);
  expect(seen).toHaveLength(1);
  await nvda.stop();
});

test("without a log file NVDA writes its default log at INFO: no speech, and no file of ours", async () => {
  const system = new FakeSystem();
  systems.push(system);
  const nvda = await startOwnNvda(options, system);
  expect(system.spawned[0]!.args.slice(2)).toEqual(["--log-level", "20"]);
  await nvda.stop();
});

test("a port that refuses is asked again after 50 ms, and one that answers wrongly after 200 ms", async () => {
  const waits: number[] = [];
  let helloes = 0;
  const system = Object.assign(new FakeSystem({ startsAfterMs: 100, hello: () => (helloes++ ? goodHello() : { type: "not yet" }) }), {
    pause: (ms: number) => { waits.push(ms); return new Promise((resolve) => setTimeout(resolve, ms)); },
  });
  systems.push(system);
  const nvda = await startOwnNvda(options, system);
  expect(waits.length).toBeGreaterThan(1);
  expect(new Set(waits.slice(0, -1))).toEqual(new Set([50]));
  expect(waits.at(-1)).toBe(200);
  await nvda.stop();
});
