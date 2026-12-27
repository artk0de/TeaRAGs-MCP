/**
 * `review_changes` MCP tool (bd tea-rags-mcp-89k7k.1.4, F3): the sections enum
 * is DERIVED from the live provider registry (an id with no provider is
 * rejected at the boundary, so an agent asking for a section never has to
 * guess whether it ran; `architecture` joined the accepted set when its
 * provider shipped, slice 2), the default is all registered sections, and the
 * handler forwards to `app.reviewChanges`. Absence without codegraph is the
 * registrar's gate.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";

import type { App } from "../../../../src/core/api/index.js";
import type { McpToolResult } from "../../../../src/core/api/tools/format.js";
import {
  enforceResponseBudget,
  type ResponseRowsPolicy,
  type ResponseTruncation,
} from "../../../../src/core/api/tools/response-budget.js";
import { registerReviewChangesTool } from "../../../../src/core/api/tools/review-changes.js";
import { AGENT_CONTEXT_GUIDES } from "../../../../src/mcp/resources/generated/agent-context.js";

const REVIEW_GUIDE = AGENT_CONTEXT_GUIDES.review ?? "";

interface RegisteredTool {
  config: {
    title: string;
    description: string;
    inputSchema: { safeParse: (input: unknown) => { success: boolean } };
    annotations: Record<string, boolean>;
  };
  handler: (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;
  app: App;
}

function registered(hasCodegraph = true): RegisteredTool | undefined {
  const register = vi.fn();
  const app = {
    hasProvider: vi.fn(() => hasCodegraph),
    reviewChanges: vi.fn(),
    reviewSectionIds: () => ["naming", "incompleteChange", "cohesion", "architecture", "norms"] as const,
  } as unknown as App;
  registerReviewChangesTool({} as McpServer, { app, register });
  const call = register.mock.calls.find((c) => c[1] === "review_changes");
  if (call === undefined) return undefined;
  return { config: call[2] as RegisteredTool["config"], handler: call[3] as RegisteredTool["handler"], app };
}

describe("review_changes registration", () => {
  it("registers when the codegraph provider is loaded, and does not when it is not", () => {
    expect(registered(true)).toBeDefined();
    expect(registered(false)).toBeUndefined();
  });

  it("is a read-only, idempotent tool", () => {
    expect(registered()?.config.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
  });
});

describe("review_changes schema", () => {
  it("rejects an unknown section id; every registered id — architecture included — is accepted", () => {
    const { inputSchema } = registered()!.config;
    expect(inputSchema.safeParse({ project: "p", sections: ["nope"] }).success).toBe(false);
    // INVARIANT CHANGE (F3 slice 2, bd tea-rags-mcp-89k7k.1.4): `architecture`
    // shipped its provider, so the derived enum now ACCEPTS it — previously it
    // was the rejected id-with-no-provider.
    expect(inputSchema.safeParse({ project: "p", sections: ["architecture"] }).success).toBe(true);
    expect(inputSchema.safeParse({ project: "p", sections: ["naming", "cohesion"] }).success).toBe(true);
    expect(inputSchema.safeParse({ project: "p", sections: [] }).success).toBe(false);
  });

  it("defaults to every registered section: sections omitted is a valid full review", () => {
    const { inputSchema } = registered()!.config;
    expect(inputSchema.safeParse({ project: "p" }).success).toBe(true);
    expect(inputSchema.safeParse({ project: "p", changes: { base: "main" }, files: ["src/a.ts"] }).success).toBe(true);
    expect(inputSchema.safeParse({ project: "p", files: [] }).success).toBe(false);
  });
});

describe("review_changes handler", () => {
  it("forwards the parsed request to app.reviewChanges and returns its answer as JSON text", async () => {
    const { handler, app } = registered()!;
    const answer = { review: { workTree: "/w", sections: {} } };
    (app.reviewChanges as ReturnType<typeof vi.fn>).mockResolvedValue(answer);
    const args = { project: "p", changes: { base: "main" }, sections: ["cohesion"] };

    const result = await handler(args);

    expect(app.reviewChanges).toHaveBeenCalledWith(args);
    expect(JSON.parse(result.content[0].text)).toEqual(answer);
  });

  // bd tea-rags-mcp-89k7k.1.19.6: the verified repair reaches the agent, and the contract names it.
  it("an architecture finding's remedy survives the formatter and the description names it", async () => {
    const { handler, app } = registered()!;
    const remedy = {
      kind: "retargetImport",
      sourceRelPath: "src/app/a.ts",
      fromRelPath: "src/lib/x.ts",
      toRelPath: "src/lib/index.ts",
      importedNames: ["b"],
    };
    const answer = {
      review: {
        workTree: "/w",
        sections: {
          architecture: {
            built: true,
            findings: [{ detector: "leakingAbstraction", subject: "src/app/a.ts -> src/lib/x.ts", remedy }],
            detectors: [],
          },
        },
      },
    };
    (app.reviewChanges as ReturnType<typeof vi.fn>).mockResolvedValue(answer);

    const result = await handler({ sections: ["architecture"] });

    expect(JSON.parse(result.content[0].text).review.sections.architecture.findings[0].remedy).toEqual(remedy);
    // INVARIANT CHANGE (bd tea-rags-mcp-0y5oj): answer-reading prose moved from the
    // tool description to tea-rags://guide/review.
    expect(REVIEW_GUIDE).toContain("remedy");
  });

  it("states up front that the naming section already judges every declaration the change adds", () => {
    const head = registered()!.config.description.slice(0, 400);
    expect(head).toMatch(/naming[^.]*every declaration the change adds/i);
    expect(head).toMatch(/never hand-list/i);
  });

  it("the architecture change block survives the formatter and the description names its contract (bd tea-rags-mcp-89k7k.1.7)", async () => {
    const { handler, app } = registered()!;
    const change = {
      introducedCount: 1,
      nonLocal: [{ family: "stableDependencies", subject: "src/far -> src/away" }],
      resolved: [],
      persisting: [{ family: "silentCoupling.pair", subject: "src/a.ts ~ src/b.ts" }],
      indexLag: { indexedCommit: "abc", treeCommit: "def" },
      maybeAlreadyCommitted: true,
    };
    (app.reviewChanges as ReturnType<typeof vi.fn>).mockResolvedValue({
      review: { workTree: "/w", sections: { architecture: { built: true, findings: [], detectors: [], change } } },
    });

    const result = await handler({ sections: ["architecture"] });

    expect(JSON.parse(result.content[0].text).review.sections.architecture.change).toEqual(change);
    for (const term of ["introducedCount", "nonLocal", "resolved", "persisting", "maybeAlreadyCommitted"]) {
      expect(REVIEW_GUIDE).toContain(term);
    }
  });

  it("the impact tiers survive the formatter and the description names touchedActive (bd tea-rags-mcp-r8hme.53)", async () => {
    const { handler, app } = registered()!;
    const change = {
      introducedCount: 0,
      nonLocal: [],
      resolved: [],
      persisting: [{ family: "stableDependencies", subject: "src/m -> src/n", tier: "structural" }],
      touchedActive: [{ family: "stableDependencies", subject: "src/p -> src/q", tier: "critical" }],
    };
    const findings = [{ detector: "stableDependencies", subject: "src/a -> src/b", tier: "active" }];
    (app.reviewChanges as ReturnType<typeof vi.fn>).mockResolvedValue({
      review: { workTree: "/w", sections: { architecture: { built: true, findings, detectors: [], change } } },
    });

    const { architecture } = JSON.parse((await handler({ sections: ["architecture"] })).content[0].text).review
      .sections;

    expect(architecture.change).toEqual(change);
    expect(architecture.findings[0].tier).toBe("active");
    // INVARIANT CHANGE (bd tea-rags-mcp-0y5oj): answer-reading prose moved from the
    // tool description to tea-rags://guide/review.
    for (const term of ["touchedActive", "tier", "critical"]) expect(REVIEW_GUIDE).toContain(term);
  });
});

// bd tea-rags-mcp-9f0yn.10: a review over thousands of files went out at 8.5M chars — the tool had
// no response-budget declaration, so the guard every other read tool carries never ran.
describe("review_changes response budget", () => {
  it("an oversized review is trimmed to the budget with `truncated`, naming the knobs that narrow it", async () => {
    const { handler, app, config } = registered()!;
    const findings = Array.from({ length: 400 }, (_, i) => ({
      name: `draft${String(i)}`,
      relPath: `src/f${String(i)}.ts`,
      verdict: "MISFIT",
      suggestion: "x".repeat(40),
    }));
    (app.reviewChanges as ReturnType<typeof vi.fn>).mockResolvedValue({
      review: {
        workTree: "/w",
        base: "HEAD",
        mergeBase: "abc",
        changedFiles: 400,
        sections: { naming: { built: true, findings } },
      },
    });
    const args = { project: "p" };
    const result = (await handler(args)) as unknown as McpToolResult;

    const policy = (config as { responseRows?: ResponseRowsPolicy }).responseRows;
    expect(policy).toBeDefined();
    const cut = enforceResponseBudget(result, "review_changes", args, policy!, 4000);
    const answer = JSON.parse((cut.content[0] as { text: string }).text) as {
      truncated?: ResponseTruncation;
      review: { changedFiles: number; sections: { naming: { findings: unknown[] | { rows: unknown[] } } } };
    };
    const { findings: kept } = answer.review.sections.naming;

    expect(answer.truncated?.omitted).toBeGreaterThan(0);
    expect(answer.truncated?.message).toMatch(/files/);
    // The formatter may compact the rows into a column table; either way only the kept rows remain.
    expect((Array.isArray(kept) ? kept : kept.rows).length).toBe(answer.truncated?.returned);
    expect(answer.review.changedFiles).toBe(400);
  });
});

// bd tea-rags-mcp-hyp8y.1.10
describe("review_changes recipeTriggers", () => {
  it("the sections param says the default depends on a recipes collection", () => {
    const { inputSchema } = registered()!.config;
    const { sections } = (inputSchema as unknown as { shape: Record<string, { description?: string }> }).shape;
    expect(sections.description).toMatch(/recipeTriggers: only with a recipes collection/);
  });

  it("its rows are trimmed by the response budget", () => {
    const policy = (registered()!.config as { responseRows?: ResponseRowsPolicy }).responseRows;
    expect(policy?.rows).toContain("review.sections.recipeTriggers.rows");
  });

  it("a cut recipeReview keeps the total, so the missing recipes are counted", () => {
    const policy = (registered()!.config as { responseRows?: ResponseRowsPolicy }).responseRows;
    const rows = Array.from({ length: 400 }, (_, i) => ({
      recipe: `r/${i}.md`,
      whenOnReview: ["x".repeat(200)],
      fileCount: 9,
    }));
    const answer = { review: { sections: { recipeReview: { built: true, rows, total: 400 } } } };
    const result = enforceResponseBudget(
      { content: [{ type: "text", text: JSON.stringify(answer) }] },
      "review_changes",
      {},
      policy!,
    );
    const { recipeReview } = JSON.parse(result.content[0].text ?? "").review.sections;
    expect(recipeReview.rows.length).toBeLessThan(400);
    expect(recipeReview.total).toBe(400);
  });

  it("the same holds for recipeReview", () => {
    const config = registered()!.config as { responseRows?: ResponseRowsPolicy; inputSchema: unknown };
    const { sections } = (config.inputSchema as { shape: Record<string, { description?: string }> }).shape;
    expect(sections.description).toContain("recipeReview");
    expect(config.responseRows?.rows).toContain("review.sections.recipeReview.rows");
  });
});
