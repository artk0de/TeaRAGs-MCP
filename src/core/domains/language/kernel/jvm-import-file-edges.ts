/**
 * Java and Kotlin import → file edges (bd tea-rags-mcp-d9z2r.2).
 *
 * The language's `ImportFileMapper` answers first, by the path an import spells;
 * every edge it finds stays. The declared packages (`jvm-package-index.ts`) add
 * what a path cannot say:
 *
 * - `a.b.name`: every file of the package declaring the name. A Kotlin statement
 *   takes all overloads of a function, and a type together with a factory
 *   function of its name.
 * - `a.b.*`: the files declaring the names the importer uses. The walker leaves
 *   out the names the file declares or imports one by one; this side leaves out
 *   those of the importer's own package, and a name two wildcards declare.
 * - `a.b.Type.*`: the file of the type. Its members are not in the index, so the
 *   edge does not wait for a used one.
 *
 * The implicit imports (`java.lang`, `kotlin`) need no list of names. Kotlin
 * looks at them after the wildcards, and Java rejects a name both declare, so a
 * used name a project package declares publicly is that package's.
 */

import type {
  CallContext,
  FileExtraction,
  GraphEdges,
  ImportRef,
  SymbolDefinition,
} from "../../../contracts/types/codegraph.js";
import type { ImportFileMapper } from "../../../contracts/types/language.js";
import { importFileEdge } from "./import-file-edges.js";
import { jvmPackageIndexOf, type JvmPackageDeclaration, type JvmPackageIndex } from "./jvm-package-index.js";
import {
  chooseJvmSourceRoot,
  inSameJvmSourceRoot,
  isVisibleToJvmFile,
  type JvmPackageFile,
} from "./jvm-source-root.js";

export interface JvmImportFileEdgeDeps {
  readonly mapper: ImportFileMapper;
  /** Whether the language can import functions, properties and type aliases by name. */
  readonly importsCallables: boolean;
  readonly lookupByShortName: (ctx: CallContext, name: string) => readonly SymbolDefinition[];
}

const WILDCARD = ".*";

/** One file's imports, read against the run's index. */
interface JvmImporterScope {
  readonly file: JvmPackageFile;
  readonly index: JvmPackageIndex;
  readonly ctx: CallContext;
}

export class JvmImportFileEdgeResolver {
  constructor(private readonly deps: JvmImportFileEdgeDeps) {}

  resolveFileEdges(extraction: FileExtraction, ctx: CallContext): GraphEdges["fileEdges"] {
    if (extraction.imports.length === 0) return [];
    const index = jvmPackageIndexOf(ctx);
    const { relPath } = extraction;
    const packageName = extraction.packageDeclaration?.packageName ?? index.packageOf(relPath) ?? "";
    const scope: JvmImporterScope = { file: { relPath, packageName }, index, ctx };
    return extraction.imports.flatMap((imp) => {
      const targets = new Set(this.filesNamedBy(imp, extraction, scope).map((file) => file.relPath));
      targets.delete(relPath);
      return [...targets].map((target) => importFileEdge(target, imp));
    });
  }

