/**
 * A federated `find_symbol contains:` answer accounts for every target's hits
 * (bd tea-rags-mcp-xjw2c): the summary is merged across targets, never the first
 * target's frame — a first target with no hit reported `totalHits: 0` beside rows
 * another target found (live, 2026-12-17).
 */

import { describe, expect, it, vi } from "vitest";

import { FederatedExploreOps } from "../../../../../src/core/api/internal/ops/federated-explore-ops.js";
import type { ExploreResponse } from "../../../../../src/core/api/public/dto/index.js";
import type { FederatedSearchTarget } from "../../../../../src/core/contracts/types/federated-search.js";

function target(project: string, collection = "main"): FederatedSearchTarget {
  return {
    project,
    collection,
    collectionName: `code_${project}_${collection}`,
    path: `/repo/${project}`,
    type: "code",
    explicit: false,
  };
}

function row(relativePath: string, startLine: number) {
  return {
    id: `${relativePath}:${startLine}`,
    score: 0.5,
    payload: { relativePath, startLine, endLine: startLine + 3 },
  };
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

describe("FederatedExploreOps — merged contains summary", () => {
  it("sums hits and members, ORs truncation, and tags uncovered lines with their target", async () => {
    const explore = fakeExplore({
      code_pix_main: {
        results: [],
        contains: { totalHits: 0, totalMembers: 0, truncated: false, uncovered: [] },
      },
      code_api_main: {
        results: [row("src/b.ts", 10)],
        contains: {
          totalHits: 3,
          totalMembers: 1,
          truncated: true,
          uncovered: [{ relativePath: "README.md", lines: [4], lineTexts: ["needle"] }],
        },
      },
      code_api_docs: {
        results: [row("docs/c.md", 1)],
        contains: {
          totalHits: 2,
          totalMembers: 1,
          truncated: false,
          uncovered: [{ relativePath: "docs/d.md", lines: [7, 9] }],
        },
      },
    });
    const ops = new FederatedExploreOps(explore);

    const response = await ops.findSymbol(
      { project: ["pix", "api"], contains: "needle", collection: "*" },
      { targets: [target("pix"), target("api"), target("api", "docs")], degraded: [] },
    );

    expect(response.contains).toEqual({
      totalHits: 5,
      totalMembers: 2,
      truncated: true,
      uncovered: [
        { relativePath: "README.md", lines: [4], lineTexts: ["needle"], project: "api", collection: "main" },
        { relativePath: "docs/d.md", lines: [7, 9], project: "api", collection: "docs" },
      ],
    });
  });

  it("leaves a response without a contains summary untouched", async () => {
    const explore = fakeExplore({ code_pix_main: { results: [] }, code_api_main: { results: [row("src/b.ts", 1)] } });
    const ops = new FederatedExploreOps(explore);

    const response = await ops.findSymbol(
      { project: ["pix", "api"], symbol: "X" },
      { targets: [target("pix"), target("api")], degraded: [] },
    );

    expect(response.contains).toBeUndefined();
  });
});
