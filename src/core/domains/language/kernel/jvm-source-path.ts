/**
 * The JVM source family (bd tea-rags-mcp-329tb): the files a Java or a Kotlin
 * edge may point at. The run's symbol table holds every codegraph language and
 * a definition carries no `language` field, so the extension is the axis.
 *
 * FAMILY, not language: both compile to one classpath and call each other for
 * real — a Java class extends or injects a Kotlin one, a Kotlin file constructs
 * a Java type — so each resolver keeps the other's definitions. The rows are
 * the JVM rows of `CODEGRAPH_LANGUAGES`, a literal because `language` may not
 * import `trajectory`; a JVM language added there needs its extension here.
 */
const JVM_SOURCE_EXTENSIONS: readonly string[] = [".java", ".kt", ".kts"];

/** Whether a symbol-table `relPath` is a Java or Kotlin source file. */
export function isJvmSourcePath(relPath: string): boolean {
  return JVM_SOURCE_EXTENSIONS.some((extension) => relPath.endsWith(extension));
}
