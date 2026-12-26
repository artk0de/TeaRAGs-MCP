/**
 * Which FILE of a Go package an import depends on (bd tea-rags-mcp-anc5i). An
 * import names a directory; a file edge needs one of its files. The answer
 * comes from the symbol table, never from disk, so an edge lands only on a file
 * the index holds.
 */

import { posix } from "node:path";

import { identifierEntry } from "../../../../../contracts/identifier-record.js";
import type { CallContext, GlobalSymbolTable } from "../../../../../contracts/types/codegraph.js";
import { RunScopedMemo } from "../../../kernel/index.js";
import { isGoTestFile } from "../../test-files.js";
import { GO_HOST_BUILD_CONTEXT, goFileBuildsByDefault, preferGoDefaultBuild } from "./go-build-constraints.js";
import { goPackageDirOf } from "./go-project-type.js";
import { isGoSourcePath, lookupGoSymbols } from "./go-symbol-lookup.js";

/** A project package an import names: its one directory, and the name its files declare. */
export interface GoImportedPackage {
  readonly packageDir: string;
  readonly packageName: string;
}

/** Every package's importable files, and the representative chosen for each package asked about. */
interface GoPackageFilesOfTable {
  /** `GlobalSymbolTable#size` when it was read: a table still filling is read again. */
  readonly tableSize: number;
  readonly filesByPackageDir: ReadonlyMap<string, readonly string[]>;
  readonly representatives: Map<string, string | undefined>;
}

/**
 * The one file that stands for a package when no single declaring file is
 * known: `<package>.go` when present, else the first by name that declares a
 * type or a function (a `doc.go` holding the package comment is no dependency),
 * else the first by name. Files the default build excludes (`//go:build ignore`
 * generators, another platform's variants) are passed over unless every file is
 * one. The codegraph excludes test files, but a review's table holds every
 * touched one, so callers drop them first.
 */
function representativeGoFile(relPaths: readonly string[], packageName: string, ctx: CallContext): string | undefined {
  const built = relPaths.filter(
    (relPath) =>
      goFileBuildsByDefault(relPath, identifierEntry(ctx.buildConstraintsByFile, relPath), GO_HOST_BUILD_CONTEXT) !==
      false,
  );
  const candidates = [...(built.length > 0 ? built : relPaths)].sort();
  return (
    candidates.find((relPath) => posix.basename(relPath, ".go") === packageName) ??
    candidates.find((relPath) => ctx.symbolTable.hasDefinitionsIn?.(relPath) !== false) ??
    candidates[0]
  );
}

export class GoPackageFiles {
  private readonly filesOfTable = new RunScopedMemo<GlobalSymbolTable, GoPackageFilesOfTable>();

  /**
   * The file of `imported` declaring the package-level name `name`, `undefined`
   * when none does. Build-tag twins narrow as they do for a call
   * (`preferGoDefaultBuild`); where that leaves several, the dependency on the
   * package is still certain, so their representative answers instead of none.
   */
  declaringFile(name: string, imported: GoImportedPackage, ctx: CallContext): string | undefined {
    const declarations = lookupGoSymbols(ctx, name).filter(
      (def) => goPackageDirOf(def.relPath) === imported.packageDir && !isGoTestFile(def.relPath),
    );
    const candidates = preferGoDefaultBuild(declarations, ctx);
    return representativeGoFile(
      candidates.map((def) => def.relPath),
      imported.packageName,
      ctx,
    );
  }

  /** The file standing for the whole package, `undefined` when the index holds no importable file of it. */
  representativeFile(imported: GoImportedPackage, ctx: CallContext): string | undefined {
    const { filesByPackageDir, representatives } = this.filesOf(ctx);
    const { packageDir, packageName } = imported;
    if (!representatives.has(packageDir)) {
      const files = filesByPackageDir.get(packageDir) ?? [];
      representatives.set(packageDir, representativeGoFile(files, packageName, ctx));
    }
    return representatives.get(packageDir);
  }

  /** One pass over the table's files per run, not one per import. */
  private filesOf(ctx: CallContext): GoPackageFilesOfTable {
    const table = ctx.symbolTable;
    const tableSize = table.size();
    const known = this.filesOfTable.get(ctx.runScope, table);
    if (known?.tableSize === tableSize) return known;
    const filesByPackageDir = new Map<string, string[]>();
    for (const relPath of table.listFiles?.() ?? []) {
      if (!isGoSourcePath(relPath) || isGoTestFile(relPath)) continue;
      const packageDir = goPackageDirOf(relPath);
      const files = filesByPackageDir.get(packageDir);
      if (files === undefined) filesByPackageDir.set(packageDir, [relPath]);
      else files.push(relPath);
    }
    const read: GoPackageFilesOfTable = { tableSize, filesByPackageDir, representatives: new Map() };
    this.filesOfTable.set(ctx.runScope, table, read);
    return read;
  }
}
