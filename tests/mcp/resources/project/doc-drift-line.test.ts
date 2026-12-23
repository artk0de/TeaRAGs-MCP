import { describe, expect, it } from "vitest";

import type { IndexStatus } from "../../../../src/core/api/public/dto/ingest.js";
import { formatDocDriftLine } from "../../../../src/core/api/public/project-format.js";
import { formatFullDigest } from "../../../../src/mcp/resources/project/digest.js";
import type { ProjectDigestData } from "../../../../src/mcp/resources/project/types.js";

const NOW = new Date("2026-12-19T12:00:00Z");

function data(docDrift?: IndexStatus["docDrift"], docReferences?: IndexStatus["docReferences"]): ProjectDigestData {
  return {
    path: "/repo",
    projectName: "repo",
    status: {
      isIndexed: true,
      status: "indexed",
      collectionName: "c",
      chunksCount: 100,
      lastUpdated: NOW,
      ...(docDrift ? { docDrift } : {}),
      ...(docReferences ? { docReferences } : {}),
    },
    metrics: null,
    drift: null,
  };
}

describe("formatDocDriftLine (bd tea-rags-mcp-ltqx3, u7u5o)", () => {
  it("names dirty sections, broken refs, docs and review_docs", () => {
    expect(formatDocDriftLine({ dirtySections: 4, brokenReferences: 3, docs: 2 })).toBe(
      "doc drift: 4 dirty sections, 3 broken refs in 2 docs — review_docs",
    );
  });

  it("renders nothing when all counts are zero or without a summary", () => {
    expect(formatDocDriftLine({ dirtySections: 0, brokenReferences: 0, docs: 0 })).toBeUndefined();
    expect(formatDocDriftLine(undefined)).toBeUndefined();
  });
});

describe("formatDocDriftLine — undocumented env variables (bd tea-rags-mcp-rgogz)", () => {
  const clean = { dirtySections: 0, brokenReferences: 0, docs: 0 };

  it("appends the count, and the total when it is larger", () => {
    const drift = { dirtySections: 4, brokenReferences: 3, docs: 2 };
    expect(formatDocDriftLine({ ...drift, undocumentedEnvVariables: { reported: 5, total: 5 } })).toBe(
      "doc drift: 4 dirty sections, 3 broken refs in 2 docs, 5 undocumented env variables — review_docs",
    );
    expect(formatDocDriftLine({ ...drift, undocumentedEnvVariables: { reported: 5, total: 40 } })).toBe(
      "doc drift: 4 dirty sections, 3 broken refs in 2 docs, 5 undocumented env variables (40 in all) — review_docs",
    );
  });

  it("is a line of its own when nothing else drifted, and none when no name is reported", () => {
    expect(formatDocDriftLine({ ...clean, undocumentedEnvVariables: { reported: 2, total: 2 } })).toContain(
      "2 undocumented env variables",
    );
    expect(formatDocDriftLine({ ...clean, undocumentedEnvVariables: { reported: 0, total: 9 } })).toBeUndefined();
  });
});

describe("formatFullDigest — doc drift line", () => {
  it("renders the live-doc line", () => {
    expect(formatFullDigest(data({ dirtySections: 1, brokenReferences: 0, docs: 1 }), NOW)).toContain(
      "doc drift: 1 dirty sections, 0 broken refs in 1 docs — review_docs",
    );
  });

  it("omits the line when only archive docs drift (live counts zero), whatever the whole-graph summary says", () => {
    const digest = formatFullDigest(
      data(
        { dirtySections: 0, brokenReferences: 0, docs: 0 },
        { docFiles: 12, edges: 40, broken: 30, brokenDocFiles: 9 },
      ),
      NOW,
    );
    expect(digest).not.toContain("doc drift");
    expect(digest).not.toContain("doc references");
  });
});
