/**
 * `review_changes` docReferences judges an edited doc's dead inline paths by
 * git history, as the index does (bd tea-rags-mcp-ze483): a never-tracked
 * placeholder is not `brokenIntroduced`, a once-tracked deleted path is, and
 * without history every such path still is. The history is opened only when an
 * edited doc has a dead inline path mention.
 */
import { describe, expect, it, vi } from "vitest";

import type { DiffScopeRead } from "../../../../../../src/core/api/internal/ops/diff-scope-reader.js";
import { docReferencesSectionProvider } from "../../../../../../src/core/api/internal/ops/review-sections/doc-references-section.js";
import type {
  ReviewChangeEdges,
  ReviewGraphDb,
  ReviewSectionContext,
} from "../../../../../../src/core/api/internal/ops/review-sections/index.js";
import type { DocReferencesSectionPayload } from "../../../../../../src/core/api/public/dto/review.js";
import type { DocCommit, DocHistory } from "../../../../../../src/core/contracts/types/doc-history.js";
import type { DocSectionSplitter } from "../../../../../../src/core/contracts/types/doc-section-splitter.js";

const DOC = "docs/guide.md";
const FILES = ["src/core/keep.ts", "docs/other.md"];

const page = <Row>(rows: Row[], limit: number) => ({ rows: rows.slice(0, limit), total: rows.length });
const graphDb = {
  docReferenceSummary: vi.fn(async () => ({ docFiles: 2, edges: 0, broken: 0, brokenDocFiles: 0 })),
  docReferencesToSymbols: vi.fn(async (_ids: readonly string[], limit: number) => page([], limit)),
  docReferencesToFiles: vi.fn(async (_paths: readonly string[], limit: number) => page([], limit)),
  docBrokenReferences: vi.fn(async (filter: { limit: number }) => page([], filter.limit)),
  docReferenceEdgesOf: vi.fn(async (filter: { limit: number }) => page([], filter.limit)),
  storedDocReferenceFiles: vi.fn(async () => [DOC, "docs/other.md"].map((relPath) => ({ relPath, contentHash: "h" }))),
  listAllSymbols: vi.fn(async () => []),
  listFileContentHashes: vi.fn(async () => FILES.map((relPath) => ({ relPath, contentHash: "h" }))),
} as unknown as ReviewGraphDb;

const splitter: DocSectionSplitter = {
  split: async (relPath, content) => [
    { relPath, headingPath: ["Doc"], startLine: 1, endLine: content.split("\n").length, text: content },
  ],
};

function historyOf(paths: string[]): DocHistory {
  const commits = new Map<string, DocCommit>(paths.map((path) => [path, { sha: "a1", time: 1 }]));
  return {
    lastCommitByPath: async () => commits,
    lastMembershipChangeByDirectory: async () => new Map(),
    blameLines: async () => undefined,
  };
}

function context(text: string, openTreeHistory?: () => Promise<DocHistory | undefined>): ReviewSectionContext {
  return {
    scope: {
      workTree: "/w",
      base: "HEAD",
      mergeBase: "mb",
      notices: [],
      changedFiles: 1,
      wholeFiles: 0,
      files: [DOC],
      touchedFiles: new Set([DOC]),
      addedRanges: new Map(),
      nonProduction: new Set(),
    } satisfies DiffScopeRead,
    graphDb,
    temporalCochange: undefined,
    temporalCochangeError: undefined,
    lexiconOps: undefined,
    reviewEdgeExtraction: undefined,
    readReviewChangeEdges: async () =>
      ({ overlay: { deleted: new Set() }, baseEdges: undefined }) as unknown as ReviewChangeEdges,
    readTreeChunks: async () => new Map(),
    readTreeFileText: (relPath) => (relPath === DOC ? text : undefined),
    docSectionSplitter: splitter,
    ...(openTreeHistory ? { openTreeHistory } : {}),
    addressing: {},
    collectionName: "c",
    windowMonths: 6,
    diffRequest: {},
  };
}

async function brokenIntroduced(ctx: ReviewSectionContext): Promise<string[]> {
  const payload = (await docReferencesSectionProvider.run(ctx)) as DocReferencesSectionPayload;
  return payload.brokenIntroduced.map((row) => row.mention);
}

const TEXT = "# Doc\n\nWas src/core/api/errors.ts; layout like src/auth/ and docs/billing.md.\n";

describe("docReferencesSectionProvider — edited doc's inline paths judged by git history (bd tea-rags-mcp-ze483)", () => {
  it("drops a never-tracked placeholder and keeps a once-tracked deleted path", async () => {
    const opener = vi.fn(async () => historyOf(["src/core/api/errors.ts", "src/core/keep.ts"]));
    expect(await brokenIntroduced(context(TEXT, opener))).toEqual(["src/core/api/errors.ts"]);
    expect(opener).toHaveBeenCalledTimes(1);
  });

  it("keeps every inline miss broken when history is unavailable", async () => {
    const all = ["src/core/api/errors.ts", "src/auth/", "docs/billing.md"];
    expect(await brokenIntroduced(context(TEXT, async () => undefined))).toEqual(all);
    expect(await brokenIntroduced(context(TEXT))).toEqual(all);
  });

  it("opens no history when the edited doc has no dead inline path", async () => {
    const opener = vi.fn(async () => historyOf([]));
    expect(await brokenIntroduced(context("# Doc\n\nSee [x](./billing.md) and src/core/keep.ts.\n", opener))).toEqual([
      "./billing.md",
    ]);
    expect(opener).not.toHaveBeenCalled();
  });
});
