import { describe, expect, it } from "vitest";

import {
  DEFAULT_AMBIGUOUS_RESOLVE_MODE,
  type CallContext,
  type CallRef,
  type DispatchEdge,
  type DispatchFanoutOutcome,
  type HierarchyView,
  type InheritanceEdge,
  type SymbolDefinition,
} from "../../../../../../../src/core/contracts/types/codegraph.js";
import {
  RubyConeDispatchResolver,
  type ResolverConfig,
} from "../../../../../../../src/core/domains/language/ruby/resolver/strategies/index.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const cfg: ResolverConfig = { mode: DEFAULT_AMBIGUOUS_RESOLVE_MODE };

describe("inferred module bounds retain CHA, RTA and cap semantics (58rsl)", () => {
  it.each([
    [
      "all includer declarations, excluding unrelated namesakes",
      8,
      [],
      [
        ["First#label", "cone", 0.5],
        ["Second#label", "cone", 0.5],
      ],
    ],
    ["RTA prunes to the instantiated includer", 8, ["First"], [["First#label", "cone", 1]]],
    ["the existing cap collapses to the module declaration", 1, [], [[null, "poly-base", 1]]],
  ] as const)("%s", (_name, coneMax, instantiated, expected) => {
    const symbolTable = tableWith(
      ["family.rb", [{ ...sym("Family", "Family", "family.rb", []), symbolKind: "module" }]],
      ...["First", "Second", "Outsider", "Nested::First"].map((owner): [string, SymbolDefinition[]] => [
        `${owner}.rb`,
        [
          { ...sym(owner, owner.split("::").at(-1)!, `${owner}.rb`, []), symbolKind: "class" },
          { ...sym(`${owner}#label`, "label", `${owner}.rb`, owner.split("::")), symbolKind: "method" },
        ],
      ]),
    );
    const binding = { line: 1, type: "Family" };
    const outcome = new RubyConeDispatchResolver({ ...cfg, coneMax }).resolveDispatch(
      { callText: "actor.label", receiver: "actor", member: "label", startLine: 2 },
      ctx({
        symbolTable,
        localBindings: { actor: [binding] },
        inferredParamBindings: { actor: binding },
        hierarchy: {
          getAncestors: (name) =>
            name === "First" || name === "Second"
              ? [
                  {
                    sourceFqName: name,
                    ancestorFqName: "Family",
                    ancestorSymbolId: "Family",
                    kind: "include" as const,
                    depth: 1,
                  },
                ]
              : [],
          getDescendants: (name) =>
            name === "Family"
              ? ["First", "Second"].map((sourceFqName) => ({
                  sourceFqName,
                  ancestorFqName: "Family",
                  ancestorSymbolId: "Family",
                  kind: "include" as const,
                  depth: 1,
                }))
              : [],
        },
        instantiatedTypes: new Set(instantiated),
      }),
    );
    expect(
      edgesOf(outcome)
        .map((edge) => [edge.targetSymbolId, edge.edgeKind, edge.confidence])
        .sort(),
    ).toEqual(expected);
    if (coneMax === 1) expect(edgesOf(outcome).map((edge) => edge.targetRelPath)).toEqual(["family.rb"]);
  });
});

const sym = (symbolId: string, shortName: string, relPath: string, scope: string[]): SymbolDefinition => ({
  symbolId,
  fqName: symbolId,
  shortName,
  relPath,
  scope,
});

const tableWith = (...files: [string, SymbolDefinition[]][]): InMemoryGlobalSymbolTable => {
  const t = new InMemoryGlobalSymbolTable();
  for (const [relPath, defs] of files) t.upsertFile(relPath, defs);
  return t;
};

/** Fake `HierarchyView` — only `getDescendants` is exercised by the cone. */
const hierarchyWith = (descendantsByAncestor: Record<string, string[]>): HierarchyView => ({
  getAncestors: () => [],
  getDescendants: (fqName: string): readonly InheritanceEdge[] =>
    (descendantsByAncestor[fqName] ?? []).map((sourceFqName) => ({
      sourceFqName,
      ancestorFqName: fqName,
      ancestorSymbolId: null,
      kind: "super",
      depth: 1,
    })),
});

const ctx = (over: Partial<CallContext> & Pick<CallContext, "symbolTable">): CallContext => ({
  callerFile: "app/caller.rb",
  callerScope: [],
  imports: [],
  ...over,
});

// `agent.check` where `agent` is locally typed `Agent`, and Agent has STI
// subclasses overriding `check`. The cone fans `agent.check` out to the
// overriding subclasses (bd tea-rags-mcp-2jet, variant A).
const call: CallRef = { callText: "agent.check", receiver: "agent", member: "check", startLine: 1 };

