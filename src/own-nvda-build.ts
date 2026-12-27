/**
 * Says which build of OUR NVDA's add-on it is shown, and whether this release takes it (A11-1060). The fleet's deploy
 * runs the built file of the release installed on the box, so the answer is the release's own and control keeps no rule.
 *
 *     node dist/own-nvda-build.mjs          the install on this box, where the worker would look for it
 *     node dist/own-nvda-build.mjs --list   a build's `*.files.sha256` on stdin, for a build that is not on the box yet
 *
 * One line of JSON and exit 0 whenever it has an answer; exit 1 with the reason on stderr when it cannot answer.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { faultCode, FAULT } from "./capture-faults.ts";
import { errorText } from "./error-text.ts";
import { isEntryPoint } from "./is-entry-point.ts";
import { BUILDS, lackedBy, type AddonBuild, type Need } from "./own-nvda/builds.ts";
import { ownNvdaInstall } from "./screen-reader-backend.ts";

/** Where the add-on is in a build, as its file list writes it. */
const ADDON_FOLDER = "userConfig/addons/nvdaSpeechStream";

export interface Verdict {
  /** Whether our NVDA is on this box; `null` for a list, where the box was not looked at. */
  installed: boolean | null;
  accepted: boolean | null;
  found: string | null;
  /** The newest listed build this release takes. */
  needed: string;
  lacks: Need[] | null;
}

const named = (build: AddonBuild) => `run ${build.run} (commit ${build.commit})`;

function neededBuild(): string {
  return named([...BUILDS].reverse().find((build) => lackedBy(build).length === 0)!);
}

/** One `<sha256>  <path>` line per file of the add-on, in any order. The rest of the build holds compile times. */
export function fingerprintOf(lines: readonly string[]): string {
  return createHash("sha256").update([...lines].sort().map((line) => `${line}\n`).join("")).digest("hex");
}

function judged(installed: boolean | null, lines: readonly string[]): Verdict {
  const fingerprint = fingerprintOf(lines);
  const build = BUILDS.find((listed) => listed.fingerprint === fingerprint);
  if (!build) return { installed, accepted: false, found: `an unlisted build (add-on ${fingerprint.slice(0, 12)})`, needed: neededBuild(), lacks: null };
  const lacks = lackedBy(build);
  return { installed, accepted: lacks.length === 0, found: named(build), needed: neededBuild(), lacks };
}

/** A list copied through Windows may start with a byte-order mark and end its lines with CRLF. */
export function verdictOfList(list: string): Verdict {
  const lines = list.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.includes(`  ${ADDON_FOLDER}/`));
  if (lines.length === 0) throw new Error(`the list names no file under ${ADDON_FOLDER}`);
  return judged(null, lines);
}

function installedLines(installDir: string): string[] {
  const addon = join(installDir, ...ADDON_FOLDER.split("/"));
  const files = readdirSync(addon, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  if (files.length === 0) throw new Error(`there is no add-on file in ${addon}`);
  return files.map((file) => {
    const path = join(file.parentPath, file.name);
    const sha256 = createHash("sha256").update(readFileSync(path)).digest("hex");
    return `${sha256}  ${relative(installDir, path).split(sep).join("/")}`;
  });
}

/** `null` where the folder can be read and holds no `nvda.exe`, or is not there. A folder that cannot be read throws. */
function installFolder(env: Record<string, string | undefined>): string | null {
  if (!env.A11Y_OWN_NVDA_DIR && !env.LOCALAPPDATA) throw new Error("neither A11Y_OWN_NVDA_DIR nor LOCALAPPDATA is set, so there is no folder to look in");
  try {
    return ownNvdaInstall(env).installDir;
  } catch (error) {
    if (faultCode(error) !== FAULT.OWN_NVDA_NOT_INSTALLED) throw error;
    // The worker's refusal reads the same for a folder it may not look into, and that is not an absent install.
    // The default folder is `ownNvdaInstall`'s: the unreadable-folder test fails if the two differ.
    assertReadableIfThere(env.A11Y_OWN_NVDA_DIR || join(env.LOCALAPPDATA!, "a11ign", "own-nvda"));
    return null;
  }
}

function assertReadableIfThere(folder: string): void {
  try {
    readdirSync(folder);
    statSync(join(folder, "nvda.exe"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export function verdictOfInstall(env: Record<string, string | undefined> = process.env): Verdict {
  const folder = installFolder(env);
  if (folder === null) return { installed: false, accepted: null, found: null, needed: neededBuild(), lacks: null };
  return judged(true, installedLines(folder));
}

async function standardInput(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(args: string[]): Promise<void> {
  if (args.length > 1 || (args.length === 1 && args[0] !== "--list")) throw new Error(`the only argument is --list, got ${args.join(" ")}`);
  const verdict = args.length === 1 ? verdictOfList(await standardInput()) : verdictOfInstall();
  process.stdout.write(`${JSON.stringify(verdict)}\n`);
}

if (isEntryPoint(import.meta.url, process.argv[1])) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`own-nvda-build: ${errorText(error)}\n`);
    process.exitCode = 1;
  });
}
