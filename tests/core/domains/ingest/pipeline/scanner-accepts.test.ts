import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FileScanner } from "../../../../../src/core/domains/ingest/pipeline/scanner.js";

/**
 * `FileScanner#accepts` is the one ingest admission rule (bd tea-rags-mcp-xi2r9.2):
 * the working-tree overlay asks it about single repo-relative paths, and
 * `scanDirectory` admits exactly the files it accepts.
 */
describe("FileScanner#accepts", () => {
  let root: string;
  let scanner: FileScanner;

  const write = (relativePath: string, content = "export const x = 1;\n"): void => {
    const target = join(root, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "scanner-accepts-"));
    write(".contextignore", "generated/\n");
    write(".gitignore", "secret.ts\n");
    scanner = new FileScanner({ supportedExtensions: [".ts"], ignorePatterns: [] });
    await scanner.loadIgnorePatterns(root);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("should accept a supported source file", () => {
    expect(scanner.accepts("src/app.ts")).toBe(true);
  });

  it("should reject an unsupported extension", () => {
    expect(scanner.accepts("assets/logo.png")).toBe(false);
  });

  it("should reject a file under node_modules", () => {
    expect(scanner.accepts("node_modules/x.ts")).toBe(false);
  });

  it("should reject a file under a .contextignore'd directory", () => {
    expect(scanner.accepts("generated/deep/model.ts")).toBe(false);
  });

  it("should reject a .gitignore'd file", () => {
    expect(scanner.accepts("secret.ts")).toBe(false);
  });

  it("keeps migration files out of code scans and working-tree admission", async () => {
    const rubyScanner = new FileScanner({ supportedExtensions: [".rb"], ignorePatterns: [] });
    await rubyScanner.loadIgnorePatterns(root);
    write("db/migrate/20261028000000_orders.rb", "class Orders; end\n");
    expect(rubyScanner.accepts("db/migrate/20261028000000_orders.rb")).toBe(false);
    expect(await rubyScanner.scanDirectory(root)).toEqual([]);
  });

  it("should admit through scanDirectory exactly the files it accepts", async () => {
    const candidates = ["src/app.ts", "assets/logo.png", "node_modules/x.ts", "generated/deep/model.ts", "secret.ts"];
    for (const candidate of candidates) write(candidate);

    const scanned = (await scanner.scanDirectory(root)).map((file) => file.slice(root.length + 1)).sort();

    expect(scanned).toEqual(candidates.filter((candidate) => scanner.accepts(candidate)).sort());
    expect(scanned).toEqual(["src/app.ts"]);
  });
});

// bd tea-rags-mcp-d9w4o: why ingest leaves a tree path out, for the ignoredPath answer.
describe("FileScanner#exclusionOf", () => {
  let root: string;
  let scanner: FileScanner;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "scanner-exclusion-"));
    writeFileSync(join(root, ".contextignore"), "generated/\n");
    writeFileSync(join(root, ".gitignore"), "secret.ts\n");
    scanner = new FileScanner({ supportedExtensions: [".ts"], ignorePatterns: [] });
    await scanner.loadIgnorePatterns(root);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("should name the pattern that ignores a file's ancestor directory", () => {
    expect(scanner.exclusionOf("generated/deep/model.ts", false)).toEqual({ ignoreRule: "generated/" });
  });

  it("should name the pattern that ignores a directory itself", () => {
    expect(scanner.exclusionOf("generated/deep", true)).toEqual({ ignoreRule: "generated/" });
    expect(scanner.exclusionOf("generated/", true)).toEqual({ ignoreRule: "generated/" });
  });

  it("should name the pattern that ignores a file", () => {
    expect(scanner.exclusionOf("secret.ts", false)).toEqual({ ignoreRule: "secret.ts" });
  });

  it("should exclude an unsupported extension without a pattern", () => {
    expect(scanner.exclusionOf("assets/logo.png", false)).toEqual({});
  });

  it("should not exclude an accepted file or a directory nothing prunes", () => {
    expect(scanner.exclusionOf("src/app.ts", false)).toBeUndefined();
    expect(scanner.exclusionOf("src", true)).toBeUndefined();
  });
});

/** `.tea-rags/.contextignore[.local]` layer outranks the root ignore files (bd tea-rags-mcp-fl2q.1.3). */
describe("FileScanner .tea-rags ignore layer", () => {
  let root: string;

  const write = (relativePath: string, content = "export const x = 1;\n"): void => {
    const target = join(root, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  const scan = async (): Promise<{ scanner: FileScanner; walked: string[] }> => {
    const scanner = new FileScanner({ supportedExtensions: [".ts"], ignorePatterns: [] });
    await scanner.loadIgnorePatterns(root);
    const walked = (await scanner.scanDirectory(root)).map((file) => relative(root, file)).sort();
    return { scanner, walked };
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "scanner-tea-rags-layer-"));
    write("docs/keep.ts");
    write("docs/other.ts");
    write("secret/a.ts");
    write("src/app.ts");
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("lets .tea-rags/.contextignore re-include what the root .contextignore excluded", async () => {
    write(".contextignore", "docs/*\n");
    write(".tea-rags/.contextignore", "!docs/keep.ts\n");
    const { scanner, walked } = await scan();
    expect(walked).toContain("docs/keep.ts");
    expect(walked).not.toContain("docs/other.ts");
    expect(scanner.accepts("docs/keep.ts")).toBe(true);
    expect(scanner.accepts("docs/other.ts")).toBe(false);
    expect(scanner.getIgnoreFilter().ignores("docs/keep.ts")).toBe(false);
    expect(scanner.getIgnoreFilter().ignores("docs/other.ts")).toBe(true);
  });

  it("applies .tea-rags/.contextignore.local", async () => {
    write(".tea-rags/.contextignore.local", "secret/\n");
    const { scanner, walked } = await scan();
    expect(walked).not.toContain("secret/a.ts");
    expect(scanner.accepts("secret/a.ts")).toBe(false);
    expect(scanner.getIgnoreFilter().ignores("secret/a.ts")).toBe(true);
  });

  it("behaves as before when there is no .tea-rags directory", async () => {
    write(".contextignore", "docs/*\n");
    const { scanner, walked } = await scan();
    expect(walked).toEqual(["secret/a.ts", "src/app.ts"]);
    expect(scanner.accepts("docs/keep.ts")).toBe(false);
  });
});