const agentBase: [string, SymbolDefinition[]] = [
  "app/models/agent.rb",
  [sym("Agent", "Agent", "app/models/agent.rb", []), sym("Agent#check", "check", "app/models/agent.rb", ["Agent"])],
];
const website: [string, SymbolDefinition[]] = [
  "app/agents/website_agent.rb",
  [
    sym("WebsiteAgent", "WebsiteAgent", "app/agents/website_agent.rb", []),
    sym("WebsiteAgent#check", "check", "app/agents/website_agent.rb", ["WebsiteAgent"]),
  ],
];
const twitter: [string, SymbolDefinition[]] = [
  "app/agents/twitter_agent.rb",
  [
    sym("TwitterAgent", "TwitterAgent", "app/agents/twitter_agent.rb", []),
    sym("TwitterAgent#check", "check", "app/agents/twitter_agent.rb", ["TwitterAgent"]),
  ],
];

const sortEdges = (edges: DispatchEdge[]): DispatchEdge[] =>
  [...edges].sort((a, b) => (a.targetSymbolId ?? "").localeCompare(b.targetSymbolId ?? ""));

// bd f2jsb: resolveDispatch now returns DispatchFanoutOutcome; existing
// assertions target the edges payload, so unwrap (throwing on `ambiguous`
// keeps the assertion strict — these fixtures never exceed the fan-out cap).
const edgesOf = (outcome: DispatchFanoutOutcome): DispatchEdge[] => {
  if (outcome.kind !== "edges") throw new Error(`expected edges outcome, got ${outcome.kind}`);
  return outcome.edges;
};

