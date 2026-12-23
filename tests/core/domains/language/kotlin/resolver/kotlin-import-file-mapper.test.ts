/**
 * Which project file a Kotlin import names. Java and Kotlin compile to one
 * classpath, and a Kotlin file may declare several classes under any file name
 * (bd tea-rags-mcp-329tb.1).
 */
import { describe, expect, it } from "vitest";

import type { CallContext } from "../../../../../../src/core/contracts/types/codegraph.js";
import { KotlinImportFileMapper } from "../../../../../../src/core/domains/language/kotlin/resolver/kotlin-import-file-mapper.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const CALLER = "src/main/kotlin/com/app/Caller.kt";

/** A context over files, each named with the top-level classes it declares. */
function contextOver(files: Record<string, string[]>): CallContext {
  const symbolTable = new InMemoryGlobalSymbolTable();
  symbolTable.upsertFile(CALLER, [
    { symbolId: "Caller", fqName: "Caller", shortName: "Caller", relPath: CALLER, scope: [] },
  ]);
  for (const [relPath, names] of Object.entries(files)) {
    symbolTable.upsertFile(
      relPath,
      names.map((name) => ({ symbolId: name, fqName: name, shortName: name, relPath, scope: [] })),
    );
  }
  return { callerFile: CALLER, callerScope: [], imports: [], symbolTable };
}

describe("KotlinImportFileMapper", () => {
  const mapper = new KotlinImportFileMapper();
  const target = (files: Record<string, string[]>, importText = "com.acme.Repo") =>
    mapper.mapImportToFile(importText, CALLER, contextOver(files));

  it("maps an import of a Java class to its .java file", () => {
    const repo = "src/main/java/com/acme/Repo.java";
    expect(target({ [repo]: ["Repo"] })).toEqual({ kind: "project", relPath: repo });
  });

  it("maps an import of a class declared in a file of another name", () => {
    const models = "src/main/kotlin/com/acme/Models.kt";
    expect(target({ [models]: ["Order", "Repo"] })).toEqual({ kind: "project", relPath: models });
  });

  it("keeps the .kt file when a Java file spells the same class", () => {
    const kotlin = "a/src/main/kotlin/com/acme/Repo.kt";
    expect(target({ [kotlin]: ["Repo"], "b/src/main/java/com/acme/Repo.java": ["Repo"] })).toEqual({
      kind: "project",
      relPath: kotlin,
    });
  });

  it("does not take a Java class of another package as the import's file", () => {
    expect(target({ "src/main/java/com/acme/util/List.java": ["List"] }, "java.util.List")).toEqual({
      kind: "unknown",
    });
  });
});
