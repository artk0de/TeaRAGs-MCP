import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FileScanner } from "../../../../../src/core/domains/ingest/pipeline/scanner.js";

/**
 * `config.ignorePatterns` (the product defaults, e.g. `.claude/**`) is a
 * baseline: a project ignore file can re-include it with `!pattern`.
 * `config.customIgnorePatterns` (the per-call override) still outranks every
 * project file, and git exclusions stay a floor no `!` lifts.
 */
describe("FileScanner ignore precedence", () => {
  let root: string;

  const write = (relPath: string, content = "# doc\n"): void => {
    const full = join(root, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  };

  const scanned = async (scanner: FileScanner): Promise<string[]> =>
    (await scanner.scanDirectory(root)).map((file) => relative(root, file).split("\\").join("/")).sort();

  const loaded = async (customIgnorePatterns?: string[]): Promise<FileScanner> => {
    const scanner = new FileScanner({
      supportedExtensions: [".md"],
      ignorePatterns: [".claude/**"],
      ...(customIgnorePatterns ? { customIgnorePatterns } : {}),
    });
    await scanner.loadIgnorePatterns(root);
    return scanner;
  };

  const reInclude = "!.claude/CLAUDE.md\n!.claude/rules/\n!.claude/rules/**\n";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "scanner-ignore-precedence-"));
    write("README.md");
    write(".claude/CLAUDE.md");
    write(".claude/rules/naming.md");
    write(".claude/local.md");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("lets a .tea-rags/.contextignore `!` re-include a default ignore pattern", async () => {
    write(".tea-rags/.contextignore", reInclude);
    const scanner = await loaded();

    expect(await scanned(scanner)).toEqual([".claude/CLAUDE.md", ".claude/rules/naming.md", "README.md"]);
    expect(scanner.accepts(".claude/CLAUDE.md")).toBe(true);
    expect(scanner.accepts(".claude/rules/naming.md")).toBe(true);
    expect(scanner.accepts(".claude/local.md")).toBe(false);
    expect(scanner.exclusionOf(".claude/CLAUDE.md", false)).toBeUndefined();
    expect(scanner.exclusionOf(".claude/rules", true)).toBeUndefined();
    expect(scanner.exclusionOf(".claude/local.md", false)).toEqual({ ignoreRule: ".claude/**" });
  });

  it("lets a root .contextignore `!` re-include a default ignore pattern", async () => {
    write(".contextignore", reInclude);
    const scanner = await loaded();

    expect(await scanned(scanner)).toEqual([".claude/CLAUDE.md", ".claude/rules/naming.md", "README.md"]);
    expect(scanner.accepts(".claude/CLAUDE.md")).toBe(true);
  });

  it("keeps customIgnorePatterns above a project `!` re-include", async () => {
    write(".tea-rags/.contextignore", reInclude);
    const scanner = await loaded([".claude/rules/**"]);

    expect(await scanned(scanner)).toEqual([".claude/CLAUDE.md", "README.md"]);
    expect(scanner.accepts(".claude/rules/naming.md")).toBe(false);
    expect(scanner.exclusionOf(".claude/rules/naming.md", false)).toEqual({ ignoreRule: ".claude/rules/**" });
  });

  it("never lifts a git exclusion with a project `!` re-include", async () => {
    write(".gitignore", ".claude/rules/\n");
    write(".tea-rags/.contextignore", reInclude);
    const scanner = await loaded();

    expect(await scanned(scanner)).toEqual([".claude/CLAUDE.md", "README.md"]);
    expect(scanner.accepts(".claude/rules/naming.md")).toBe(false);
    expect(scanner.exclusionOf(".claude/rules/naming.md", false)).toEqual({ ignoreRule: ".claude/rules/" });
  });

  it.each([
    ["the main collection", undefined],
    ["a recipes collection that includes the whole folder", (path: string) => path.startsWith("recipes/")],
  ])("leaves the eval cases of a recipe out of %s", async (_name, collectionFilter) => {
    write("recipes/services/retry.md");
    write("recipes/services/retry.evals.json", "{}");
    const scanner = new FileScanner({ supportedExtensions: [".md", ".json"], ignorePatterns: [] });
    await scanner.loadIgnorePatterns(root, collectionFilter);

    expect(await scanned(scanner)).toContain("recipes/services/retry.md");
    expect(await scanned(scanner)).not.toContain("recipes/services/retry.evals.json");
    expect(scanner.accepts("recipes/services/retry.evals.json")).toBe(false);
  });
});
