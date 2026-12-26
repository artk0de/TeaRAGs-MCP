/**
 * The package-level names a Go file uses through its imports, read off the
 * extraction (bd tea-rags-mcp-anc5i): `storage.Open(…)` uses `Open` of the
 * package `storage` names. The import → file edges are drawn from these.
 *
 * What the extraction carries, and so what counts:
 *   - calls and conversions, explicit generic instantiations and the head of a
 *     dotted receiver included (`storage.New().Load()`, `storage.T.Method(x)`);
 *   - the types of parameters, first results, locals and struct fields, and the
 *     composite literal a local is bound to (`identifierDeclarations`);
 *   - the types a struct or interface embeds (`typeDeclarations`);
 *   - the result type of a func-valued package-level variable
 *     (`functionReturnTypes`, which records the import path itself).
 * No channel carries the rest: a constant or variable read as a value, the type
 * and the initialiser of a package-level variable, a composite literal bound to
 * no name, a type nested in a map or a func type. An import used only that way
 * locates nothing, and the reader falls back to a file that stands for the
 * package.
 */

import type { CallContext, CallRef, FileExtraction } from "../../../../../contracts/types/codegraph.js";
import { goLocalAt } from "../../local-scope.js";
import { splitGoRecordedTypeName } from "../../type-name.js";
import { goImportsByQualifier, type ResolverConfig } from "./shared.js";

/** `qualifier.Name` at the start of an expression, whatever follows it. */
const GO_LEADING_SELECTOR = /^([\p{L}_][\p{L}\p{Nd}_]*)\.([\p{L}_][\p{L}\p{Nd}_]*)/u;

/** The callee as written: the walker reports a generic instantiation as a receiver-less member. */
function goCalleeText(call: Pick<CallRef, "receiver" | "member">): string {
  return call.receiver === null ? call.member : `${call.receiver}.${call.member}`;
}

/**
 * The names each imported package is used by, keyed by IMPORT PATH: two imports
 * of one package (a blank one beside a named one) are one dependency, and a use
 * through either locates it for both. A qualifier that is a LOCAL in scope at a
 * call names a value, not the package. A type position needs no such check:
 * there, the qualifier of a legal Go program is always a package.
 */
export function goPackageNamesUsedByImportPath(
  cfg: ResolverConfig,
  extraction: FileExtraction,
  ctx: CallContext,
): ReadonlyMap<string, ReadonlySet<string>> {
  const imports = goImportsByQualifier(cfg, ctx);
  const namesByPath = new Map<string, Set<string>>();
  const recordName = (importPath: string, name: string): void => {
    const names = namesByPath.get(importPath);
    if (names === undefined) namesByPath.set(importPath, new Set([name]));
    else names.add(name);
  };
  const recordExpression = (expression: string, isShadowed?: (qualifier: string) => boolean): void => {
    const selector = GO_LEADING_SELECTOR.exec(expression);
    if (selector === null) return;
    const [, qualifier, name] = selector;
    const imported = imports.get(qualifier);
    if (imported !== undefined && isShadowed?.(qualifier) !== true) recordName(imported.importText, name);
  };

  for (const chunk of extraction.chunks) {
    for (const call of chunk.calls) {
      recordExpression(goCalleeText(call), (qualifier) => goLocalAt(chunk, qualifier, call.startLine) !== undefined);
    }
  }
  for (const declaration of extraction.identifierDeclarations ?? []) {
    if (declaration.typeName !== undefined) recordExpression(declaration.typeName);
  }
  for (const declaration of extraction.typeDeclarations ?? []) {
    for (const embedded of declaration.conforms ?? []) recordExpression(embedded);
  }
  for (const recorded of Object.values(extraction.functionReturnTypes ?? {})) {
    const { importPath, typeName } = splitGoRecordedTypeName(recorded);
    if (importPath !== undefined) recordName(importPath, typeName);
  }
  return namesByPath;
}
