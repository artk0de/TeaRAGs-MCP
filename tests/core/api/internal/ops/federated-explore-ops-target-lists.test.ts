/**
 * FederatedExploreOps over an ad-hoc group (bd tea-rags-mcp-xjw2c): a `path`
 * list gives every target its OWN working tree, and neither a `project` list nor
 * a `path` list is ever forwarded whole to a single-collection run.
 */

import { describe, expect, it, vi } from "vitest";

import { FederatedExploreOps } from "../../../../../src/core/api/internal/ops/federated-explore-ops.js";
import type { ExploreResponse } from "../../../../../src/core/api/public/dto/index.js";
import type { FederatedSearchTarget } from "../../../../../src/core/contracts/types/federated-search.js";

function target(project: string, overrides: Partial<FederatedSearchTarget> = {}): FederatedSearchTarget {
  return {
    project,
    collection: "main",
    collectionName: `code_${project}`,
    path: `/repo/${project}`,
    type: "code",
    explicit: false,
    ...overrides,
  };
}

function row(relativePath: string) {
  return { id: relativePath, score: 0.5, payload: { relativePath, startLine: 1, endLine: 2 } };
}

function fakeExplore(answers: Record<string, ExploreResponse>) {
  const answer = async (request: { collection?: string }): Promise<ExploreResponse> =>
    answers[request.collection ?? ""];
  return {
    semanticSearch: vi.fn(answer),
    hybridSearch: vi.fn(answer),
    findSymbol: vi.fn(answer),
    impliesProductionFilter: vi.fn(() => false),
  };
}

describe("FederatedExploreOps — project / path lists", () => {
  it("a path list: each target runs in its own working tree, never the whole list", async () => {
    const explore = fakeExplore({ code_pix: { results: [] }, code_api: { results: [] } });
    const ops = new FederatedExploreOps(explore);

    await ops.semanticSearch(
      { path: ["/wt/pix", "/wt/api"], query: "q" },
      {
        targets: [target("pix", { workingTreePath: "/wt/pix" }), target("api", { workingTreePath: "/wt/api" })],
        degraded: [],
      },
    );

    const requests = explore.semanticSearch.mock.calls.map(([request]) => request as Record<string, unknown>);
    expect(requests).toEqual([
      { query: "q", collection: "code_pix", path: "/wt/pix" },
      { query: "q", collection: "code_api", path: "/wt/api" },
    ]);
  });

  it("a project list: each target runs at its registered root; the alias list is not forwarded", async () => {
    const explore = fakeExplore({ code_pix: { results: [] }, code_api: { results: [] } });
    const ops = new FederatedExploreOps(explore);

    await ops.findSymbol(
      { project: ["pix", "api"], symbol: "X" },
      { targets: [target("pix"), target("api")], degraded: [] },
    );

    const requests = explore.findSymbol.mock.calls.map(([request]) => request as Record<string, unknown>);
    expect(requests).toEqual([
      { symbol: "X", collection: "code_pix", path: "/repo/pix" },
      { symbol: "X", collection: "code_api", path: "/repo/api" },
    ]);
    expect(requests.every((request) => request.project === undefined)).toBe(true);
  });

  it("rows from several projects carry their own project and collection provenance", async () => {
    const explore = fakeExplore({
      code_pix: { results: [row("src/a.ts")] },
      code_api: { results: [row("src/b.ts")] },
    });
    const ops = new FederatedExploreOps(explore);

    const response = await ops.hybridSearch(
      { project: ["pix", "api"], query: "q" },
      { targets: [target("pix"), target("api")], degraded: [] },
    );

    expect(response.results.map((r) => [r.payload?.relativePath, r.project, r.collection])).toEqual([
      ["src/a.ts", "pix", "main"],
      ["src/b.ts", "api", "main"],
    ]);
  });
});
