// A11-1046: one seed per browser version, and a profile folder for each capture that no other has used.
import { afterEach, beforeEach, expect, test } from "@rstest/core";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureSeed, newProfile, removeLeftovers, removeProfile } from "./seed-profile.ts";

let root = "";
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "seed-profile-")); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

const make = (made: string[]) => async (dir: string) => { made.push(dir); writeFileSync(join(dir, "first-run"), "seen"); };

test("a seed is made once for a version, and again for another", async () => {
  const made: string[] = [];
  const first = await ensureSeed({ root, version: "152.0", make: make(made) });
  expect(await ensureSeed({ root, version: "152.0", make: make(made) })).toBe(first);
  expect(await ensureSeed({ root, version: "153.0", make: make(made) })).not.toBe(first);
  expect(made).toHaveLength(2);
});

test("a seed made before a seed held what it holds now is not copied", async () => {
  mkdirSync(join(root, "seed", "152.0"), { recursive: true });
  const made: string[] = [];
  const seed = await ensureSeed({ root, version: "152.0", make: make(made) });
  expect(made).toHaveLength(1);
  expect(seed).not.toBe(join(root, "seed", "152.0"));
});

test("a seed whose making failed is not copied: the next ask makes a whole one", async () => {
  await expect(ensureSeed({ root, version: "1", make: async (dir) => { writeFileSync(join(dir, "half"), ""); throw new Error("no page"); } })).rejects.toThrow("no page");
  const seed = await ensureSeed({ root, version: "1", make: make([]) });
  expect(existsSync(join(seed, "half"))).toBe(false);
});

test("each capture gets its own copy, and a folder that exists is never used", async () => {
  const seed = await ensureSeed({ root, version: "1", make: make([]) });
  const one = await newProfile({ root, seed });
  const two = await newProfile({ root, seed });
  expect(one).not.toBe(two);
  expect(readFileSync(join(two, "first-run"), "utf8")).toBe("seen");
  await newProfile({ root, seed, id: () => "same" });
  await expect(newProfile({ root, seed, id: () => "same" })).rejects.toThrow("already exists");
});

test("a profile that would not delete is reported, and deleted at the next boot", async () => {
  const kept = await newProfile({ root, seed: null });
  const locked = async () => { throw new Error("EBUSY"); };
  expect(await removeProfile(kept, locked)).toBe("EBUSY");
  expect(await removeLeftovers(root, locked)).toEqual({ removed: 0, failed: 1 });
  expect(await removeLeftovers(root)).toEqual({ removed: 1, failed: 0 });
  expect(existsSync(kept)).toBe(false);
});
