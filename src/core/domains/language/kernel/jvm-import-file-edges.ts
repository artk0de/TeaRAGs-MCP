/**
 * Java and Kotlin import → file edges (bd tea-rags-mcp-d9z2r.2).
 *
 * The declared packages (`jvm-package-index.ts`) say which files an import can
 * mean, and the language's `ImportFileMapper`, which goes by the path an import
 * spells, adds its file unless that file declares another package. Among copies
 * the source root decides (`jvm-source-root.ts`): `chooseImportedTypeRoot` for
 * a type the import names, `chooseJvmSourceRoot` for everything else:
 *
 * - `a.b.name`: every file of the package declaring the name. A Kotlin statement
 *   takes all overloads of a function, and a type together with a factory
 *   function of its name; the two may live in different modules.
 * - `a.b.*`: the files declaring the names the importer uses. The walker leaves
 *   out the names the file declares or imports one by one; this side leaves out
 *   those of the importer's own package, the nested types its classes inherit,
 *   and a name two wildcards declare. A function or a property loses to any
 *   member of its name in the project, because the receiver's type is not known;
 *   an extension also needs its receiver type mentioned by the importer.
 * - `a.b.Type.*`: the file of the type. Its members are not in the index, so the
 *   edge does not wait for a used one.
 *
 * The implicit imports (`java.lang`, `kotlin`) need no list of names. Kotlin
 * looks at them after the wildcards, and Java rejects a name both declare, so a
 * used name a project package declares publicly is that package's.
 */

import type { CallContext, FileExtraction, GraphEdges, ImportRef } from "../../../contracts/types/codegraph.js";
import type { ImportFileMapper } from "../../../contracts/types/language.js";
import { importFileEdge } from "./import-file-edges.js";
import { jvmPackageIndexOf, type JvmPackageDeclaration, type JvmPackageIndex } from "./jvm-package-index.js";
import {
  chooseImportedTypeRoot,
  chooseJvmSourceRoot,
  isJvmFileVisibleFrom,
  type JvmPackageFile,
} from "./jvm-source-root.js";

export interface JvmImportFileEdgeDeps {
  readonly mapper: ImportFileMapper;
  /** Whether the language can import functions, properties and type aliases by name. */
  readonly importsCallables: boolean;
}

const WILDCARD = ".*";

/** One file's imports, read against the run's index. */
interface JvmImporterScope {
  readonly file: JvmPackageFile;
  readonly index: JvmPackageIndex;
  readonly ctx: CallContext;
  readonly mentionedTypeNames: ReadonlySet<string>;
  readonly inheritedTypeNames: ReadonlySet<string>;
}

export class JvmImportFileEdgeResolver {
  constructor(private readonly deps: JvmImportFileEdgeDeps) {}

  resolveFileEdges(extraction: FileExtraction, ctx: CallContext): GraphEdges["fileEdges"] {
    if (extraction.imports.length === 0) return [];
    const index = jvmPackageIndexOf(ctx);
    const { relPath } = extraction;
    const packageName = extraction.packageDeclaration?.packageName ?? index.packageOf(relPath) ?? "";
    const scope: JvmImporterScope = {
      file: { relPath, packageName },
      index,
      ctx,
      mentionedTypeNames: new Set(extraction.mentionedTypeNames),
      inheritedTypeNames: index.typeNamesInheritedBy(relPath),
    };
    return extraction.imports.flatMap((imp) => {
      const targets = new Set(this.filesNamedBy(imp, extraction, scope).map((file) => file.relPath));
      targets.delete(relPath);
      return [...targets].map((target) => importFileEdge(target, imp));
    });
  }

