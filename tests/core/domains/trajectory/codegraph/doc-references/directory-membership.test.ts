/**
 * Directory membership hash (bd tea-rags-mcp-bwilt.1): a cited directory's
 * direct level — its files, the types those files declare, its immediate
 * subdirectories — hashed so a doc citing the directory goes dirty when that
 * level changes, and only then.
 */
import { beforeAll, describe, expect, it } from "vitest";

import type { SymbolDefinition, SymbolDefinitionKind } from "../../../../../../src/core/contracts/types/codegraph.js";
import {
  directoryMembershipHash,
  DirectoryMembershipIndex,
  isDirectoryMembershipEntity,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/directory-membership.js";
import { fileContentHash } from "../../../../../../src/core/primitives/ids/index.js";

const NUL = String.fromCharCode(0);

interface DefSpec {
  relPath: string;
  fqName: string;
  symbolKind?: SymbolDefinitionKind;
  scope?: string[];
  isSchemaColumn?: boolean;
}

const def = (spec: DefSpec): SymbolDefinition => ({
  symbolId: spec.fqName,
  fqName: spec.fqName,
  shortName: spec.fqName.split(/::|\./u).pop() ?? spec.fqName,
  relPath: spec.relPath,
  scope: spec.scope ?? [],
  ...(spec.symbolKind === undefined ? {} : { symbolKind: spec.symbolKind }),
  ...(spec.isSchemaColumn === undefined ? {} : { isSchemaColumn: spec.isSchemaColumn }),
});

const isDocFile = (relPath: string): boolean => /\.mdx?$/iu.test(relPath);

const hash = (dir: string, filePaths: string[], symbols: SymbolDefinition[] = []): string | undefined =>
  new DirectoryMembershipIndex({ filePaths, symbols, isDocFile }).hashOf(dir);

const BASE_FILES = ["pkg/a.ts", "pkg/b.ts", "pkg/sub/c.ts", "other/x.ts"];
const BASE_SYMBOLS = [
  def({ relPath: "pkg/a.ts", fqName: "Alpha", symbolKind: "class" }),
  def({ relPath: "pkg/b.ts", fqName: "Beta", symbolKind: "interface" }),
];

describe("isDirectoryMembershipEntity", () => {
  it("counts a top-level type declaration of every entity kind", () => {
    for (const symbolKind of ["class", "interface", "enum", "type_alias", "module"] as const) {
      expect(
        isDirectoryMembershipEntity(def({ relPath: "a.ts", fqName: "T", symbolKind }), new Set()),
        symbolKind,
      ).toBe(true);
    }
  });

  it("does not count functions, methods, constants or macros", () => {
    for (const symbolKind of ["function", "method", "constant", "macro"] as const) {
      expect(
        isDirectoryMembershipEntity(def({ relPath: "a.ts", fqName: "f", symbolKind }), new Set()),
        symbolKind,
      ).toBe(false);
    }
  });

  it("ignores a row without symbolKind and a schema column row", () => {
    expect(isDirectoryMembershipEntity(def({ relPath: "a.ts", fqName: "T" }), new Set())).toBe(false);
    expect(
      isDirectoryMembershipEntity(
        def({ relPath: "a.rb", fqName: "User", symbolKind: "class", isSchemaColumn: true }),
        new Set(),
      ),
    ).toBe(false);
  });

  it("does not count a class nested in a class", () => {
    const inner = def({ relPath: "a.ts", fqName: "Outer.Inner", symbolKind: "class", scope: ["Outer"] });
    expect(isDirectoryMembershipEntity(inner, new Set(["Outer"]))).toBe(false);
  });

  it("treats a Ruby module as transparent: module A; class B counts B", () => {
    const b = def({ relPath: "a.rb", fqName: "A::B", symbolKind: "class", scope: ["A"] });
    expect(isDirectoryMembershipEntity(b, new Set())).toBe(true);
  });

  it("does not count a class nested in a class inside a module", () => {
    const inner = def({ relPath: "a.rb", fqName: "A::Outer::Inner", symbolKind: "class", scope: ["A", "Outer"] });
    expect(isDirectoryMembershipEntity(inner, new Set(["A::Outer"]))).toBe(false);
  });
});

describe("DirectoryMembershipIndex#hashOf", () => {
  let base: string | undefined;
  beforeAll(() => {
    base = hash("pkg", BASE_FILES, BASE_SYMBOLS);
  });

  it("hashes the sorted f/e/d lines of the direct level with sha256", () => {
    const lines = [`f${NUL}a.ts`, `e${NUL}a.ts${NUL}Alpha`, `f${NUL}b.ts`, `e${NUL}b.ts${NUL}Beta`, `d${NUL}sub`];
    const sorted = [...lines].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    expect(base).toBe(fileContentHash(sorted.join("\n")));
  });

  it("sorts by UTF-16 code unit, not locale", () => {
    const lines = [`f${NUL}B.ts`, `f${NUL}a.ts`];
    expect(hash("pkg", ["pkg/a.ts", "pkg/B.ts"])).toBe(fileContentHash(lines.join("\n")));
  });

  it("moves when a direct-level file is added", () => {
    expect(hash("pkg", [...BASE_FILES, "pkg/new.ts"], BASE_SYMBOLS)).not.toBe(base);
  });

  it("moves when a direct-level file is removed", () => {
    expect(
      hash(
        "pkg",
        BASE_FILES.filter((p) => p !== "pkg/b.ts"),
        BASE_SYMBOLS.slice(0, 1),
      ),
    ).not.toBe(base);
  });

  it("moves when a direct-level file is renamed", () => {
    const files = BASE_FILES.map((p) => (p === "pkg/b.ts" ? "pkg/b2.ts" : p));
    const symbols = [BASE_SYMBOLS[0], def({ relPath: "pkg/b2.ts", fqName: "Beta", symbolKind: "interface" })];
    expect(hash("pkg", files, symbols)).not.toBe(base);
  });

  it("moves when a type is added", () => {
    const symbols = [...BASE_SYMBOLS, def({ relPath: "pkg/a.ts", fqName: "Gamma", symbolKind: "enum" })];
    expect(hash("pkg", BASE_FILES, symbols)).not.toBe(base);
  });

  it("moves when a type is removed", () => {
    expect(hash("pkg", BASE_FILES, BASE_SYMBOLS.slice(1))).not.toBe(base);
  });

  it("moves when a type is renamed", () => {
    const symbols = [def({ relPath: "pkg/a.ts", fqName: "Alpha2", symbolKind: "class" }), BASE_SYMBOLS[1]];
    expect(hash("pkg", BASE_FILES, symbols)).not.toBe(base);
  });

  it("moves when a subdirectory appears", () => {
    expect(hash("pkg", [...BASE_FILES, "pkg/fresh/z.ts"], BASE_SYMBOLS)).not.toBe(base);
  });

  it("moves when a subdirectory disappears", () => {
    expect(
      hash(
        "pkg",
        BASE_FILES.filter((p) => p !== "pkg/sub/c.ts"),
        BASE_SYMBOLS,
      ),
    ).not.toBe(base);
  });

  it("does not move on a body edit (same symbols, different content)", () => {
    const edited = [
      { ...BASE_SYMBOLS[0], startLine: 10, endLine: 40 },
      { ...BASE_SYMBOLS[1], startLine: 3, endLine: 9 },
    ];
    expect(hash("pkg", BASE_FILES, edited)).toBe(base);
  });

  it("does not move when a method is added to a class", () => {
    const symbols = [
      ...BASE_SYMBOLS,
      def({ relPath: "pkg/a.ts", fqName: "Alpha#run", symbolKind: "method", scope: ["Alpha"] }),
    ];
    expect(hash("pkg", BASE_FILES, symbols)).toBe(base);
  });

  it("does not move when a private helper function is added", () => {
    const symbols = [...BASE_SYMBOLS, def({ relPath: "pkg/a.ts", fqName: "helper", symbolKind: "function" })];
    expect(hash("pkg", BASE_FILES, symbols)).toBe(base);
  });

  it("does not move when a constant is added", () => {
    const symbols = [...BASE_SYMBOLS, def({ relPath: "pkg/b.ts", fqName: "LIMIT", symbolKind: "constant" })];
    expect(hash("pkg", BASE_FILES, symbols)).toBe(base);
  });

  it("does not move when a file is added two levels down", () => {
    expect(hash("pkg", [...BASE_FILES, "pkg/sub/deep.ts"], BASE_SYMBOLS)).toBe(base);
  });

  it("counts Ruby module A; class B as both A and B", () => {
    const symbols = [
      def({ relPath: "lib/a.rb", fqName: "A", symbolKind: "module" }),
      def({ relPath: "lib/a.rb", fqName: "A::B", symbolKind: "class", scope: ["A"] }),
    ];
    const lines = [`e${NUL}a.rb${NUL}A`, `e${NUL}a.rb${NUL}A::B`, `f${NUL}a.rb`];
    expect(hash("lib", ["lib/a.rb"], symbols)).toBe(fileContentHash(lines.join("\n")));
  });

  it("counts a compact Ruby class A::B", () => {
    const symbols = [def({ relPath: "lib/a.rb", fqName: "A::B", symbolKind: "class" })];
    const lines = [`e${NUL}a.rb${NUL}A::B`, `f${NUL}a.rb`];
    expect(hash("lib", ["lib/a.rb"], symbols)).toBe(fileContentHash(lines.join("\n")));
  });

  it("does not count a class nested in a class", () => {
    const symbols = [
      def({ relPath: "pkg/a.ts", fqName: "Alpha", symbolKind: "class" }),
      def({ relPath: "pkg/a.ts", fqName: "Alpha.Inner", symbolKind: "class", scope: ["Alpha"] }),
    ];
    expect(hash("pkg", BASE_FILES, [...symbols, BASE_SYMBOLS[1]])).toBe(base);
  });

  it("is independent of input order", () => {
    expect(hash("pkg", [...BASE_FILES].reverse(), [...BASE_SYMBOLS].reverse())).toBe(base);
  });

  it("deduplicates entities by fqName per file", () => {
    expect(hash("pkg", BASE_FILES, [...BASE_SYMBOLS, BASE_SYMBOLS[0]])).toBe(base);
  });

  it("counts a docs README as an f line with no entities", () => {
    const symbols = [def({ relPath: "docs/README.md", fqName: "Heading", symbolKind: "class" })];
    expect(hash("docs", ["docs/README.md"], symbols)).toBe(fileContentHash(`f${NUL}README.md`));
  });

  it("ignores rows without symbolKind", () => {
    const symbols = [...BASE_SYMBOLS, def({ relPath: "pkg/a.ts", fqName: "Legacy" })];
    expect(hash("pkg", BASE_FILES, symbols)).toBe(base);
  });

  it("knows a file only the symbol rows name", () => {
    const symbols = [def({ relPath: "pkg/only.ts", fqName: "Only", symbolKind: "class" })];
    expect(hash("pkg", [], symbols)).toBe(fileContentHash([`e${NUL}only.ts${NUL}Only`, `f${NUL}only.ts`].join("\n")));
  });

  it("is gone (undefined) for src/core when only src/core-utils/x.ts is known", () => {
    expect(hash("src/core", ["src/core-utils/x.ts"])).toBeUndefined();
  });

  it("is not gone for a directory holding only subdirectories", () => {
    expect(hash("src", ["src/core/a.ts"])).toBe(fileContentHash(`d${NUL}core`));
  });
});

describe("directoryMembershipHash", () => {
  it("answers what a one-off index answers", () => {
    const input = { filePaths: BASE_FILES, symbols: BASE_SYMBOLS, isDocFile };
    expect(directoryMembershipHash("pkg", input)).toBe(new DirectoryMembershipIndex(input).hashOf("pkg"));
    expect(directoryMembershipHash("nowhere", input)).toBeUndefined();
  });
});
