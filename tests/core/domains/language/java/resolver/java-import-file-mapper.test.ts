import { describe, expect, it } from "vitest";

import type { CallContext, SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import { JavaImportFileMapper } from "../../../../../../src/core/domains/language/java/resolver/java-import-file-mapper.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

/**
 * bd tea-rags-mcp-vfmfg — which project file a Java import names, answered
 * from symbol-table membership. The synthesised `com/foo/Bar.java` names no
 * file in a Maven layout (`src/main/java/com/foo/Bar.java`), and for a JDK
 * import (`java.util.Objects`) it names a file the project cannot contain.
 */

const classDef = (name: string, relPath: string): SymbolDefinition => ({
  symbolId: name,
  fqName: name,
  shortName: name,
  relPath,
  scope: [],
});

const ctxOver = (...files: [string, SymbolDefinition[]][]): CallContext => {
  const symbolTable = new InMemoryGlobalSymbolTable();
  for (const [relPath, defs] of files) symbolTable.upsertFile(relPath, defs);
  return { callerFile: "src/main/java/com/app/Caller.java", callerScope: [], imports: [], symbolTable };
};

const mapper = new JavaImportFileMapper();
const CALLER = "src/main/java/com/app/Caller.java";

describe("JavaImportFileMapper", () => {
  it("maps a class import to the project file under its source root", () => {
    const ctx = ctxOver(
      [CALLER, [classDef("Caller", CALLER)]],
      ["src/main/java/com/foo/Bar.java", [classDef("Bar", "src/main/java/com/foo/Bar.java")]],
    );
    expect(mapper.mapImportToFile("com.foo.Bar", CALLER, ctx)).toEqual({
      kind: "project",
      relPath: "src/main/java/com/foo/Bar.java",
    });
  });

  it("maps a static member import to the file of its class", () => {
    const ctx = ctxOver(
      [CALLER, [classDef("Caller", CALLER)]],
      ["src/main/java/com/foo/Bar.java", [classDef("Bar", "src/main/java/com/foo/Bar.java")]],
    );
    expect(mapper.mapImportToFile("com.foo.Bar.helper", CALLER, ctx)).toEqual({
      kind: "project",
      relPath: "src/main/java/com/foo/Bar.java",
    });
  });

  it("maps an import whose synthesised path IS the relPath (no source root)", () => {
    const ctx = ctxOver(
      [CALLER, [classDef("Caller", CALLER)]],
      ["com/foo/Bar.java", [classDef("Bar", "com/foo/Bar.java")]],
    );
    expect(mapper.mapImportToFile("com.foo.Bar", CALLER, ctx)).toEqual({
      kind: "project",
      relPath: "com/foo/Bar.java",
    });
  });

  it("answers external for a class the project does not hold (JDK import)", () => {
    const ctx = ctxOver([CALLER, [classDef("Caller", CALLER)]]);
    expect(mapper.mapImportToFile("java.util.Objects", CALLER, ctx)).toEqual({ kind: "external" });
  });

  it("does not take a same-named class in ANOTHER package as the import's file", () => {
    const ctx = ctxOver(
      [CALLER, [classDef("Caller", CALLER)]],
      ["src/main/java/com/app/Objects.java", [classDef("Objects", "src/main/java/com/app/Objects.java")]],
    );
    expect(mapper.mapImportToFile("java.util.Objects", CALLER, ctx)).toEqual({ kind: "external" });
  });

  it("answers unknown for a wildcard import — a package is not a file", () => {
    const ctx = ctxOver([CALLER, [classDef("Caller", CALLER)]]);
    expect(mapper.mapImportToFile("com.foo.*", CALLER, ctx)).toEqual({ kind: "unknown" });
  });

  it("answers unknown against an empty symbol table — nothing to decide from", () => {
    const ctx = ctxOver();
    expect(mapper.mapImportToFile("java.util.Objects", CALLER, ctx)).toEqual({ kind: "unknown" });
  });

  it("answers unknown when two source roots hold the same class", () => {
    const ctx = ctxOver(
      [CALLER, [classDef("Caller", CALLER)]],
      ["a/src/main/java/com/foo/Bar.java", [classDef("Bar", "a/src/main/java/com/foo/Bar.java")]],
      ["b/src/main/java/com/foo/Bar.java", [classDef("Bar", "b/src/main/java/com/foo/Bar.java")]],
    );
    expect(mapper.mapImportToFile("com.foo.Bar", CALLER, ctx)).toEqual({ kind: "unknown" });
  });

  // bd tea-rags-mcp-329tb.1: Java and Kotlin compile to one classpath.
  it("maps an import of a Kotlin class to its .kt file", () => {
    const repo = "src/main/kotlin/com/acme/Repo.kt";
    const ctx = ctxOver([CALLER, [classDef("Caller", CALLER)]], [repo, [classDef("Repo", repo)]]);
    expect(mapper.mapImportToFile("com.acme.Repo", CALLER, ctx)).toEqual({ kind: "project", relPath: repo });
  });

  it("maps an import of a Kotlin class whose file is named after something else", () => {
    const models = "src/main/kotlin/com/acme/Models.kt";
    const ctx = ctxOver(
      [CALLER, [classDef("Caller", CALLER)]],
      [models, [classDef("Order", models), classDef("Repo", models)]],
    );
    expect(mapper.mapImportToFile("com.acme.Repo", CALLER, ctx)).toEqual({ kind: "project", relPath: models });
  });

  it("does not take a Kotlin class of another package as the import's file", () => {
    const list = "src/main/kotlin/com/acme/util/List.kt";
    const ctx = ctxOver([CALLER, [classDef("Caller", CALLER)]], [list, [classDef("List", list)]]);
    expect(mapper.mapImportToFile("java.util.List", CALLER, ctx)).toEqual({ kind: "external" });
  });

  it("does not take a nested Kotlin class as the top-level class an import names", () => {
    const models = "src/main/kotlin/com/acme/Models.kt";
    const nested = { ...classDef("Repo", models), symbolId: "Order.Repo", fqName: "Order.Repo", scope: ["Order"] };
    const ctx = ctxOver([CALLER, [classDef("Caller", CALLER)]], [models, [classDef("Order", models), nested]]);
    expect(mapper.mapImportToFile("com.acme.Repo", CALLER, ctx)).toEqual({ kind: "external" });
  });

  it("does not take a second class of a .java file, which no import reaches", () => {
    const foo = "src/main/java/com/acme/Foo.java";
    const ctx = ctxOver([CALLER, [classDef("Caller", CALLER)]], [foo, [classDef("Foo", foo), classDef("Repo", foo)]]);
    expect(mapper.mapImportToFile("com.acme.Repo", CALLER, ctx)).toEqual({ kind: "external" });
  });

  it("keeps the .java file when a Kotlin file spells the same class", () => {
    const java = "a/src/main/java/com/foo/Bar.java";
    const kotlin = "b/src/main/kotlin/com/foo/Bar.kt";
    const ctx = ctxOver([java, [classDef("Bar", java)]], [kotlin, [classDef("Bar", kotlin)]]);
    expect(mapper.mapImportToFile("com.foo.Bar", CALLER, ctx)).toEqual({ kind: "project", relPath: java });
  });

  it("answers unknown when two Kotlin source roots hold the same class", () => {
    const one = "a/src/main/kotlin/com/foo/Bar.kt";
    const two = "b/src/main/kotlin/com/foo/Bar.kt";
    const ctx = ctxOver([one, [classDef("Bar", one)]], [two, [classDef("Bar", two)]]);
    expect(mapper.mapImportToFile("com.foo.Bar", CALLER, ctx)).toEqual({ kind: "unknown" });
  });
});
