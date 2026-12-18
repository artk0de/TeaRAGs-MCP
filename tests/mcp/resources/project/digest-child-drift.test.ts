/**
 * Prime's `## Drift` carries a sub-collection's identity drift, tagged with
 * the collection name and its scoped remedy (bd tea-rags-mcp-bp46g.2); the
 * agent digest points at get_index_status for it like any other drift.
 */

import { describe, expect, it } from "vitest";

import type { IndexStatus, ProjectCollectionsStatus } from "../../../../src/core/api/public/index.js";
import { formatAgentDigest, formatFullDigest } from "../../../../src/mcp/resources/project/digest.js";
import type { ProjectDigestData } from "../../../../src/mcp/resources/project/types.js";

const NOW = new Date("2026-12-16T12:00:00Z");
const DRIFT_LINE =
  "docs: [config] declared EMBEDDING_MODEL=model-docs-next (collections.yml), index built with model-docs" +
  " — Run: tea-rags index-codebase --project proj --collection docs --force";

function subCollections(over: Partial<ProjectCollectionsStatus> = {}): ProjectCollectionsStatus {
  return {
    alias: "proj",
    children: [
      {
        name: "docs",
        filesCount: 12,
        indexedAt: "2026-12-16T11:00:00.000Z",
        routingChanged: false,
        envDrift: [
          { key: "EMBEDDING_MODEL", declared: "model-docs-next", indexed: "model-docs", source: "collections.yml" },
        ],
      },
    ],
    orphans: [],
    routingChanged: false,
    ...over,
  };
}

function data(status: Partial<IndexStatus>, drift: string | null = null): ProjectDigestData {
  return {
    path: "/repo",
    projectName: "proj",
    status: {
      isIndexed: true,
      status: "indexed",
      collectionName: "code_dig00002",
      chunksCount: 10,
      lastUpdated: new Date("2026-12-16T11:00:00Z"),
      ...status,
    },
    metrics: null,
    drift,
  };
}

describe("formatFullDigest — sub-collection identity drift (bp46g.2)", () => {
  it("prints the child's drift line under ## Drift instead of none", () => {
    const out = formatFullDigest(data({ subCollections: subCollections() }), NOW);
    expect(out).toContain(`## Drift\n${DRIFT_LINE}`);
  });

  it("keeps main's drift report and appends the child's line after it", () => {
    const out = formatFullDigest(data({ subCollections: subCollections() }, "main drift report"), NOW);
    expect(out).toContain(`## Drift\nmain drift report\n${DRIFT_LINE}`);
  });

  it("a child without drift leaves ## Drift at none (pin)", () => {
    const quiet = subCollections({
      children: [{ name: "docs", indexedAt: "2026-12-16T11:00:00.000Z", routingChanged: false }],
    });
    expect(formatFullDigest(data({ subCollections: quiet }), NOW)).toContain("## Drift\nnone");
  });
});

describe("formatAgentDigest — sub-collection identity drift (bp46g.2)", () => {
  it("points at get_index_status when only a child drifted", () => {
    const out = formatAgentDigest(data({ subCollections: subCollections() }), NOW);
    expect(out).toContain('index drift → get_index_status(project="proj") names the remedy');
  });
});
