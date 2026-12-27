/**
 * The package-level names a Go file uses through its imports (bd
 * tea-rags-mcp-anc5i): `storage.Open` uses `Open` of the package `storage`
 * names. The import → file edges are drawn from these. The walker collects the
 * qualified names with Go's scope rules applied
 * (`walker/passes/package-qualified-names.ts`); this side says which import a
 * qualifier is, which can take the imported package's own `package` clause.
 */

import type { CallContext, FileExtraction } from "../../../../../contracts/types/codegraph.js";
import { goImportsByQualifier, type ResolverConfig } from "./shared.js";

/**
 * The names each imported package is used by, keyed by IMPORT PATH: two imports
 * of one package (a blank one beside a named one) are one dependency, and a use
 * through either locates it for both. A qualifier that names no import of the
 * file is a package-level variable, and is dropped.
 */
export function goPackageNamesUsedByImportPath(
  cfg: ResolverConfig,
  extraction: FileExtraction,
  ctx: CallContext,
): ReadonlyMap<string, ReadonlySet<string>> {
  const imports = goImportsByQualifier(cfg, ctx);
  const namesByPath = new Map<string, Set<string>>();
  for (const qualifiedName of extraction.packageQualifiedNames ?? []) {
    const [qualifier, name] = qualifiedName.split(".");
    const importPath = imports.get(qualifier)?.importText;
    if (importPath === undefined) continue;
    const names = namesByPath.get(importPath);
    if (names === undefined) namesByPath.set(importPath, new Set([name]));
    else names.add(name);
  }
  return namesByPath;
}