  private filesNamedBy(imp: ImportRef, extraction: FileExtraction, scope: JvmImporterScope): JvmPackageFile[] {
    const importText = imp.importText.replace(/[`\s]/g, "");
    if (!importText.endsWith(WILDCARD)) return this.filesOfNamedImport(importText, scope);
    const prefix = importText.slice(0, -WILDCARD.length);
    if (!scope.index.hasPackage(prefix)) return this.filesOfTypeWildcard(prefix, scope);
    return this.filesOfPackageWildcard(prefix, extraction.packageQualifiedNames ?? [], scope);
  }

  private filesOfNamedImport(importText: string, scope: JvmImporterScope): JvmPackageFile[] {
    const declared = this.declarationsNamedBy(importText, scope.index);
    const mapped = this.fileMappedFrom(importText, scope);
    if (mapped === undefined || !isVisibleToJvmFile(mapped, scope.file)) {
      return chooseJvmSourceRoot(declared, scope.file);
    }
    return [mapped, ...inSameJvmSourceRoot(declared, mapped)];
  }

  private filesOfTypeWildcard(typeName: string, scope: JvmImporterScope): JvmPackageFile[] {
    const mapped = this.fileMappedFrom(typeName, scope);
    if (mapped !== undefined) return isVisibleToJvmFile(mapped, scope.file) ? [mapped] : [];
    const types = this.declarationsNamedBy(typeName, scope.index).filter(({ kind }) => kind === undefined);
    return chooseJvmSourceRoot(types, scope.file);
  }

  private filesOfPackageWildcard(
    packageName: string,
    usedNames: readonly string[],
    scope: JvmImporterScope,
  ): JvmPackageFile[] {
    if (packageName === scope.file.packageName) return [];
    const others = wildcardPackagesOf(scope.ctx).filter((other) => other !== packageName);
    return usedNames.flatMap((usedName) => {
      const declared = this.declarationsUsedAs(usedName, packageName, scope);
      if (declared.length === 0) return [];
      const ownPackage = scope.index.declarationsOf(scope.file.packageName, usedName.replace(/^\./, ""));
      if (ownPackage.length > 0) return [];
      if (others.some((other) => this.declarationsUsedAs(usedName, other, scope).length > 0)) return [];
      return chooseJvmSourceRoot(declared, scope.file);
    });
  }

  private declarationsUsedAs(
    usedName: string,
    packageName: string,
    scope: JvmImporterScope,
  ): readonly JvmPackageDeclaration[] {
    if (!usedName.startsWith(".")) return this.importable(scope.index.declarationsOf(packageName, usedName));
    const name = usedName.slice(1);
    const extensions = this.importable(scope.index.declarationsOf(packageName, name)).filter(
      ({ kind }) => kind === "extension",
    );
    // A member wins over an extension, and the receiver's type is not known here.
    if (extensions.length === 0 || this.isMemberName(name, scope.ctx)) return [];
    return extensions;
  }

  private isMemberName(name: string, ctx: CallContext): boolean {
    return this.deps.lookupByShortName(ctx, name).some(({ scope }) => scope.length > 0);
  }

  /** The declarations of the longest known package the text starts with; only a type has members. */
  private declarationsNamedBy(importText: string, index: JvmPackageIndex): readonly JvmPackageDeclaration[] {
    const segments = importText.split(".");
    for (let nameAt = segments.length - 1; nameAt > 0; nameAt--) {
      const declared = this.importable(index.declarationsOf(segments.slice(0, nameAt).join("."), segments[nameAt]));
      const isWholeName = nameAt === segments.length - 1;
      const named = isWholeName ? declared : declared.filter(({ kind }) => kind === undefined);
      if (named.length > 0) return named;
    }
    return [];
  }

  private importable(declarations: readonly JvmPackageDeclaration[]): readonly JvmPackageDeclaration[] {
    return declarations.filter(
      ({ hidden, kind }) => hidden !== true && (this.deps.importsCallables || kind === undefined),
    );
  }

  private fileMappedFrom(importText: string, { file, index, ctx }: JvmImporterScope): JvmPackageFile | undefined {
    const target = this.deps.mapper.mapImportToFile(importText, file.relPath, ctx);
    if (target.kind !== "project") return undefined;
    return { relPath: target.relPath, packageName: index.packageOf(target.relPath) ?? "" };
  }
}

/** Every import of the file counts, also when one is resolved alone (`CallContext.imports`). */
function wildcardPackagesOf(ctx: CallContext): string[] {
  const packages = ctx.imports
    .map(({ importText }) => importText.replace(/[`\s]/g, ""))
    .filter((text) => text.endsWith(WILDCARD))
    .map((text) => text.slice(0, -WILDCARD.length));
  return [...new Set(packages)];
}
