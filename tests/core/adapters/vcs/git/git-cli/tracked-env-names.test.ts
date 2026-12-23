/** The git-backed `TrackedEnvNames` port over a real repository (bd tea-rags-mcp-rgogz). */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { gitTrackedEnvNames } from "../../../../../../src/core/adapters/vcs/index.js";

describe("gitTrackedEnvNames", () => {
  let root: string;
  const track = (files: Record<string, string>): void => {
    for (const [relPath, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, relPath)), { recursive: true });
      writeFileSync(join(root, relPath), text);
    }
    execFileSync("git", ["add", "-A"], { cwd: root });
  };
  const accounted = async (...names: string[]): Promise<string[]> =>
    [...(await gitTrackedEnvNames.accountedFor(root, names))].sort();

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "tracked-env-"));
    execFileSync("git", ["init", "-q"], { cwd: root });
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("finds a name as a whole word in code, config and tests, never in a doc", async () => {
    track({
      "src/a.ts": "x(POOL_SIZE,POOL_TTL)",
      "tests/a.test.ts": "'POOL_TESTED'",
      "ci.yml": "POOL_CI: 1",
      "README.MD": "POOL_DOC",
      "docs/a.mdx": "POOL_DOC",
      "src/b.ts": "MY_POOL_PART POOL_PART_TWO",
    });
    writeFileSync(join(root, "untracked.ts"), "POOL_UNTRACKED");
    expect(
      await accounted("POOL_SIZE", "POOL_TTL", "POOL_TESTED", "POOL_CI", "POOL_DOC", "POOL_PART", "POOL_UNTRACKED"),
    ).toEqual(["POOL_CI", "POOL_SIZE", "POOL_TESTED", "POOL_TTL"]);
  });

  it("answers for thousands of names in one call", async () => {
    const names = Array.from({ length: 2000 }, (_, at) => `POOL_SECTION_${at}_LONG_ENOUGH_TO_FILL_A_PATTERN`);
    track({ "a.ts": `x("${names[0]}", "${names[1999]}")` });
    expect(await accounted(...names)).toEqual([names[0], names[1999]].sort());
  });

  it("does not let a tracked record export keep a name alive", async () => {
    track({ ".beads/issues.jsonl": '{"title":"POOL_GONE is documented but dead"}' });
    expect(await accounted("POOL_GONE")).toEqual([]);
  });

  it("answers an empty set when nothing matches or nothing is asked", async () => {
    track({ "a.ts": "nothing" });
    expect(await accounted("POOL_SIZE")).toEqual([]);
    expect(await accounted()).toEqual([]);
  });

  it.each([
    ["a JS template tail", `env[\`\${prefix}_CONE_MAX\`]`, "RUST_CONE_MAX"],
    ["a JS template head", `env[\`RUST_CONE_\${kind}\`]`, "RUST_CONE_MAX"],
    ["a Ruby interpolation", 'ENV["#{prefix}_CONE_MAX"]', "RUST_CONE_MAX"],
    ["a format verb", 'getenv("%s_CONE_MAX" % lang)', "RUST_CONE_MAX"],
    ["a concatenated tail", 'env[lang + "_CONE_MAX"]', "RUST_CONE_MAX"],
    ["a concatenated head", 'env["RUST_" + key]', "RUST_CONE_MAX"],
  ])("accounts for a name %s can spell", async (_label, code, name) => {
    track({ "a.txt": code });
    expect(await accounted(name)).toEqual([name]);
  });

  it("takes neither a suffix test nor a comment wildcard for an assembled name", async () => {
    track({ "a.ts": 'key.endsWith("_TOKEN") // POOL_* and startsWith("POOL_")' });
    expect(await accounted("POOL_TOKEN")).toEqual([]);
  });

  it("rejects outside a repository", async () => {
    rmSync(join(root, ".git"), { recursive: true, force: true });
    await expect(gitTrackedEnvNames.accountedFor(root, ["POOL_SIZE"])).rejects.toThrow();
    await expect(gitTrackedEnvNames.sampleFiles(root)).rejects.toThrow();
  });

  it("lists the tracked sample files at any depth, never `.env` itself", async () => {
    track({
      ".env": "",
      ".env.example": "",
      "app/.env.sample": "",
      ".env.template": "",
      ".env.production.sample": "",
      "deploy/prod.env.example": "",
      "example.env.ts": "",
    });
    expect([...(await gitTrackedEnvNames.sampleFiles(root))].sort()).toEqual([
      ".env.example",
      ".env.production.sample",
      ".env.template",
      "app/.env.sample",
      "deploy/prod.env.example",
    ]);
  });
});