  private filesNamedBy(imp: ImportRef, extraction: FileExtraction, scope: JvmImporterScope): JvmPackageFile[] {
    const importText = imp.importText.replace(/[`\s]/g, "");
    if (!importText.endsWith(WILDCARD)) {
      return this.filesNamedByPath(importText, scope);
    }
    const prefix = importText.slice(0, -WILDCARD.length);
    if (!scope.index.hasPackage(prefix)) {
      return this.filesNamedByPath(prefix, scope, isType);
    }
    return this.filesOfPackageWildcard(prefix, extraction.packageQualifiedNames ?? [], scope);
  }

  private filesNamedByPath(
    importText: string,
    scope: JvmImporterScope,
    isWanted: (declaration: JvmPackageDeclaration) => boolean = () => true,
  ): JvmPackageFile[] {
    const mapped = this.declarationMappedFrom(importText, scope);
    const declared = this.declarationsNamedBy(importText, mapped, scope).filter(isWanted);
    const { types, callables } = candidatesByKind(declared, scope.file);
    return [
      ...chooseImportedTypeRoot(types, scope.file, mapped?.relPath),
      ...chooseJvmSourceRoot(callables, scope.file, mapped?.relPath),
    ];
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
      if (declared.length === 0 || scope.inheritedTypeNames.has(usedName)) return [];
      const ownPackage = scope.index.declarationsOf(scope.file.packageName, usedName.replace(/^\./, ""));
      if (ownPackage.length > 0) return [];
      if (others.some((other) => this.declarationsUsedAs(usedName, other, scope).length > 0)) return [];
      const { types, callables } = candidatesByKind(declared, scope.file);
      return [...chooseJvmSourceRoot(types, scope.file), ...chooseJvmSourceRoot(callables, scope.file)];
    });
  }

  /** `Name` may be anything the package declares, `.name` only an extension. */
  private declarationsUsedAs(
    usedName: string,
    packageName: string,
    scope: JvmImporterScope,
  ): readonly JvmPackageDeclaration[] {
    const isMemberRead = usedName.startsWith(".");
    const name = isMemberRead ? usedName.slice(1) : usedName;
    return this.importable(packageName, name, scope).filter(({ kind, receiverType }) => {
      if (kind === undefined || kind === "alias") return !isMemberRead;
      if (scope.index.isMemberName(name)) return false;
      if (kind === "callable") return !isMemberRead;
      return receiverType !== undefined && scope.mentionedTypeNames.has(receiverType);
    });
  }

  /** The declarations of the longest known package the text starts with; only a type has members. */
  private declarationsNamedBy(
    importText: string,
    mapped: JvmPackageDeclaration | undefined,
    scope: JvmImporterScope,
  ): readonly JvmPackageDeclaration[] {
    const segments = importText.split(".");
    for (let nameAt = segments.length - 1; nameAt > 0; nameAt--) {
      const declared = this.importable(segments.slice(0, nameAt).join("."), segments[nameAt], scope);
      const isWholeName = nameAt === segments.length - 1;
      const named = isWholeName ? declared : declared.filter(({ kind }) => kind === undefined);
      if (named.length > 0) return mapped === undefined || named.some(isInFile(mapped)) ? named : [...named, mapped];
    }
    return mapped === undefined ? [] : [mapped];
  }

  private importable(packageName: string, name: string, scope: JvmImporterScope): readonly JvmPackageDeclaration[] {
    const isOwnPackage = packageName === scope.file.packageName;
    return scope.index
      .declarationsOf(packageName, name)
      .filter(
        ({ hidden, kind }) => (hidden !== true || isOwnPackage) && (this.deps.importsCallables || kind === undefined),
      );
  }

  /**
   * The file whose path spells the import, unless it declares another package. It counts as the type it is named after,
   * but only assumed: whether it declares the type is for the index to say.
   */
  private declarationMappedFrom(
    importText: string,
    { file, index, ctx }: JvmImporterScope,
  ): JvmPackageDeclaration | undefined {
    const target = this.deps.mapper.mapImportToFile(importText, file.relPath, ctx);
    if (target.kind !== "project") return undefined;
    const { relPath } = target;
    const packageName = index.packageOf(relPath);
    if (packageName !== undefined && !canDeclare(packageName, importText)) return undefined;
    return { name: importText, relPath, packageName: packageName ?? "", assumed: true };
  }
}

/** `a.b` can declare `a.b.name` and `a.b.Type.member`, but `a` holds no `b.name`. */
function canDeclare(packageName: string, importText: string): boolean {
  if (packageName !== "" && !importText.startsWith(`${packageName}.`)) return false;
  const declared = packageName === "" ? importText : importText.slice(packageName.length + 1);
  return !declared.includes(".") || /^\p{Lu}/u.test(declared);
}

function isType({ kind }: JvmPackageDeclaration): boolean {
  return kind === undefined || kind === "alias";
}

function isParsed({ assumed }: JvmPackageDeclaration): boolean {
  return assumed !== true;
}

function isInFile({ relPath }: JvmPackageFile): (other: JvmPackageFile) => boolean {
  return (other) => other.relPath === relPath;
}

/**
 * Types and callables choose their source root apart: a factory function may sit in another module than the type it is
 * named after. A file only assumed to hold the type is no candidate when the importer can read a declaration of it.
 */
function candidatesByKind(
  declared: readonly JvmPackageDeclaration[],
  importer: JvmPackageFile,
): { types: JvmPackageDeclaration[]; callables: JvmPackageDeclaration[] } {
  const types = declared.filter(isType);
  const parsedTypes = types.filter(isParsed);
  const isDeclared = parsedTypes.some((file) => isJvmFileVisibleFrom(importer, file));
  return {
    types: isDeclared ? parsedTypes : types,
    callables: declared.filter((declaration) => !isType(declaration)),
  };
}

/** Every import of the file counts, also when one is resolved alone (`CallContext.imports`). */
function wildcardPackagesOf(ctx: CallContext): string[] {
  const packages = ctx.imports
    .map(({ importText }) => importText.replace(/[`\s]/g, ""))
    .filter((text) => text.endsWith(WILDCARD))
    .map((text) => text.slice(0, -WILDCARD.length));
  return [...new Set(packages)];
}
