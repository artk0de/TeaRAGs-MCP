/**
 * `get_naming_lexicon` MCP tool (bd tea-rags-mcp-4p3sb.12): a compact call
 * contract registered with the codegraph tools. The schema rejects a request
 * that asks for nothing, the handler forwards to `app.getNamingLexicon`, and a
 * budget keeps later edits from bloating the schema every client loads.
 * Absence without codegraph is covered by `codegraph-gating.test.ts`.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { toJsonSchemaCompat } from "@modelcontextprotocol/sdk/server/zod-json-schema-compat.js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { App, SchemaBuilder } from "../../../../src/core/api/index.js";
import { registerCodegraphTools } from "../../../../src/core/api/tools/codegraph.js";
import { foldColumnTables } from "../../../../src/core/api/tools/columns.js";
import type { TermAlternative } from "../../../../src/core/contracts/types/naming-lexicon.js";

interface RegisteredTool {
  config: {
    title: string;
    description: string;
    inputSchema: z.ZodObject;
    annotations: Record<string, boolean>;
  };
  handler: (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;
  app: App;
}

function registered(): RegisteredTool {
  const register = vi.fn();
  const app = {
    hasProvider: vi.fn(() => true),
    getNamingLexicon: vi.fn(),
  } as unknown as App;
  const schemaBuilder = { buildPresetSchema: vi.fn(() => z.enum(["bugHunt"])) } as unknown as SchemaBuilder;
  registerCodegraphTools({} as McpServer, { app, schemaBuilder, register });
  const call = register.mock.calls.find((c) => c[1] === "get_naming_lexicon");
  expect(call).toBeDefined();
  return { config: call?.[2] as RegisteredTool["config"], handler: call?.[3] as RegisteredTool["handler"], app };
}

describe("get_naming_lexicon", () => {
  it("is a read-only, idempotent tool", () => {
    expect(registered().config.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
  });

  it("rejects a request that asks for none of types / anchors / concept / names", () => {
    const { inputSchema } = registered().config;
    expect(inputSchema.safeParse({ project: "tea-rags" }).success).toBe(false);
    expect(inputSchema.safeParse({ project: "tea-rags", types: [], names: [] }).success).toBe(false);
  });

  it("rejects a concept without a language", () => {
    const { inputSchema } = registered().config;
    expect(inputSchema.safeParse({ project: "p", concept: "vendor envelope sync" }).success).toBe(false);
    expect(inputSchema.safeParse({ project: "p", concept: "vendor envelope sync", language: "ruby" }).success).toBe(
      true,
    );
  });

  it("accepts types, anchors and draft names with kind, type and callee", () => {
    const { inputSchema } = registered().config;
    expect(inputSchema.safeParse({ project: "p", types: ["TaxAutomationDocument"] }).success).toBe(true);
    expect(inputSchema.safeParse({ project: "p", anchors: ["Doc.find_doc!"] }).success).toBe(true);
    expect(
      inputSchema.safeParse({
        project: "p",
        pathPattern: "app/services/**",
        names: [
          { name: "row", kind: "local", type: "TaxAutomationDocument" },
          { name: "row", callee: { member: "find", receiver: "TaxAutomationDocument" } },
        ],
      }).success,
    ).toBe(true);
    expect(inputSchema.safeParse({ project: "p", names: [{ name: "row", kind: "variable" }] }).success).toBe(false);
  });

  it("forwards the request to app.getNamingLexicon and returns its answer as JSON text", async () => {
    const { handler, app } = registered();
    const answer = { scope: "", byType: [], names: [] };
    (app.getNamingLexicon as ReturnType<typeof vi.fn>).mockResolvedValue(answer);
    const args = {
      project: "p",
      language: "ruby",
      types: ["Doc"],
      names: [{ name: "row", kind: "local", callee: { member: "find_doc!" } }],
    };

    const result = await handler(args);

    expect(app.getNamingLexicon).toHaveBeenCalledWith(args);
    expect(JSON.parse(result.content[0].text)).toEqual(answer);
  });

  it("stays within the schema budget: description ≤ 400 chars, input schema ≤ 1.5 KB serialized", () => {
    const { config } = registered();
    expect(config.description.length).toBeLessThanOrEqual(400);
    // Converted the way the SDK lists a tool to clients.
    const inputSchema = toJsonSchemaCompat(config.inputSchema, { strictUnions: true, pipeStrategy: "input" });
    expect(JSON.stringify(inputSchema).length).toBeLessThanOrEqual(1536);
  });

  // Codex hand-listed a diff's names into names[] after review_changes had already judged them.
  it("says a diff's names come from review_changes naming, never hand-listed into names[]", () => {
    const { description } = registered().config;
    expect(description).toMatch(/diff[^;]*review_changes[^;]*naming/i);
    expect(description).toMatch(/never hand-list/i);
  });

  // bd tea-rags-mcp-433d2: CONFORMS is read as "the name is right" unless the contract says otherwise.
  it("says CONFORMS judges vocabulary, not whether the name fits the behaviour", () => {
    expect(registered().config.description).toMatch(/CONFORMS[^;]*vocabulary[^;]*not behaviou?r/i);
  });

  it("tells an agent which kind an attribute and a method name are, and how a collection draft is written", () => {
    const { config } = registered();
    const draft = (
      toJsonSchemaCompat(config.inputSchema) as {
        properties: { names: { items: { properties: Record<string, { description?: string; enum?: string[] }> } } };
      }
    ).properties.names.items.properties;
    expect(draft.kind.description).toMatch(/ivar.*attribute.*property.*field/i);
    expect(draft.kind.description).toMatch(/method.*return.*result type/i);
    expect(draft.typeMultiplicity.enum).toEqual(["one", "many"]);
    expect(draft.typeMultiplicity.description).toMatch(/element/i);
    expect(config.description).toMatch(/field/);
    expect(config.description).toMatch(/return/);
  });

  it("forwards a collection draft's typeMultiplicity", async () => {
    const { handler, app } = registered();
    vi.mocked(app.getNamingLexicon).mockResolvedValue({ scope: "", byType: [], names: [] });
    await handler({ collection: "c", names: [{ name: "items", type: "Item", typeMultiplicity: "many" }] });
    expect(vi.mocked(app.getNamingLexicon).mock.calls[0][0].names).toEqual([
      { name: "items", type: "Item", typeMultiplicity: "many" },
    ]);
  });

  // bd tea-rags-mcp-vi0wx: type and constant names are drafts of kind `type`, judged by the file they live in.
  it("accepts a type draft with path and extends, and rejects one without a path", () => {
    const { inputSchema } = registered().config;
    expect(
      inputSchema.safeParse({
        project: "p",
        names: [
          {
            name: "ResolutionOutcome",
            kind: "type",
            path: "src/x/strategies/new.ts",
            extends: "SymbolResolutionStrategy",
          },
          { name: "MAX_RETRIES", kind: "type", path: "src/x/limits.ts" },
        ],
      }).success,
    ).toBe(true);
    expect(inputSchema.safeParse({ project: "p", names: [{ name: "Commit", kind: "type" }] }).success).toBe(false);
  });

  // bd tea-rags-mcp-9yhnx: the draft's declaration kind decides directory-family membership —
  // the default strip dropped it, so an interface draft was judged as a class.
  it("keeps a type draft's symbolKind and rejects a kind no type draft declares", () => {
    const { inputSchema } = registered().config;
    const draft = { name: "ImportLookup", kind: "type", path: "src/x/ops/lookup.ts", symbolKind: "interface" };
    const parsed = inputSchema.parse({ project: "p", names: [draft] }) as { names: unknown[] };
    expect(parsed.names).toEqual([draft]);
    expect(inputSchema.safeParse({ project: "p", names: [{ ...draft, symbolKind: "method" }] }).success).toBe(false);
  });

  it("tells an agent the type-draft verdicts and fields", () => {
    const { config } = registered();
    const draft = (
      toJsonSchemaCompat(config.inputSchema) as {
        properties: { names: { items: { properties: Record<string, { description?: string; enum?: string[] }> } } };
      }
    ).properties.names.items.properties;
    expect(draft.kind.enum).toContain("type");
    expect(draft.path).toBeDefined();
    expect(draft.extends).toBeDefined();
    expect(config.description).toMatch(/COLLISION/);
    expect(config.description).toMatch(/alternatives/);
  });

  it("forwards a type draft unchanged", async () => {
    const { handler, app } = registered();
    vi.mocked(app.getNamingLexicon).mockResolvedValue({ scope: "", byType: [], names: [] });
    const names = [{ name: "Commit", kind: "type", path: "src/vcs/commit.ts", extends: "Base" }];
    await handler({ collection: "c", names });
    expect(vi.mocked(app.getNamingLexicon).mock.calls[0][0].names).toEqual(names);
  });

  // bd tea-rags-mcp-89k7k: the diff review moved to `review_changes` — the
  // naming tool no longer takes `changes`/`files`. bd tea-rags-mcp-89k7k.1.15:
  // a stray `changes`/`files` beside a valid request used to be stripped
  // silently, so a stale caller got a vocabulary answer and believed it had
  // reviewed a diff. Both keys are now rejected, with an error that names the
  // tool that owns diff review.
  it("no longer takes `changes` or `files` — the diff review lives in review_changes", () => {
    const { inputSchema, description } = registered().config;
    expect(inputSchema.safeParse({ project: "p", changes: {} }).success).toBe(false);
    expect(inputSchema.safeParse({ project: "p", files: ["src/a.ts"] }).success).toBe(false);
    expect(description).not.toMatch(/\bchanges\b/);
  });

  it("rejects `changes` or `files` beside a valid request, naming review_changes as the diff-review owner", () => {
    const { inputSchema } = registered().config;
    for (const stale of [{ changes: { base: "main" } }, { files: ["src/a.ts"] }]) {
      const parsed = inputSchema.safeParse({ project: "p", names: [{ name: "row" }], ...stale });
      expect(parsed.success, JSON.stringify(stale)).toBe(false);
      const issue = parsed.error?.issues.find((i) => i.path[0] === Object.keys(stale)[0]);
      expect(issue?.message).toMatch(/review_changes/);
    }
  });

  it("keeps one-line field descriptions and no examples", () => {
    const { properties } = toJsonSchemaCompat(registered().config.inputSchema) as {
      properties: Record<string, { description?: string; examples?: unknown }>;
    };
    for (const [field, spec] of Object.entries(properties)) {
      expect(spec.examples, field).toBeUndefined();
      expect(spec.description ?? "", field).not.toMatch(/\n/);
    }
  });

  // bd tea-rags-mcp-in1yu.2: the match is lexical, so only the reader can tell whether a name fits its term.
  it("tells the reader to compare a declared term's meaning with the code", () => {
    expect(registered().config.description).toMatch(/declaredTerms[^.]*compare means with what code does/);
  });

  it("returns declared terms and a declared alternative whole", async () => {
    const { handler, app } = registered();
    const declared = { word: "signals", replaces: "metadata", source: "declared", heads: [], domains: [], lift: 0 };
    const evidence = { n: 0, boundTypes: 0, collision: false };
    vi.mocked(app.getNamingLexicon).mockResolvedValue({
      scope: "",
      byType: [],
      concept: { terms: [], declared: [{ term: "mapper", means: "translates one identifier into another" }] },
      names: [
        { name: "GitFileMetadata", verdict: "CONFORMS", evidence, alternatives: [declared as TermAlternative] },
        { name: "PathMapper", verdict: "NEW_TERM", topTerms: [], evidence },
      ],
      declaredTerms: [
        { term: "mapper", means: "translates one identifier into another" },
        { term: "stats", means: "distribution of a value" },
      ],
    });
    const result = await handler({ collection: "c", names: [{ name: "GitFileMetadata" }] });
    const answer = foldColumnTables(JSON.parse(result.content[0].text)) as Record<string, unknown>;
    expect(answer.declaredTerms).toEqual([
      { term: "mapper", means: "translates one identifier into another" },
      { term: "stats", means: "distribution of a value" },
    ]);
    expect(answer.names).toEqual([
      expect.objectContaining({ name: "GitFileMetadata", alternatives: [declared] }),
      expect.objectContaining({ name: "PathMapper", verdict: "NEW_TERM" }),
    ]);
  });
});
