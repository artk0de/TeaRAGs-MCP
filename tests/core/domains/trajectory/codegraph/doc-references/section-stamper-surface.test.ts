/**
 * The stamper on surface keys (bd tea-rags-mcp-bwilt.2, spec §2, §7): a type
 * mention is keyed by the kind of its current definition, and a baseline
 * candidate for a surface key carries the surface's blame ranges, so history
 * dates the surface, not the member bodies.
 */
import { describe, expect, it } from "vitest";

import type { DocReferenceEdgeRow } from "../../../../../../src/core/contracts/types/codegraph-storage.js";
import type { SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import type {
  DocHistoricalBaseline,
  FirstStampCandidate,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/historical-baseline.js";
import { MemberSurfaceIndex } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/member-surface.js";
import { DocSectionStamper } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/section-stamper.js";
import { DocTargetHashes } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/target-body-hash.js";
import { encodeDocTargetKey } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/target-key.js";
import { fileContentHash } from "../../../../../../src/core/primitives/ids/index.js";

const FILE = "src/svc.ts";
const SOURCE = [
  "export class Svc {",
  "  run(): number {",
  "    return 1;",
  "  }",
  "}",
  "export function helper() {}",
  "",
].join("\n");
const ROWS: SymbolDefinition[] = [
  {
    symbolId: "Svc",
    fqName: "Svc",
    shortName: "Svc",
    relPath: FILE,
    scope: [],
    startLine: 1,
    endLine: 5,
    symbolKind: "class",
  },
  {
    symbolId: "Svc#run",
    fqName: "Svc#run",
    shortName: "run",
    relPath: FILE,
    scope: ["Svc"],
    startLine: 2,
    endLine: 4,
    symbolKind: "method",
  },
  {
    symbolId: "helper",
    fqName: "helper",
    shortName: "helper",
    relPath: FILE,
    scope: [],
    startLine: 6,
    endLine: 6,
    symbolKind: "function",
  },
];
const edge = (symbolId: string): DocReferenceEdgeRow => ({
  docRelPath: "docs/a.md",
  sectionStart: 1,
  sectionEnd: 2,
  headingPath: ["A"],
  kind: "symbol",
  mention: symbolId,
  targetSymbolId: symbolId,
  targetRelPath: FILE,
  resolution: "exact",
});

const stamperWith = (captured: FirstStampCandidate[]) =>
  new DocSectionStamper({
    targets: new DocTargetHashes({
      stored: new Map(),
      symbols: ROWS,
      fileContentHashes: new Map([[FILE, fileContentHash(SOURCE)]]),
      fileContentHashesComplete: true,
      readFile: () => SOURCE,
    }),
    isFileTarget: () => true,
    baseline: {
      decide: async (candidates: FirstStampCandidate[]) => {
        captured.push(...candidates);
        return new Map<string, string>();
      },
    } as unknown as DocHistoricalBaseline,
  });

describe("DocSectionStamper — surface keys", () => {
  it("keys a class mention by its surface and a function mention by its symbol", async () => {
    const stamps = await stamperWith([]).stamp([
      {
        relPath: "docs/a.md",
        sections: [
          {
            section: { relPath: "docs/a.md", headingPath: ["A"], startLine: 1, endLine: 2, text: "`Svc` `helper`" },
            edges: [edge("Svc"), edge("helper")],
          },
        ],
        previous: [],
      },
    ]);
    expect(stamps.get("docs/a.md")?.map((s) => s.targetKey)).toEqual([
      encodeDocTargetKey({ kind: "surface", relPath: FILE, symbolId: "Svc" }),
      encodeDocTargetKey({ kind: "symbol", relPath: FILE, symbolId: "helper" }),
    ]);
  });

  it("hands the baseline a surface candidate carrying the surface's blame ranges", async () => {
    const captured: FirstStampCandidate[] = [];
    await stamperWith(captured).stamp([
      {
        relPath: "docs/a.md",
        sections: [
          {
            section: { relPath: "docs/a.md", headingPath: ["A"], startLine: 1, endLine: 2, text: "`Svc`" },
            edges: [edge("Svc")],
          },
        ],
        previous: [],
      },
    ]);
    const expected = new MemberSurfaceIndex({ definitions: ROWS, readFile: () => SOURCE }).rangesOf(FILE, "Svc");
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ targetKind: "surface", targetRelPath: FILE, symbolRanges: expected });
    // Near miss: the member body lines 3 are not blamed.
    expect(captured[0]?.symbolRanges?.some((r) => r.startLine <= 3 && r.endLine >= 3)).toBe(false);
  });
});
