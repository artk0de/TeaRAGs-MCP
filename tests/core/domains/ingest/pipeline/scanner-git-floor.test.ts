import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import ignore from "ignore";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FileScanner } from "../../../../../src/core/domains/ingest/pipeline/scanner.js";
import { CodegraphFileExtractor } from "../../../../../src/core/domains/trajectory/codegraph/symbols/file-extractor.js";

/**
 * Git exclusions are a floor (bd: owner request 2026-12-19): a path git ignores
 * — global excludes, `$GIT_DIR/info/exclude`, the root `.gitignore` or any
 * nested `.gitignore` — is never admitted, whatever a `.contextignore` `!` says.
 */
describe("FileScanner git ignore floor", () => {
  let root: string;

  const write = (relPath: string, content = "export const x = 1;\n"): void => {
    const full = join(root, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  };

  const scanned = async (scanner: FileScanner): Promise<string[]> =>
    (await scanner.scanDirectory(root)).map((file) => relative(root, file).split("\\").join("/")).sort();

  const loaded = async (): Promise<FileScanner> => {
    const scanner = new FileScanner({ supportedExtensions: [".ts"], ignorePatterns: [] });
    await scanner.loadIgnorePatterns(root);
    return scanner;
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "scanner-git-floor-"));
    write("keep.ts");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("does not let a .contextignore negation lift a root .gitignore exclusion", async () => {
    write(".gitignore", "secret/\nlocal.ts\n");
    write(".contextignore", "!secret/\n!secret/**\n!local.ts\n");
    write("secret/a.ts");
    write("local.ts");

    const scanner = await loaded();

    expect(await scanned(scanner)).toEqual(["keep.ts"]);
    expect(scanner.accepts("secret/a.ts")).toBe(false);
    expect(scanner.accepts("local.ts")).toBe(false);
  });

  it("does not let a .tea-rags/.contextignore negation lift a .git/info/exclude exclusion", async () => {
    write(".git/info/exclude", "vault.ts\n");
    write(".tea-rags/.contextignore", "!vault.ts\n");
    write("vault.ts");

    const scanner = await loaded();

    expect(await scanned(scanner)).toEqual(["keep.ts"]);
    expect(scanner.accepts("vault.ts")).toBe(false);
  });

  it("applies a nested .gitignore relative to the directory holding it", async () => {
    write("pkg/.gitignore", "gen.ts\n/local/\n");
    write("pkg/gen.ts");
    write("pkg/sub/gen.ts");
    write("pkg/local/x.ts");
    write("pkg/main.ts");
    write("local/x.ts");
    write("other/gen.ts");

    const scanner = await loaded();

    expect(await scanned(scanner)).toEqual(["keep.ts", "local/x.ts", "other/gen.ts", "pkg/main.ts"]);
    expect(scanner.accepts("pkg/sub/gen.ts")).toBe(false);
    expect(scanner.exclusionOf("pkg/local", true)).toBeDefined();
  });

  it("honours a nested .gitignore negation over a shallower git rule", async () => {
    write(".gitignore", "*.gen.ts\nbuild/\n");
    write("app/.gitignore", "!keep.gen.ts\n!build/\n");
    write("keep.gen.ts");
    write("app/keep.gen.ts");
    write("app/other.gen.ts");
    write("build/x.ts");
    write("app/build/x.ts");

    const scanner = await loaded();

    expect(await scanned(scanner)).toEqual(["app/build/x.ts", "app/keep.gen.ts", "keep.ts"]);
  });

  it("still lets a .tea-rags/.contextignore negation lift a root .contextignore exclusion", async () => {
    write(".contextignore", "docs/**\n");
    write(".tea-rags/.contextignore", "!docs/**\n");
    write("docs/guide.ts");

    const scanner = await loaded();

    expect(await scanned(scanner)).toEqual(["docs/guide.ts", "keep.ts"]);
  });

  it("still lets a .contextignore negation lift a builtin exclusion", async () => {
    write("bundle.min.js", "x();\n");
    const scanner = new FileScanner({ supportedExtensions: [".js"], ignorePatterns: [] });
    await scanner.loadIgnorePatterns(root);
    expect(scanner.accepts("bundle.min.js")).toBe(false);

    write(".contextignore", "!bundle.min.js\n");
    await scanner.loadIgnorePatterns(root);

    expect(scanner.accepts("bundle.min.js")).toBe(true);
  });

  it("hands codegraph discovery the same verdict, nested .gitignore included", async () => {
    write(".gitignore", "secret/\n");
    write(".contextignore", "!secret/**\n");
    write("secret/a.ts");
    write("pkg/.gitignore", "gen.ts\n");
    write("pkg/gen.ts");
    write("pkg/main.ts");

    const scanner = await loaded();
    const extractor = new CodegraphFileExtractor({
      ...({} as ConstructorParameters<typeof CodegraphFileExtractor>[0]),
      exclusionFilter: ignore(),
    });

    const discovered = extractor.discover(root, scanner.getIgnoreFilter()).sort();

    expect(discovered).toEqual(["keep.ts", "pkg/main.ts"]);
    expect(discovered).toEqual(await scanned(scanner));
  });
});
