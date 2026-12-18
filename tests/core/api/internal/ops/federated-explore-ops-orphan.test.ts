/**
 * A row answered by an orphan sub-collection carries `orphan: true`
 * (bd tea-rags-mcp-bp46g.7): the collection still resolves when named, but its
 * files now route to main, so the agent reading the row must know it is stale.
 */

import { describe, expect, it, vi } from "vitest";

import { FederatedExploreOps } from "../../../../../src/core/api/internal/ops/federated-explore-ops.js";
import type { ExploreResponse } from "../../../../../src/core/api/public/dto/index.js";
import type { FederatedSearchTarget } from "../../../../../src/core/contracts/types/federated-search.js";

function target(collection: string, overrides: Partial<FederatedSearchTarget> = {}): FederatedSearchTarget {
  return {
    project: "pix",
    collection,
    collectionName: collection === "main" ? "code_pix" : `code_pix__${collection}`,
    path: "/repo/pix",
    type: collection === "main" ? "code" : "docs",
    explicit: true,
    ...overrides,
  };
}

function row(relativePath: string) {
  return { id: relativePath, score: 0.5, payload: { relativePath, startLine: 1, endLine: 10 } };
}

describe("FederatedExploreOps — orphan rows (bp46g.7)", () => {
  it("tags rows the orphan answered, and only those", async () => {
    const answers: Record<string, ExploreResponse> = {
      code_pix: { results: [row("src/a.ts")] },
      code_pix__old: { results: [row("docs/old.md")] },
    };
    const answer = async (request: { collection?: string }): Promise<ExploreResponse> =>
      answers[request.collection ?? ""];
    const ops = new FederatedExploreOps({
      semanticSearch: vi.fn(answer),
      hybridSearch: vi.fn(answer),
      findSymbol: vi.fn(answer),
      impliesProductionFilter: vi.fn(() => false),
    });

    const response = await ops.semanticSearch(
      { project: "pix", query: "q", collection: ["main", "old"] },
      { targets: [target("main"), target("old", { orphan: true })], degraded: [] },
    );

    const byPath = new Map(response.results.map((r) => [r.payload?.relativePath, r]));
    expect(byPath.get("docs/old.md")).toMatchObject({ collection: "old", orphan: true });
    expect(byPath.get("src/a.ts")?.orphan).toBeUndefined();
  });
});
