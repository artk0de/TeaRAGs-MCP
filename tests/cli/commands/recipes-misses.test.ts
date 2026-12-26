/** `tea-rags recipes misses`: the local list of find_recipe lookups without a sure rule (bd tea-rags-mcp-hyp8y.5). */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCli } from "../../../src/cli/create-cli.js";
import { CollectionRegistry, RecipeMissStore } from "../../../src/core/api/index.js";

describe("tea-rags recipes misses", () => {
  let base: string;
  let project: string;
  let stdout: string[];
  let stderr: string[];

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "cli-misses-")));
    project = join(base, "project");
    mkdirSync(project);
    stdout = [];
    stderr = [];
    vi.stubEnv("NO_COLOR", "1");
    vi.stubEnv("TEA_RAGS_DATA_DIR", join(base, "data"));
    vi.spyOn(process, "cwd").mockReturnValue(project);
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr.push(String(chunk));
      return true;
    });
    process.exitCode = undefined;
    const registry = new CollectionRegistry(join(base, "data"));
    registry.record({
      collectionName: "code_p",
      path: project,
      embeddingModel: "m",
      embeddingDimensions: 1,
      qdrantUrl: "u",
      indexedAt: "t",
      teaRagsVersion: "v",
      chunksCount: 0,
    });
    registry.setName("code_p", "p");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
    rmSync(base, { recursive: true, force: true });
  });

  const run = async (...args: string[]): Promise<string> => {
    await createCli(["recipes", "misses", ...args])
      .exitProcess(false)
      .parseAsync();
    return stdout.join("");
  };

  function recordTwo(): void {
    const store = new RecipeMissStore(join(base, "data", "snapshots"));
    store.record("code_p", { intent: "retry a\ncall", match: "none", recordedAt: "2026-12-23T10:00:00.000Z" });
    store.record("code_p", {
      intent: "add a cache",
      relativePath: "src/a.ts",
      mode: "edit",
      match: "possible",
      recordedAt: "2026-12-24T10:00:00.000Z",
      firstRecipe: "recipes/cache.md",
    });
  }

  it("prints the project, the count and the entries newest first as JSON", async () => {
    recordTwo();

    const report = JSON.parse(await run("--project", "p", "--json")) as { misses: { intent: string }[] };

    expect(report).toMatchObject({ project: "p", total: 2 });
    expect(report.misses.map(({ intent }) => intent)).toEqual(["add a cache", "retry a\ncall"]);
  });

  it("prints one line per entry, the first recipe listed under it, and honours --limit", async () => {
    recordTwo();

    expect(await run("--path", project)).toBe(
      "2026-12-24  possible  src/a.ts (edit)  add a cache\n" +
        "  first listed: recipes/cache.md\n" +
        "2026-12-23  none  retry a call\n" +
        "2 of 2 lookups without a sure rule\n",
    );
    stdout = [];
    expect(await run("--limit", "1")).toContain("1 of 2 lookups");
  });

  it("answers an empty list with exit 0", async () => {
    expect(JSON.parse(await run("--project", "p", "--json"))).toEqual({ project: "p", total: 0, misses: [] });
    stdout = [];
    expect(await run("--project", "p")).toBe("No lookups without a sure rule recorded for p.\n");
    expect(process.exitCode).toBeUndefined();
  });

  it("reports an unknown project on stderr with exit 1", async () => {
    expect(await run("--project", "nope", "--json")).toBe("");

    expect(stderr.join("")).toContain("nope");
    expect(process.exitCode).toBe(1);
  });
});
