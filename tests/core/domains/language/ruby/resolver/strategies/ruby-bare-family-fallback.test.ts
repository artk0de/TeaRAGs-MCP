import { describe, expect, it } from "vitest";

import {
  DEFAULT_AMBIGUOUS_RESOLVE_MODE,
  type CallContext,
  type SymbolDefinition,
} from "../../../../../../../src/core/contracts/types/codegraph.js";
import { RubyDynamicDispatchResolver } from "../../../../../../../src/core/domains/language/ruby/resolver/strategies/index.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

describe("yeaf0: conflicting bare facts need a reachable member before pruning", () => {
  it.each([false, true])("class-only family evidence=%s", (classOnlyMember) => {
    const symbolTable = new InMemoryGlobalSymbolTable();
    const definitions: SymbolDefinition[] = [
      {
        symbolId: "Elsewhere::Packet",
        fqName: "Elsewhere::Packet",
        shortName: "Packet",
        scope: [],
        relPath: "fixture.rb",
        symbolKind: "class",
      },
      {
        symbolId: "Actual#headers",
        fqName: "Actual#headers",
        shortName: "headers",
        scope: ["Actual"],
        relPath: "fixture.rb",
        symbolKind: "method",
      },
    ];
    if (classOnlyMember) {
      definitions.push({
        symbolId: "Elsewhere::Packet.headers",
        fqName: "Elsewhere::Packet.headers",
        shortName: "headers",
        scope: ["Elsewhere::Packet"],
        relPath: "fixture.rb",
        symbolKind: "method",
      });
    }
    symbolTable.upsertFile("fixture.rb", definitions);
    const context: CallContext = {
      callerFile: "caller.rb",
      callerScope: ["Consumer"],
      imports: [],
      symbolTable,
      localCallBindings: { response: "get" },
      functionReturnTypes: { get: "Packet" },
    };
    const result = new RubyDynamicDispatchResolver({ mode: DEFAULT_AMBIGUOUS_RESOLVE_MODE }).resolveDispatch(
      { callText: "response.headers", receiver: "response", member: "headers", startLine: 3 },
      context,
    );
    expect(result.kind).toBe("edges");
    if (result.kind !== "edges") throw new Error("expected edge result");
    expect(
      result.edges.map((edge) => ({ kind: edge.edgeKind, target: edge.targetSymbolId, confidence: edge.confidence })),
    ).toEqual(classOnlyMember ? [] : [{ kind: "dynamic", target: "Actual#headers", confidence: 1 }]);
  });
});

it.each([false, true])("yeaf0: bare families preserve the prior fanout cap (over cap=%s)", (overCap) => {
  const symbolTable = new InMemoryGlobalSymbolTable();
  const define = (
    symbolId: string,
    shortName: string,
    symbolKind: "method" | "class" = "method",
  ): SymbolDefinition => ({ symbolId, fqName: symbolId, shortName, symbolKind, scope: [], relPath: "fixture.rb" });
  const defs = [
    define("First::Packet", "Packet", "class"),
    define("Shared::Base", "Base", "class"),
    define("Shared::Base#dispatch", "dispatch"),
  ];
  for (let i = 0; i < 985; i++) defs.push(define(`F#f${i}`, `f${i}`));
  for (let i = 0; i < 15; i++) for (let j = 0; j < 19; j++) defs.push(define(`H${j}#h${i}`, `h${i}`));
  for (let i = 0; i < (overCap ? 20 : 1); i++) defs.push(define(`Noise${i}#dispatch`, "dispatch"));
  symbolTable.upsertFile("fixture.rb", defs);
  const context: CallContext = {
    callerFile: "caller.rb",
    callerScope: ["Consumer"],
    imports: [],
    symbolTable,
    localCallBindings: { packet: "produce" },
    functionReturnTypes: { produce: "Packet" },
    classAncestors: { "First::Packet": ["Shared::Base"] },
  };
  const result = new RubyDynamicDispatchResolver({ mode: DEFAULT_AMBIGUOUS_RESOLVE_MODE }).resolveDispatch(
    { callText: "packet.dispatch", receiver: "packet", member: "dispatch", startLine: 3 },
    context,
  );
  if (overCap) expect(result).toEqual({ kind: "ambiguous", member: "dispatch", candidateCount: 21 });
  else {
    expect(result.kind).toBe("edges");
    if (result.kind !== "edges") throw new Error("expected edge result");
    expect(
      result.edges.map((edge) => ({ kind: edge.edgeKind, target: edge.targetSymbolId, confidence: edge.confidence })),
    ).toEqual([{ kind: "dynamic", target: "Shared::Base#dispatch", confidence: 1 }]);
  }
});
