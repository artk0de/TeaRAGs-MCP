/**
 * `DocTargetHashes#backfillSnapshots` (bd tea-rags-mcp-bwilt.2, spec §3 B6):
 * snapshots are written on ABSENCE from the snapshot table, not on the hash
 * being new, so an index built before migration 075 gains them without a force.
 *
 * Invariants under test:
 *   - a stored surface or directory hash with no stored snapshot leaves its
 *     lines in `takeSnapshots`, although nothing moved;
 *   - a stored hash whose snapshot is stored leaves nothing (no recompute);
 *   - a file, symbol or lines key never leaves a snapshot;
 *   - a stored surface hash the current code no longer produces leaves no
 *     snapshot, neither of the stored hash nor of the recomputed one, and the
 *     stored hash stays as it was;
 *   - a hash already pending from a refresh is not recomputed twice.
 */
import { describe, expect, it } from "vitest";

import type { SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import { DirectoryMembershipIndex } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/directory-membership.js";
import {
  memberSurfaceHash,
  MemberSurfaceIndex,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/member-surface.js";
import { DocTargetHashes } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/target-body-hash.js";
import { encodeDocTargetKey } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/target-key.js";
import { fileContentHash } from "../../../../../../src/core/primitives/ids/index.js";

const FILE = "src/svc.ts";
const SOURCE = [
  "export class Svc {",
  "  run(a: number): number {",
  "    return a + 1;",
  "  }",
  "}",
  "export function helper() {",
  "  return 2;",
  "}",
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
    endLine: 8,
    symbolKind: "function",
  },
];

const surfaceKey = encodeDocTargetKey({ kind: "surface", relPath: FILE, symbolId: "Svc" });
const symbolKey = encodeDocTargetKey({ kind: "symbol", relPath: FILE, symbolId: "helper" });
const linesKey = encodeDocTargetKey({ kind: "lines", relPath: FILE, startLine: 2, endLine: 3 });
const fileKey = encodeDocTargetKey({ kind: "file", relPath: FILE });
const directoryKey = encodeDocTargetKey({ kind: "directory", relPath: "src" });

const surfaceLines = (): readonly string[] => {
  const lines = new MemberSurfaceIndex({ definitions: ROWS, readFile: () => SOURCE }).linesOf(FILE, "Svc");
  if (lines === undefined) throw new Error("fixture: no surface");
  return lines;
};
const SURFACE_HASH = memberSurfaceHash(surfaceLines());
const directoryIndex = (): DirectoryMembershipIndex =>
  new DirectoryMembershipIndex({ filePaths: [FILE], symbols: ROWS, isDocFile: () => false });

/** Hashes over SOURCE with every key's stored hash already current (nothing moved). */
const unchanged = (stored: Map<string, string>, complete = true): DocTargetHashes =>
  new DocTargetHashes({
    stored,
    symbols: ROWS,
    fileContentHashes: new Map([[FILE, fileContentHash(SOURCE)]]),
    fileContentHashesComplete: complete,
    readFile: (relPath) => (relPath === FILE ? SOURCE : undefined),
  });

describe("DocTargetHashes#backfillSnapshots (bd tea-rags-mcp-bwilt.2)", () => {
  it("leaves the lines of an unchanged stored surface hash that has no stored snapshot", () => {
    const hashes = unchanged(
      new Map([
        [surfaceKey, SURFACE_HASH],
        [fileKey, fileContentHash(SOURCE)],
      ]),
    );
    hashes.refreshChangedFiles();
    expect(hashes.takeSnapshots()).toEqual([]);
    hashes.backfillSnapshots(new Set());
    expect(hashes.takeSnapshots()).toEqual([{ hash: SURFACE_HASH, lines: surfaceLines() }]);
    expect(hashes.takeWrite()).toEqual({ rows: [], removedKeys: [] });
  });

  it("near miss: a stored surface hash whose snapshot is stored leaves nothing", () => {
    const hashes = unchanged(new Map([[surfaceKey, SURFACE_HASH]]));
    hashes.backfillSnapshots(new Set([SURFACE_HASH]));
    expect(hashes.takeSnapshots()).toEqual([]);
  });

  it("leaves the lines of a stored directory hash with no stored snapshot", () => {
    const dirHash = directoryIndex().hashOf("src");
    const hashes = unchanged(new Map([[directoryKey, dirHash ?? ""]]));
    hashes.backfillSnapshots(new Set());
    expect(hashes.takeSnapshots()).toEqual([{ hash: dirHash, lines: directoryIndex().linesOf("src") }]);
  });

  it("near miss: a file, symbol or lines key never leaves a snapshot", () => {
    const stored = new Map([
      [fileKey, fileContentHash(SOURCE)],
      [symbolKey, "s"],
      [linesKey, "l"],
    ]);
    const hashes = unchanged(stored);
    hashes.backfillSnapshots(new Set());
    expect(hashes.takeSnapshots()).toEqual([]);
  });

  it("near miss: a stored surface hash the code no longer produces leaves no snapshot and stays stored", () => {
    const hashes = unchanged(new Map([[surfaceKey, "stale-surface-hash"]]));
    hashes.backfillSnapshots(new Set());
    expect(hashes.takeSnapshots()).toEqual([]);
    expect(hashes.hashOf(surfaceKey)).toBe("stale-surface-hash");
    expect(hashes.takeWrite()).toEqual({ rows: [], removedKeys: [] });
  });

  it("a hash already pending from refreshDirectories is taken once", () => {
    const dirHash = directoryIndex().hashOf("src") ?? "";
    const hashes = unchanged(new Map([[directoryKey, dirHash]]));
    hashes.refreshDirectories();
    hashes.backfillSnapshots(new Set());
    expect(hashes.takeSnapshots()).toEqual([{ hash: dirHash, lines: directoryIndex().linesOf("src") }]);
  });
});
