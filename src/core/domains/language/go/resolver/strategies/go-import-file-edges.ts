/**
 * Go import → file edges (bd tea-rags-mcp-anc5i).
 *
 * The shared `resolveImportFileEdges` asks an `ImportFileMapper` for THE file an
 * import names. A Go import names a package, i.e. a directory, so there is no
 * such file: the edges go to the files declaring what the importing file uses
 * of that package (`go-package-uses.ts`), one per file, each carrying the
 * import's text. Fanning out to the whole package would inflate the fanIn of
 * files nobody reads.
 *
 * An import whose uses locate no file is a dependency all the same: a blank
 * import (`_`) runs the package's `init`, a dot import's names are written
 * bare, and the symbol table holds no package-level constant or variable, so a
 * use of one names no file. It gives one edge, to the
 * package's representative file (`GoPackageFiles#representativeFile`).
 *
 * No edge at all: an import that is no project package (the standard library, a
 * dependency), a package the index holds no importable file of (a `_test.go` is
 * never one), and the importing file itself. What a file uses of its own package
 * it uses without an import, so that coupling is in the method edges alone.
 */

import type { CallContext, FileExtraction, GraphEdges, ImportRef } from "../../../../../contracts/types/codegraph.js";
import { importFileEdge } from "../../../kernel/index.js";
import { goAssumedPackageName } from "../../import-binding.js";
import { GoPackageFiles, type GoImportedPackage } from "./go-package-files.js";
import { goPackageNamesUsedByImportPath } from "./go-package-uses.js";
import { goImportPackageDir, type ResolverConfig } from "./shared.js";

export class GoImportFileEdgeResolver {
  private readonly packageFiles = new GoPackageFiles();

  constructor(private readonly cfg: ResolverConfig) {}

  resolveFileEdges(extraction: FileExtraction, ctx: CallContext): GraphEdges["fileEdges"] {
    if (extraction.imports.length === 0) return [];
    const usedNames = goPackageNamesUsedByImportPath(this.cfg, extraction, ctx);
    return extraction.imports.flatMap((imp) => {
      const imported = this.projectPackageOf(imp, ctx);
      if (imported === undefined) return [];
      return this.filesUsedOf(imported, usedNames.get(imp.importText) ?? new Set(), ctx)
        .filter((relPath) => relPath !== extraction.relPath)
        .map((relPath) => importFileEdge(relPath, imp));
    });
  }

  private projectPackageOf(imp: ImportRef, ctx: CallContext): GoImportedPackage | undefined {
    const modules = this.cfg.moduleMaps?.forRoot(ctx.projectRoot);
    const packageDir = goImportPackageDir(imp.importText, modules);
    if (packageDir === undefined) return undefined;
    return { packageDir, packageName: modules?.packageNameOf(packageDir) ?? goAssumedPackageName(imp.importText) };
  }

  private filesUsedOf(imported: GoImportedPackage, names: ReadonlySet<string>, ctx: CallContext): string[] {
    const files = new Set<string>();
    for (const name of names) {
      const file = this.packageFiles.declaringFile(name, imported, ctx);
      if (file !== undefined) files.add(file);
    }
    if (files.size > 0) return [...files];
    const representative = this.packageFiles.representativeFile(imported, ctx);
    return representative === undefined ? [] : [representative];
  }
}
