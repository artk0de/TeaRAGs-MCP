/**
 * The project's JVM declarations by package and name (bd tea-rags-mcp-d9z2r.2),
 * from the `package` clause of each file and not from its directory. Java and
 * Kotlin share one index: they compile to one classpath.
 */

import type { CallContext, PackageLevelName, RelPath } from "../../../contracts/types/codegraph.js";
import type { JvmPackageFile } from "./jvm-source-root.js";
import { RunScopedMemo } from "./run-scoped-memo.js";

/** One package-level declaration and the file holding it. */
export interface JvmPackageDeclaration extends JvmPackageFile, PackageLevelName {}

type PackageDeclarationsByFile = NonNullable<CallContext["packageDeclarationsByFile"]>;

export class JvmPackageIndex {
  private readonly byPackage = new Map<string, Map<string, JvmPackageDeclaration[]>>();

  constructor(private readonly declarationsByFile: PackageDeclarationsByFile) {
    for (const [relPath, { packageName, names }] of Object.entries(declarationsByFile)) {
      for (const declared of names) this.add({ ...declared, relPath, packageName });
      const fileClass = kotlinFileClassName(relPath, names);
      if (fileClass !== undefined) this.add({ name: fileClass, relPath, packageName });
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

  private add(declaration: JvmPackageDeclaration): void {
    const { packageName, name } = declaration;
    const names = this.byPackage.get(packageName) ?? new Map<string, JvmPackageDeclaration[]>();
    this.byPackage.set(packageName, names);
    const declarations = names.get(name);
    if (declarations === undefined) names.set(name, [declaration]);
    else declarations.push(declaration);
  }
}

/** The class Java reads a Kotlin file's functions and properties through: `text.kt` → `TextKt`. */
function kotlinFileClassName(relPath: RelPath, names: readonly PackageLevelName[]): string | undefined {
  if (!relPath.endsWith(".kt")) return undefined;
  if (!names.some(({ kind }) => kind === "callable" || kind === "extension")) return undefined;
  const base = relPath.slice(relPath.lastIndexOf("/") + 1, -".kt".length);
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
