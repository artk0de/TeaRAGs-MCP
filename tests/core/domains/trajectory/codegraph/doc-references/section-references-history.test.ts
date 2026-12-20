/**
 * `extractSectionReferences` with the resolver's `everTracked` (bd
 * tea-rags-mcp-ze483): a dead inline path or scheme-less autolink git never
 * tracked is not broken; a markdown link keeps today's verdict either way.
 */
import { describe, expect, it } from "vitest";

import type { DocSection } from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import {
  createDocReferenceResolver,
  DocResolutionKeyRecorder,
  extractSectionReferences,
  resolutionKeyDigest,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const section = (relPath: string, text: string): DocSection => ({
  relPath,
  headingPath: ["Guide"],
  startLine: 1,
  endLine: 5,
  text,
});

const FILES = ["docs/a.md", "src/core/x.ts", "src/core/api/index.ts", "tests/core/keep.test.ts"];
const TRACKED = new Set([
  "src/core/api/errors.ts",
  "tests/core/domains/ingest/enrichment",
  "src/core/api",
  "src/core",
  "src",
  "tests/core",
  "tests",
  "docs",
]);
const everTracked = (relPath: string): boolean => TRACKED.has(relPath);

const brokenOf = (text: string, withHistory: boolean): string[] => {
  const resolver = createDocReferenceResolver({
    symbols: [],
    filePaths: FILES,
    ...(withHistory ? { everTracked } : {}),
  });
  return extractSectionReferences(section("docs/a.md", text), resolver).broken.map((row) => row.mention);
};

describe("extractSectionReferences — broken inline paths need git history (bd tea-rags-mcp-ze483)", () => {
  it("keeps a deleted file, a deleted directory and a moved file broken", () => {
    const text = "Was src/core/api/errors.ts, tests/core/domains/ingest/enrichment/ and <src/core/api/errors.ts>.";
    expect(brokenOf(text, true)).toEqual(["src/core/api/errors.ts", "tests/core/domains/ingest/enrichment/"]);
  });

  it("drops never-tracked placeholders, dotted field paths and template autolinks", () => {
    const text = "Like src/auth/ or docs/billing.md, `workingTree.project`, <x.y.z> and <src/auth/session.ts>.";
    expect(brokenOf(text, true)).toEqual([]);
  });

  it("keeps every path-shaped inline miss broken when history is unavailable", () => {
    const text = "Like src/auth/ or docs/billing.md and <src/auth/session.ts>.";
    expect(brokenOf(text, false)).toEqual(["src/auth/", "docs/billing.md", "src/auth/session.ts"]);
  });

  it("leaves a markdown link to a missing file broken regardless of history", () => {
    const text = "See [billing](./billing.md) and [auth](../src/auth/session.ts).";
    expect(brokenOf(text, true)).toEqual(["./billing.md", "../src/auth/session.ts"]);
    expect(brokenOf(text, false)).toEqual(["./billing.md", "../src/auth/session.ts"]);
  });

  it("hears every history lookup as a resolution key whose digest follows the answer", async () => {
    const recorder = new DocResolutionKeyRecorder();
    const resolver = createDocReferenceResolver({
      symbols: [],
      filePaths: FILES,
      everTracked,
      onResolutionKey: recorder.hear,
    });
    const { keys } = await recorder.capture(async () =>
      extractSectionReferences(section("docs/a.md", "Was src/core/api/errors.ts."), resolver),
    );
    const tracked = keys.filter((key) => key.startsWith("tracked\u0000"));
    expect(tracked).toContain("tracked\u0000src/core/api/errors.ts");
    const untracked = createDocReferenceResolver({ symbols: [], filePaths: FILES, everTracked: () => false });
    expect(resolutionKeyDigest(resolver, "tracked\u0000src/core/api/errors.ts")).not.toBe(
      resolutionKeyDigest(untracked, "tracked\u0000src/core/api/errors.ts"),
    );
  });
});
