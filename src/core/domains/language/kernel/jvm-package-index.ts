/**
 * The project's JVM declarations by package and name (bd tea-rags-mcp-d9z2r.2),
 * from the `package` clause of each file and not from its directory. Java and
 * Kotlin share one index: they compile to one classpath.
 *
 * A type the grammar could not parse is in no file's names. The file it stands in
 * is known to be incomplete, and by convention carries the type's name, so it
 * enters the index under that name as an `assumed` declaration.
 */

import type {
  CallContext,
  PackageDeclarationFact,
  PackageLevelName,
  PackageTypeShape,
  RelPath,
} from "../../../contracts/types/codegraph.js";
import type { JvmPackageFile } from "./jvm-source-root.js";
import { RunScopedMemo } from "./run-scoped-memo.js";

/** One package-level declaration and the file holding it. */
export interface JvmPackageDeclaration extends JvmPackageFile, PackageLevelName {
  /** Read off the name of a file the grammar could not parse in full. */
  readonly assumed?: true;
}

type PackageDeclarationsByFile = NonNullable<CallContext["packageDeclarationsByFile"]>;

export class JvmPackageIndex {
  private readonly byPackage = new Map<string, Map<string, JvmPackageDeclaration[]>>();
  private readonly memberNames = new Set<string>();
  private readonly shapesByTypeName = new Map<string, PackageTypeShape[]>();

  constructor(private readonly declarationsByFile: PackageDeclarationsByFile) {
    for (const [relPath, fact] of Object.entries(declarationsByFile)) {
      const { packageName, names } = fact;
      for (const declared of names) this.add({ ...declared, relPath, packageName });
      const fileClass = kotlinFileClassName(relPath, names);
      if (fileClass !== undefined) this.add({ name: fileClass, relPath, packageName });
      const unparsedType = unparsedTypeName(relPath, fact);
      if (unparsedType !== undefined) this.add({ name: unparsedType, relPath, packageName, assumed: true });
      for (const memberName of fact.memberNames ?? []) this.addMember(memberName, relPath);
      for (const shape of fact.typeShapes ?? []) this.addShape(shape);
    }
  }

  packageOf(relPath: RelPath): string | undefined {
    return Object.hasOwn(this.declarationsByFile, relPath) ? this.declarationsByFile[relPath].packageName : undefined;
  }

  hasPackage(packageName: string): boolean {
    return this.byPackage.has(packageName);
  }

  declarationsOf(packageName: string, name: string): readonly JvmPackageDeclaration[] {
    return this.byPackage.get(packageName)?.get(name) ?? [];
  }

  /** Whether any type of the project has a method, a field or a property of this name. */
  isMemberName(name: string): boolean {
    return this.memberNames.has(name);
  }

  /** The nested types the file's own types inherit from the project's; inside those types they win over an import. */
  typeNamesInheritedBy(relPath: RelPath): ReadonlySet<string> {
    const inherited = new Set<string>();
    if (this.packageOf(relPath) === undefined) return inherited;
    const supertypes = new Set((this.declarationsByFile[relPath].typeShapes ?? []).flatMap((s) => s.supertypeNames));
    // A `Set` visits what is added while it is walked, each name once.
    for (const supertype of supertypes) {
      for (const { supertypeNames, nestedTypeNames } of this.shapesByTypeName.get(supertype) ?? []) {
        for (const name of nestedTypeNames) inherited.add(name);
        for (const name of supertypeNames) supertypes.add(name);
      }
    }
    return inherited;
  }

  /** Kotlin reads a Java `getSize()` as `size`. */
  private addMember(memberName: string, relPath: RelPath): void {
    this.memberNames.add(memberName);
    const property = relPath.endsWith(".java") ? /^get(\p{Lu})(.*)$/u.exec(memberName) : null;
    if (property !== null) this.memberNames.add(property[1].toLowerCase() + property[2]);
  }

  private addShape(shape: PackageTypeShape): void {
    const shapes = this.shapesByTypeName.get(shape.name);
    if (shapes === undefined) this.shapesByTypeName.set(shape.name, [shape]);
    else shapes.push(shape);
  }

  private add(declaration: JvmPackageDeclaration): void {
    const { packageName, name } = declaration;
    const names = this.byPackage.get(packageName) ?? new Map<string, JvmPackageDeclaration[]>();
    this.byPackage.set(packageName, names);
    const declarations = names.get(name);
    if (declarations === undefined) names.set(name, [declaration]);
    else declarations.push(declaration);
  }
}

/** The type an incomplete file is named after, unless the file declares it: `Entity.kt`, `Clock.jvm.kt`. */
function unparsedTypeName(relPath: RelPath, { incomplete, names }: PackageDeclarationFact): string | undefined {
  if (incomplete !== true) return undefined;
  const [base] = relPath.slice(relPath.lastIndexOf("/") + 1).split(".");
  const isDeclared = names.some(({ name, kind }) => name === base && kind === undefined);
  return /^\p{Lu}/u.test(base) && !isDeclared ? base : undefined;
}

/** The class Java reads a Kotlin file's functions and properties through: `text.kt` → `TextKt`. */
function kotlinFileClassName(relPath: RelPath, names: readonly PackageLevelName[]): string | undefined {
  if (!relPath.endsWith(".kt")) return undefined;
  if (!names.some(({ kind }) => kind === "callable" || kind === "extension")) return undefined;
  const base = relPath.slice(relPath.lastIndexOf("/") + 1, -".kt".length).replace(/\W/g, "_");
  return `${base.charAt(0).toUpperCase()}${base.slice(1)}Kt`;
}

const EMPTY_DECLARATIONS: PackageDeclarationsByFile = {};
const indexes = new RunScopedMemo<PackageDeclarationsByFile, JvmPackageIndex>();

/** The run's index, built once. */
export function jvmPackageIndexOf(ctx: CallContext): JvmPackageIndex {
  const declarations = ctx.packageDeclarationsByFile ?? EMPTY_DECLARATIONS;
  const held = indexes.get(ctx.runScope, declarations);
  if (held !== undefined) return held;
  const index = new JvmPackageIndex(declarations);
  indexes.set(ctx.runScope, declarations, index);
  return index;
}
