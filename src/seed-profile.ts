/**
 * A browser profile no capture has used (A11-1046).
 *
 * One SEED for each browser version is made by opening `about:blank` in a new profile and closing it, so it never
 * sees another page. An empty profile is not used: it shows Edge's first-run window (`browser-profile.ts`). Each
 * capture gets its own copy in a folder that is never used again.
 *
 * The folders are children of the browser's profile root, so everything that finds the capture browser's processes by
 * that root (the memory watch, the profile release) finds these too. No Windows call is made here.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { errorText } from "./error-text.ts";

const SEEDS = "seed";
const CAPTURES = "captures";
/** Raised when what a seed holds changes, so that a box does not go on copying one made before. */
const SEED_STATE = 2;

/** A version string as one folder name: a browser that reports none still gets one seed. */
const folderName = (version: string) => version.replace(/[^\w.-]/g, "_") || "unknown";

/**
 * The seed for this browser version, made when there is none. A seed is made under another name and renamed when it is
 * whole, so a half-made one is never copied. `make` leaves a closed profile in the folder it is given.
 */
export async function ensureSeed({ root, version, make }: { root: string; version: string; make: (dir: string) => Promise<void> }): Promise<string> {
  const seed = join(root, SEEDS, `${folderName(version)}.${SEED_STATE}`);
  if (existsSync(seed)) return seed;
  const making = `${seed}.making`;
  await rm(making, { recursive: true, force: true });
  await mkdir(making, { recursive: true });
  await make(making);
  await rename(making, seed);
  return seed;
}

/** A copy of the seed in a folder that has not existed before. Without a seed the folder is new and empty. */
export async function newProfile({ root, seed, id = randomUUID }: { root: string; seed: string | null; id?: () => string }): Promise<string> {
  const dir = join(root, CAPTURES, id());
  if (existsSync(dir)) throw new Error(`the capture profile ${dir} already exists, so it is not one no capture has used`);
  await mkdir(dir, { recursive: true });
  if (seed) await cp(seed, dir, { recursive: true });
  return dir;
}

/** Delete a capture's profile. A failure is returned, not thrown: `removeLeftovers` tries again at boot. */
export async function removeProfile(dir: string, remove = (path: string) => rm(path, { recursive: true, force: true })): Promise<string | null> {
  try {
    await remove(dir);
    return null;
  } catch (error) {
    return errorText(error);
  }
}

/** At boot: every capture folder an earlier worker could not delete. Returns how many were deleted and how many are left. */
export async function removeLeftovers(root: string, remove?: (path: string) => Promise<void>): Promise<{ removed: number; failed: number }> {
  const captures = join(root, CAPTURES);
  const names = existsSync(captures) ? await readdir(captures) : [];
  const failures = await Promise.all(names.map((name) => removeProfile(join(captures, name), remove)));
  const failed = failures.filter((failure) => failure !== null).length;
  return { removed: names.length - failed, failed };
}
