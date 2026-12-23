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
import { JavaCallResolver } from "../../../../../../src/core/domains/language/java/resolver/java-resolver.js";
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

const CALLER = "src/App.java";
const bare: CallRef = { callText: "validate()", receiver: null, member: "validate", startLine: 5 };
const scoped: CallRef = { callText: "Rules.validate()", receiver: "Rules", member: "validate", startLine: 5 };
const typed: CallRef = { callText: "client.fetch()", receiver: "client", member: "fetch", startLine: 5 };
const clientBinding: Partial<CallContext> = { localBindings: { client: [{ type: "Client", line: 1 }] } };

describe("JavaCallResolver on a polyglot symbol table", () => {
  const resolver = new JavaCallResolver(DEFAULT_AMBIGUOUS_RESOLVE_MODE);

  it("does not bind a bare call to a lone TypeScript namesake", () => {
    expect(resolver.resolve(bare, contextWith(CALLER, [def("web/rules.ts", "validate", "function")]))).toBeNull();
  });

  it("does not read a TypeScript namesake as ambiguity", () => {
    const ctx = contextWith(CALLER, [
      def("src/Rules.java", "Rules.validate", "method"),
      def("web/rules.ts", "validate", "function"),
    ]);
    expect(resolver.resolve(bare, ctx)).toEqual({ targetRelPath: "src/Rules.java", targetSymbolId: "Rules.validate" });
  });

  it("keeps a bare call into Kotlin", () => {
    const ctx = contextWith(CALLER, [def("src/Rules.kt", "validate", "function")]);
    expect(resolver.resolve(bare, ctx)).toEqual({ targetRelPath: "src/Rules.kt", targetSymbolId: "validate" });
  });

  it("does not bind a type-qualified call to a TypeScript class of the receiver's name", () => {
    const ctx = contextWith(CALLER, [def("web/rules.ts", "Rules.validate", "method")]);
    expect(resolver.resolve(scoped, ctx)).toBeNull();
  });

  it("keeps a type-qualified call into Kotlin", () => {
    const ctx = contextWith(CALLER, [def("src/Rules.kt", "Rules.validate", "method")]);
    expect(resolver.resolve(scoped, ctx)).toEqual({ targetRelPath: "src/Rules.kt", targetSymbolId: "Rules.validate" });
  });

  it("does not bind a typed receiver to a TypeScript class of the type's name", () => {
    const ctx = contextWith(CALLER, [def("web/client.ts", "Client#fetch", "method")], clientBinding);
    expect(resolver.resolve(typed, ctx)).toEqual({ targetRelPath: "Client", targetSymbolId: "Client#fetch" });
  });

  it("keeps a typed receiver declared in Kotlin", () => {
    const ctx = contextWith(CALLER, [def("src/Client.kt", "Client#fetch", "method")], clientBinding);
    expect(resolver.resolve(typed, ctx)).toEqual({ targetRelPath: "src/Client.kt", targetSymbolId: "Client#fetch" });
  });

  it("counts a declared type only TypeScript spells as external", () => {
    const ctx = contextWith(CALLER, [def("web/client.ts", "Client", "class")], clientBinding);
    expect(resolver.targetsExternalImport(typed, ctx)).toBe(true);
  });
});
