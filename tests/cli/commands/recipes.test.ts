/**
 * `tea-rags recipes validate <path>`: judges recipe files by the indexer's own
 * parser, with no index, Qdrant, embedding server or config.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runRecipesValidate } from "../../../src/cli/commands/recipes.js";
import { createCli } from "../../../src/cli/create-cli.js";

const VALID = `---
when:
  - retry a request that timed out
what: Wrap outbound calls in withRetry
tags: [Retry, timeout]
---

# Retrying
`;

const WITHOUT_WHAT = `---
when:
  - retry a request that timed out
---
`;

describe("tea-rags recipes validate", () => {
  let base: string;
  let stdout: string[];

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "cli-recipes-")));
    stdout = [];
    vi.stubEnv("NO_COLOR", "1");
    vi.spyOn(process, "cwd").mockReturnValue(base);
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout.push(String(chunk));
      return true;
    });
    process.exitCode = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
    rmSync(base, { recursive: true, force: true });
  });

  function write(relativePath: string, content: string): string {
    const file = join(base, relativePath);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    return file;
  }

  const output = (): string => stdout.join("");

  it("reports a valid file with its resolved area and tags and exits 0", () => {
    const file = write("src/core/adapters/recipes/retry.md", VALID);

    runRecipesValidate({ path: file });

    expect(output()).toContain(`ok ${file}  area: **  tags: retry, timeout\n`);
    expect(output()).toContain("1 valid, 0 invalid\n");
    expect(process.exitCode).toBeUndefined();
  });

  it("reports the path, field and reason of an invalid file and exits 1", () => {
    const file = write("recipes/retry.md", WITHOUT_WHAT);

    runRecipesValidate({ path: file });

    expect(output()).toContain(`${file}: what: is required\n`);
    expect(output()).toContain("0 valid, 1 invalid\n");
    expect(process.exitCode).toBe(1);
  });

  it("validates a file that lies under no recipes directory", () => {
    const file = write("draft.md", VALID);

    runRecipesValidate({ path: file });

    expect(output()).toContain(`ok ${file}  area: **  tags: retry, timeout\n`);
    expect(process.exitCode).toBeUndefined();
  });

  it("validates a draft outside the current directory and any repository as project-wide", () => {
    const project = join(base, "project");
    mkdirSync(project);
    vi.spyOn(process, "cwd").mockReturnValue(project);
    const file = write("drafts/recipes/retry.md", VALID);

    runRecipesValidate({ path: file });

    expect(output()).toContain(`ok ${file}  area: **  tags: retry, timeout\n`);
    expect(process.exitCode).toBeUndefined();
  });

  it("validates every markdown file under a recipes directory at or below the given directory", () => {
    const root = write("project/recipes/a.md", VALID);
    const nested = write("project/src/recipes/group/b.md", WITHOUT_WHAT);
    write("project/README.md", "# not a recipe");
    write("project/node_modules/dep/recipes/c.md", WITHOUT_WHAT);
    write("project/.cache/recipes/d.md", WITHOUT_WHAT);
    write("project/recipes/notes.txt", "text");

    runRecipesValidate({ path: join(base, "project") });

    expect(output()).toContain(`ok ${root}  area: **`);
    expect(output()).toContain(`${nested}: what: is required\n`);
    expect(output()).toContain("1 valid, 1 invalid\n");
    expect(process.exitCode).toBe(1);
  });

  it("validates every markdown file below a directory that is inside recipes", () => {
    const file = write("recipes/http/retry.md", VALID);

    runRecipesValidate({ path: join(base, "recipes", "http") });

    expect(output()).toContain(`ok ${file}  area: **`);
    expect(output()).toContain("1 valid, 0 invalid\n");
  });

  it("exits 1 when the path does not exist", () => {
    const missing = join(base, "nope.md");

    runRecipesValidate({ path: missing });

    expect(output()).toContain(`${missing}: path: does not exist\n`);
    expect(process.exitCode).toBe(1);
  });

  it("exits 1 when a directory holds no recipe", () => {
    write("project/README.md", "# not a recipe");
    const directory = join(base, "project");

    runRecipesValidate({ path: directory });

    expect(output()).toContain(`${directory}: path: holds no recipe (*.md under a recipes/ directory)\n`);
    expect(process.exitCode).toBe(1);
  });

  it("prints every result with the parsed recipe as JSON", () => {
    write("recipes/a.md", VALID);
    write("recipes/b.md", WITHOUT_WHAT);

    runRecipesValidate({ path: join(base, "recipes"), json: true });

    expect(JSON.parse(output())).toEqual({
      valid: false,
      results: [
        {
          path: join(base, "recipes", "a.md"),
          ok: true,
          recipe: {
            when: ["retry a request that timed out"],
            what: "Wrap outbound calls in withRetry",
            triggers: [],
            tags: ["retry", "timeout"],
            strength: "should",
            paths: ["**"],
          },
        },
        { path: join(base, "recipes", "b.md"), ok: false, field: "what", reason: "is required" },
      ],
    });
    expect(process.exitCode).toBe(1);
  });

  describe("a paths glob that names no file", () => {
    const withPaths = (...globs: string[]): string =>
      VALID.replace("tags:", `paths:\n${globs.map((glob) => `  - "${glob}"\n`).join("")}tags:`);

    it("warns and still passes the recipe", () => {
      write("src/a.ts", "");
      const file = write("recipes/retry.md", withPaths("src/**", "src/gone/**"));

      runRecipesValidate({ path: file });

      expect(output()).toContain(`ok ${file}  area: src/**, src/gone/**`);
      expect(output()).toContain('  warning: paths: "src/gone/**" matches no file of the project\n');
      expect(output()).not.toContain('"src/**" matches');
      expect(output()).toContain("1 valid, 0 invalid\n");
      expect(process.exitCode).toBeUndefined();
    });

    it("is judged against the recipe's repository, not the current directory", () => {
      mkdirSync(join(base, "repo", ".git"), { recursive: true });
      write("repo/lib/a.ts", "");
      write("src/a.ts", "");
      const file = write("repo/recipes/retry.md", withPaths("lib/**", "src/**"));

      runRecipesValidate({ path: file, json: true });

      expect(JSON.parse(output())).toMatchObject({ valid: true, results: [{ unmatchedPaths: ["src/**"] }] });
    });

    it("is judged against the current project for a draft outside any repository", () => {
      const project = join(base, "project");
      mkdirSync(join(project, ".git"), { recursive: true });
      write("project/src/a.ts", "");
      mkdirSync(join(project, "sub"));
      vi.spyOn(process, "cwd").mockReturnValue(join(project, "sub"));
      const file = write("drafts/recipes/retry.md", withPaths("src/**", "drafts/**"));

      runRecipesValidate({ path: file, json: true });

      expect(JSON.parse(output())).toMatchObject({ results: [{ ok: true, unmatchedPaths: ["drafts/**"] }] });
    });
  });

  it("is registered as `recipes validate <path>`", async () => {
    const file = write("recipes/retry.md", VALID);

    await createCli(["recipes", "validate", file, "--json"]).exitProcess(false).parseAsync();

    expect(JSON.parse(output())).toMatchObject({ valid: true, results: [{ path: file, ok: true }] });
  });
});
