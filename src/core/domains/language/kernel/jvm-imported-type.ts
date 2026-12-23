/**
 * Which JVM source files declare the type a fully-qualified import names (bd
 * tea-rags-mcp-329tb.1).
 *
 * Java and Kotlin compile to one classpath, so either may import a type the
 * other declares. The two languages place it differently: an importable Java
 * class lives in the `.java` file of its own name, while a Kotlin file has any
 * name and declares any number of types. So a Kotlin file answers when the
 * symbol table says it declares the type at top level and its directory is the
 * import's package.
 *
 * A Kotlin directory that leaves out the common root package (allowed by the
 * Kotlin conventions) does not answer: a definition carries no package, and
 * `util/List.kt` must not answer `java.util.List`.
 */

import type { RelPath, SymbolDefinition } from "../../../contracts/types/codegraph.js";

/**
 * `importedPath` is the import as a path without extension
 * (`com/acme/Repo`). `definitions` are the short-name hits of its last
 * segment, already restricted to the JVM family by the caller's lookup.
 */
export function jvmFilesDeclaringType(importedPath: string, definitions: readonly SymbolDefinition[]): RelPath[] {
  const packagePath = importedPath.slice(0, Math.max(0, importedPath.lastIndexOf("/")));
  const files = new Set<RelPath>();
  for (const { relPath, scope } of definitions) {
    if (scope.length > 0) continue;
    const declares = relPath.endsWith(".java")
      ? `/${relPath}`.endsWith(`/${importedPath}.java`)
      : `/${relPath.slice(0, Math.max(0, relPath.lastIndexOf("/")))}/`.endsWith(`/${packagePath}/`);
    if (declares) files.add(relPath);
  }
  return [...files];
}
