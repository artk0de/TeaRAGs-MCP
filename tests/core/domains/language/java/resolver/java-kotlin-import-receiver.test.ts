/**
 * A Java call through an import of a Kotlin class (bd tea-rags-mcp-329tb.1).
 * A Kotlin file may declare several classes, so the file alone does not name
 * the owner of the called member.
 */
import { describe, expect, it } from "vitest";

import type { CallContext, CallRef, SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import { JavaCallResolver } from "../../../../../../src/core/domains/language/java/resolver/java-resolver.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const MODELS = "src/main/kotlin/com/acme/Models.kt";
const call: CallRef = { callText: "Repo.save()", receiver: "Repo", member: "save", startLine: 5 };

function def(relPath: string, symbolId: string): SymbolDefinition {
  const segments = symbolId.split(/[#.]/);
  const isMember = segments.length > 1;
  return {
    symbolId,
    fqName: symbolId,
    shortName: segments[segments.length - 1],
    relPath,
    scope: segments.slice(0, -1),
    symbolKind: isMember ? "method" : "class",
  };
}

function contextOver(files: Record<string, string[]>): CallContext {
  const symbolTable = new InMemoryGlobalSymbolTable();
  for (const [relPath, ids] of Object.entries(files)) {
    symbolTable.upsertFile(
      relPath,
      ids.map((id) => def(relPath, id)),
    );
  }
  return {
    callerFile: "src/main/java/com/app/App.java",
    callerScope: ["App", "run"],
    imports: [{ importText: "com.acme.Repo", startLine: 1 }],
    symbolTable,
  };
}

describe("JavaCallResolver through an import of a Kotlin class", () => {
  const resolver = new JavaCallResolver();

  it("resolves the member of the imported class, not of its file's other class", () => {
    const ctx = contextOver({ [MODELS]: ["Repo", "Repo.save", "Order", "Order.save"] });
    expect(resolver.resolve(call, ctx)).toEqual({ targetRelPath: MODELS, targetSymbolId: "Repo.save" });
    expect(resolver.targetsExternalImport(call, ctx)).toBe(false);
  });

  it("keeps a file-only edge when only the file's other class declares the member", () => {
    const ctx = contextOver({ [MODELS]: ["Repo", "Order", "Order.save"] });
    expect(resolver.resolve(call, ctx)).toEqual({ targetRelPath: MODELS, targetSymbolId: null });
  });

  it("names no file for a class two Kotlin source roots declare", () => {
    const ctx = contextOver({ "a/com/acme/Repo.kt": ["Repo", "Repo.save"], "b/com/acme/Repo.kt": ["Repo"] });
    expect(resolver.resolve(call, ctx)).toBeNull();
    expect(resolver.targetsExternalImport(call, ctx)).toBe(false);
  });
});
