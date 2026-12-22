/** `tea-rags collections add --type recipes` without `--include` (hyp8y.1.2). */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import yargs from "yargs";

import { collectionsCommand } from "../../../src/cli/commands/collections.js";
import { ProjectConfigDir } from "../../../src/core/adapters/filesystem/project-config-dir.js";

let dataDir: string;
let repo: string;

beforeEach(() => {
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "recipes-include-")));
  repo = join(dataDir, "repo");
  mkdirSync(repo);
  vi.stubEnv("TEA_RAGS_DATA_DIR", dataDir);
  vi.stubEnv("HOME", dataDir);
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  process.exitCode = undefined;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.exitCode = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

const add = async (type: string): Promise<unknown> =>
  yargs(["collections", "add", repo, "rules", "--type", type, "--description", "project rules"])
    .command(collectionsCommand)
    .fail(false)
    .parseAsync();

describe("collections add without --include", () => {
  it("declares a recipes collection over its default globs, codegraph off", async () => {
    await add("recipes");

    expect(process.exitCode).toBeUndefined();
    const [rules] = new ProjectConfigDir(repo).readCollections().collections;
    expect(rules).toMatchObject({ type: "recipes", include: ["**/recipes/**/*.md"] });
    expect(rules.env.CODEGRAPH_ENABLED).toBe("false");
  });

  it("is refused for any other type, naming the missing option", async () => {
    await expect(add("docs")).rejects.toThrow(/include/);
    expect(new ProjectConfigDir(repo).readCollections().collections).toEqual([]);
  });
});
