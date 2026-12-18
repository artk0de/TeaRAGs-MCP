/**
 * Prime and the agent digest report what get_index_status reports about a
 * project's sub-collections (bd tea-rags-mcp-bp46g.8): orphan children
 * (registered, no longer declared) and "routing changed since last index" —
 * one short line each, only when present.
 */

import { describe, expect, it } from "vitest";

import type { IndexStatus, ProjectCollectionsStatus } from "../../../../src/core/api/public/index.js";
import {
  formatOrphanCollectionsLine,
  formatRoutingChangedLine,
} from "../../../../src/core/api/public/project-format.js";
import { formatAgentDigest, formatFullDigest } from "../../../../src/mcp/resources/project/digest.js";
import type { ProjectDigestData } from "../../../../src/mcp/resources/project/types.js";

const NOW = new Date("2026-12-16T12:00:00Z");

function subCollections(over: Partial<ProjectCollectionsStatus> = {}): ProjectCollectionsStatus {
  return {
    alias: "proj",
    children: [{ name: "docs", indexedAt: "2026-12-16T11:00:00.000Z", routingChanged: false }],
    orphans: [],
    routingChanged: false,
    ...over,
  };
}

function data(report?: ProjectCollectionsStatus): ProjectDigestData {
  const status: IndexStatus = {
    isIndexed: true,
    status: "indexed",
    collectionName: "code_dig00008",
    chunksCount: 10,
    lastUpdated: new Date("2026-12-16T11:00:00Z"),
    ...(report ? { subCollections: report } : {}),
  };
  return { path: "/repo", projectName: "proj", status, metrics: null, drift: null };
}

const ORPHAN_LINE = "orphan collections old, legacy — Run: tea-rags collections remove proj <name>";
const ROUTING_LINE = "routing changed since last index — Run: tea-rags index-codebase --project proj";

describe("sub-collection state line formatters (bp46g.8)", () => {
  it("one line names every orphan and the remove command", () => {
    expect(formatOrphanCollectionsLine(["old", "legacy"], "proj")).toBe(ORPHAN_LINE);
  });

  it("the routing line names the project's reindex", () => {
    expect(formatRoutingChangedLine("proj")).toBe(ROUTING_LINE);
  });
});

describe("formatFullDigest — orphans and routing changes (bp46g.8)", () => {
  it("prints the orphan line and the routing line", () => {
    const out = formatFullDigest(data(subCollections({ orphans: ["old", "legacy"], routingChanged: true })), NOW);
    expect(out).toContain(ORPHAN_LINE);
    expect(out).toContain(ROUTING_LINE);
  });

  it("prints neither when no orphan and no routing change (pin)", () => {
    const out = formatFullDigest(data(subCollections()), NOW);
    expect(out).not.toContain("orphan collections");
    expect(out).not.toContain("routing changed");
    expect(out).toBe(formatFullDigest(data(), NOW));
  });
});

describe("formatAgentDigest — orphans and routing changes (bp46g.8)", () => {
  it("prints one orphan line and one routing line", () => {
    const out = formatAgentDigest(data(subCollections({ orphans: ["old", "legacy"], routingChanged: true })), NOW);
    expect(out.split("\n").filter((line) => line.startsWith("orphan collections"))).toEqual([
      "orphan collections old, legacy → tea-rags collections remove proj <name>",
    ]);
    expect(out.split("\n").filter((line) => line.startsWith("routing changed"))).toEqual([
      'routing changed since last index → index_codebase(project="proj")',
    ]);
  });

  it("prints only the signal that is present", () => {
    const out = formatAgentDigest(data(subCollections({ routingChanged: true })), NOW);
    expect(out).not.toContain("orphan collections");
    expect(out).toContain('routing changed since last index → index_codebase(project="proj")');
  });

  it("prints neither when the sub-collections are clean (pin)", () => {
    expect(formatAgentDigest(data(subCollections()), NOW)).toBe(formatAgentDigest(data(), NOW));
  });
});