describe("RubyConeDispatchResolver", () => {
  const resolver = new RubyConeDispatchResolver(cfg);

  it("returns [] when the receiver is null (bare call never cones)", () => {
    const symbolTable = tableWith(agentBase, website);
    const out = edgesOf(
      resolver.resolveDispatch(
        { callText: "check", receiver: null, member: "check", startLine: 1 },
        ctx({ symbolTable, hierarchy: hierarchyWith({ Agent: ["WebsiteAgent"] }) }),
      ),
    );
    expect(out).toEqual([]);
  });

  it("returns [] when the receiver has no local binding (external never cones)", () => {
    const symbolTable = tableWith(agentBase, website);
    const out = edgesOf(
      resolver.resolveDispatch(call, ctx({ symbolTable, hierarchy: hierarchyWith({ Agent: ["WebsiteAgent"] }) })),
    );
    expect(out).toEqual([]);
  });

  it("returns [] when no hierarchy view is wired", () => {
    const symbolTable = tableWith(agentBase, website);
    const out = edgesOf(
      resolver.resolveDispatch(call, ctx({ symbolTable, localBindings: { agent: [{ line: 1, type: "Agent" }] } })),
    );
    expect(out).toEqual([]);
  });

  it("returns [] when the bound type has no descendants (not polymorphic)", () => {
    const symbolTable = tableWith(agentBase);
    const out = edgesOf(
      resolver.resolveDispatch(
        call,
        ctx({ symbolTable, localBindings: { agent: [{ line: 1, type: "Agent" }] }, hierarchy: hierarchyWith({}) }),
      ),
    );
    expect(out).toEqual([]);
  });

  it("returns [] when descendants exist but none override the member", () => {
    // WebsiteAgent declared but does NOT define `check` → not in the cone.
    const symbolTable = tableWith(agentBase, [
      "app/agents/website_agent.rb",
      [sym("WebsiteAgent", "WebsiteAgent", "app/agents/website_agent.rb", [])],
    ]);
    const out = edgesOf(
      resolver.resolveDispatch(
        call,
        ctx({
          symbolTable,
          localBindings: { agent: [{ line: 1, type: "Agent" }] },
          hierarchy: hierarchyWith({ Agent: ["WebsiteAgent"] }),
        }),
      ),
    );
    expect(out).toEqual([]);
  });

  it("fans out to the receiver's own declaration plus N overriding subtypes with confidence 1/(N+1) and edgeKind 'cone' (|overrides| ≤ K)", () => {
    const symbolTable = tableWith(agentBase, website, twitter);
    const out = sortEdges(
      edgesOf(
        resolver.resolveDispatch(
          call,
          ctx({
            symbolTable,
            localBindings: { agent: [{ line: 1, type: "Agent" }] },
            hierarchy: hierarchyWith({ Agent: ["WebsiteAgent", "TwitterAgent"] }),
          }),
        ),
      ),
    );
    expect(out).toEqual([
      {
        sourceSymbolId: null,
        targetRelPath: "app/models/agent.rb",
        targetSymbolId: "Agent#check",
        edgeKind: "cone",
        confidence: 1 / 3,
      },
      {
        sourceSymbolId: null,
        targetRelPath: "app/agents/twitter_agent.rb",
        targetSymbolId: "TwitterAgent#check",
        edgeKind: "cone",
        confidence: 1 / 3,
      },
      {
        sourceSymbolId: null,
        targetRelPath: "app/agents/website_agent.rb",
        targetSymbolId: "WebsiteAgent#check",
        edgeKind: "cone",
        confidence: 1 / 3,
      },
    ]);
  });

  it("collapses to a single poly-base edge to the base decl when |cone| > K", () => {
    const symbolTable = tableWith(agentBase, website, twitter);
    // K = 1 forces the >K branch with 2 overriding subtypes.
    const out = edgesOf(
      new RubyConeDispatchResolver({ ...cfg, coneMax: 1 }).resolveDispatch(
        call,
        ctx({
          symbolTable,
          localBindings: { agent: [{ line: 1, type: "Agent" }] },
          hierarchy: hierarchyWith({ Agent: ["WebsiteAgent", "TwitterAgent"] }),
        }),
      ),
    );
    expect(out).toEqual([
      {
        sourceSymbolId: null,
        targetRelPath: "app/models/agent.rb",
        targetSymbolId: "Agent#check",
        edgeKind: "poly-base",
        confidence: 1,
      },
    ]);
  });

  // bd tea-rags-mcp-0qaht.64: `Rack::Response` is a gem class; sinatra's
  // `class Response < ::Rack::Response` overrides `finish`. A receiver typed
  // `Rack::Response` is a Rack instance, so the cone declines instead of
  // fanning every `res.finish` to `Sinatra::Response#finish`.
  it("declines a receiver whose gem class a project class extends", () => {
    const symbolTable = tableWith([
      "lib/sinatra/base.rb",
      [
        { ...sym("Sinatra::Response", "Response", "lib/sinatra/base.rb", ["Sinatra"]), symbolKind: "class" },
        {
          ...sym("Sinatra::Response#finish", "finish", "lib/sinatra/base.rb", ["Sinatra", "Response"]),
          symbolKind: "method",
        },
      ],
    ]);
    const out = edgesOf(
      resolver.resolveDispatch(
        { callText: "res.finish", receiver: "res", member: "finish", startLine: 1 },
        ctx({
          symbolTable,
          localBindings: { res: [{ line: 1, type: "Rack::Response" }] },
          hierarchy: hierarchyWith({ "Rack::Response": ["Sinatra::Response"] }),
        }),
      ),
    );
    expect(out).toEqual([]);
  });

  // bd tea-rags-mcp-0qaht.60: graphql-ruby shape. `module Finalizer` defines
  // `ast_node`; `class RuntimeError` includes it; `InvalidNullError < RuntimeError`
  // overrides it. Every Ruby class is a runtime dispatch class, so `err.ast_node`
  // with `err` typed RuntimeError keeps the receiver's own declaration
  // (Finalizer#ast_node) beside the override.
  it("keeps the receiver's own (mixin) declaration beside the subtype override", () => {
    const symbolTable = tableWith(
      [
        "lib/finalizer.rb",
        [
          { ...sym("Finalizer", "Finalizer", "lib/finalizer.rb", []), symbolKind: "module" },
          { ...sym("Finalizer#ast_node", "ast_node", "lib/finalizer.rb", ["Finalizer"]), symbolKind: "method" },
        ],
      ],
      [
        "lib/runtime_error.rb",
        [{ ...sym("RuntimeError", "RuntimeError", "lib/runtime_error.rb", []), symbolKind: "class" }],
      ],
      [
        "lib/invalid_null_error.rb",
        [
          { ...sym("InvalidNullError", "InvalidNullError", "lib/invalid_null_error.rb", []), symbolKind: "class" },
          {
            ...sym("InvalidNullError#ast_node", "ast_node", "lib/invalid_null_error.rb", ["InvalidNullError"]),
            symbolKind: "method",
          },
        ],
      ],
    );
    const hierarchy: HierarchyView = {
      getAncestors: (fqName: string): readonly InheritanceEdge[] =>
        fqName === "RuntimeError"
          ? [
              {
                sourceFqName: "RuntimeError",
                ancestorFqName: "Finalizer",
                ancestorSymbolId: null,
                kind: "include",
                depth: 1,
              },
            ]
          : [],
      getDescendants: (fqName: string): readonly InheritanceEdge[] =>
        fqName === "RuntimeError"
          ? [
              {
                sourceFqName: "InvalidNullError",
                ancestorFqName: "RuntimeError",
                ancestorSymbolId: null,
                kind: "super",
                depth: 1,
              },
            ]
          : [],
    };
    const out = sortEdges(
      edgesOf(
        resolver.resolveDispatch(
          { callText: "err.ast_node", receiver: "err", member: "ast_node", startLine: 1 },
          ctx({ symbolTable, localBindings: { err: [{ line: 1, type: "RuntimeError" }] }, hierarchy }),
        ),
      ),
    );
    expect(out.map((e) => e.targetSymbolId)).toEqual(["Finalizer#ast_node", "InvalidNullError#ast_node"]);
  });
});
