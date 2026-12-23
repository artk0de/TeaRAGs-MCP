/**
 * One symbol table is built per run over every codegraph language and a
 * definition carries no `language` field, so an unfiltered lookup binds a
 * call to another language's namesake (bd tea-rags-mcp-329tb).
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_AMBIGUOUS_RESOLVE_MODE,
  type CallContext,
  type CallRef,
  type SymbolDefinition,
  type SymbolDefinitionKind,
} from "../../../../../../src/core/contracts/types/codegraph.js";
import { ObjcGlobalShortNameSymbolResolutionStrategy } from "../../../../../../src/core/domains/language/objc/resolver/strategies/index.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

function def(relPath: string, symbolId: string, symbolKind: SymbolDefinitionKind): SymbolDefinition {
  const segments = symbolId.split(/[#.]/);
  const shortName = segments.at(-1) ?? symbolId;
  return { symbolId, fqName: symbolId, shortName, relPath, scope: segments.slice(0, -1), symbolKind };
}

function contextWith(callerFile: string, defs: SymbolDefinition[], over: Partial<CallContext> = {}): CallContext {
  const symbolTable = new InMemoryGlobalSymbolTable();
  for (const each of defs) symbolTable.upsertFile(each.relPath, [each]);
  return { callerFile, callerScope: [], imports: [], symbolTable, ...over };
}

const CALLER = "Sources/App.m";
const bare: CallRef = { callText: "validate(x)", receiver: null, member: "validate", startLine: 5 };

describe("ObjcGlobalShortNameSymbolResolutionStrategy", () => {
  const strategy = new ObjcGlobalShortNameSymbolResolutionStrategy({ mode: DEFAULT_AMBIGUOUS_RESOLVE_MODE });

  it.each(["web/rules.ts", "Sources/Rules.swift"])("does not bind a C function call to a namesake in %s", (relPath) => {
    const ctx = contextWith(CALLER, [def(relPath, "validate", "function")]);
    expect(strategy.attempt(bare, ctx).kind).toBe("continue");
  });

  it.each(["Sources/Rules.m", "Sources/Rules.mm"])("keeps a C function defined in %s", (relPath) => {
    const ctx = contextWith(CALLER, [def(relPath, "validate", "function")]);
    expect(strategy.attempt(bare, ctx)).toEqual({
      kind: "resolved",
      target: { targetRelPath: relPath, targetSymbolId: "validate" },
    });
  });

  it("does not answer a message send whose receiver no pass typed", () => {
    const ctx = contextWith(CALLER, [def("Sources/Store.m", "Store#save", "method")]);
    const send: CallRef = { callText: "[store save]", receiver: "store", member: "save", startLine: 5 };
    expect(strategy.attempt(send, ctx).kind).toBe("continue");
  });
});
