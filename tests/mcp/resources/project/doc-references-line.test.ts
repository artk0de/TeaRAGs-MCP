import { describe, expect, it } from "vitest";

import type { IndexStatus } from "../../../../src/core/api/public/dto/ingest.js";
import { formatDocReferencesLine } from "../../../../src/core/api/public/project-format.js";
import { formatFullDigest } from "../../../../src/mcp/resources/project/digest.js";
import type { ProjectDigestData } from "../../../../src/mcp/resources/project/types.js";

const NOW = new Date("2026-12-19T12:00:00Z");

function data(docReferences?: IndexStatus["docReferences"]): ProjectDigestData {
  return {
    path: "/repo",
    projectName: "repo",
    status: {
      isIndexed: true,
      status: "indexed",
      collectionName: "c",
      chunksCount: 100,
      lastUpdated: NOW,
      ...(docReferences ? { docReferences } : {}),
    },
    metrics: null,
    drift: null,
  };
}

const summary = (broken: number) => ({ docFiles: 12, edges: 40, broken, brokenDocFiles: 2 });

describe("formatDocReferencesLine (kv08a T6)", () => {
  it("names broken references and the review_changes section", () => {
    expect(formatDocReferencesLine(summary(3))).toBe(
      'doc references: 3 broken in 2 docs — review_changes(sections:["docReferences"])',
    );
  });

  it("renders nothing at zero broken or without a summary", () => {
    expect(formatDocReferencesLine(summary(0))).toBeUndefined();
    expect(formatDocReferencesLine(undefined)).toBeUndefined();
  });
});

describe("formatFullDigest — doc references (kv08a T6)", () => {
  it("renders the line when broken > 0", () => {
    expect(formatFullDigest(data(summary(3)), NOW)).toContain(
      'doc references: 3 broken in 2 docs — review_changes(sections:["docReferences"])',
    );
  });

  it("renders nothing at zero broken or when undefined", () => {
    expect(formatFullDigest(data(summary(0)), NOW)).not.toContain("doc references");
    expect(formatFullDigest(data(), NOW)).not.toContain("doc references");
  });
});
