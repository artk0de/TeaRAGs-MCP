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
import { KotlinCallResolver } from "../../../../../../src/core/domains/language/kotlin/resolver/kotlin-resolver.js";
import { KotlinGlobalShortNameSymbolResolutionStrategy } from "../../../../../../src/core/domains/language/kotlin/resolver/strategies/kotlin-global-short-name.js";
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

const CALLER = "src/App.kt";
const bare: CallRef = { callText: "validate()", receiver: null, member: "validate", startLine: 5 };
const typed: CallRef = { callText: "client.fetch()", receiver: "client", member: "fetch", startLine: 5 };
const clientBinding: Partial<CallContext> = { localBindings: { client: [{ type: "Client", line: 1 }] } };

describe("KotlinCallResolver on a polyglot symbol table", () => {
  const resolver = new KotlinCallResolver(DEFAULT_AMBIGUOUS_RESOLVE_MODE);

  it("does not bind a typed receiver to a TypeScript class of the type's name", () => {
    const ctx = contextWith(CALLER, [def("web/client.ts", "Client#fetch", "method")], clientBinding);
    expect(resolver.resolve(typed, ctx)).toBeNull();
  });

  it("does not read a TypeScript namesake as ambiguity", () => {
    const ctx = contextWith(
      CALLER,
      [def("src/Client.kt", "Client#fetch", "method"), def("web/client.ts", "Client#fetch", "method")],
      clientBinding,
    );
    expect(resolver.resolve(typed, ctx)).toEqual({ targetRelPath: "src/Client.kt", targetSymbolId: "Client#fetch" });
  });

  it("keeps a typed receiver declared in Java", () => {
    const ctx = contextWith(CALLER, [def("src/Client.java", "Client#fetch", "method")], clientBinding);
    expect(resolver.resolve(typed, ctx)).toEqual({ targetRelPath: "src/Client.java", targetSymbolId: "Client#fetch" });
  });
});

describe("KotlinGlobalShortNameSymbolResolutionStrategy", () => {
  const strategy = new KotlinGlobalShortNameSymbolResolutionStrategy({ mode: DEFAULT_AMBIGUOUS_RESOLVE_MODE });

  it("does not bind a bare call to a lone TypeScript namesake", () => {
    const ctx = contextWith(CALLER, [def("web/rules.ts", "validate", "function")]);
    expect(strategy.attempt(bare, ctx).kind).toBe("continue");
  });

  it("keeps a bare call into Java", () => {
    const ctx = contextWith(CALLER, [def("src/Rules.java", "Rules.validate", "method")]);
    expect(strategy.attempt(bare, ctx)).toEqual({
      kind: "resolved",
      target: { targetRelPath: "src/Rules.java", targetSymbolId: "Rules.validate" },
    });
  });

  it("does not answer a call whose receiver no pass typed", () => {
    const ctx = contextWith(CALLER, [def("src/Client.kt", "Client#fetch", "method")]);
    expect(strategy.attempt(typed, ctx).kind).toBe("continue");
  });
});
