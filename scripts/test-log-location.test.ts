import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, relative, isAbsolute } from "node:path";
import { describe, expect, it } from "@rstest/core";

const repositoryRoot = dirname(import.meta.dirname);

describe("the test run's server log", () => {
  it("is redirected by A11Y_SERVER_LOG", () => {
    expect(process.env.A11Y_SERVER_LOG).toBeTruthy();
  });

  it("lives in a folder that exists (createLogWriter swallows a failed append)", () => {
    expect(existsSync(dirname(process.env.A11Y_SERVER_LOG as string))).toBe(true);
  });

  it("lives outside the repository", () => {
    const rel = relative(repositoryRoot, process.env.A11Y_SERVER_LOG as string);
    expect(rel.startsWith("..") || isAbsolute(rel)).toBe(true);
  });
});

it("git ignores the worker's box errors file, and its half-written copy", () => {
  const written = ["box-errors.json", "box-errors.json.tmp"];
  const ignored = execFileSync("git", ["check-ignore", "--no-index", ...written], { cwd: join(import.meta.dirname, ".."), encoding: "utf8" });
  expect(ignored.trim().split("\n")).toEqual(written);
});
