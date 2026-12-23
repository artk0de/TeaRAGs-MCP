/**
 * The doc target snapshot store (bd tea-rags-mcp-bwilt.2, spec §3, §4 rev 3,
 * §6): content-addressed, insert-once snapshots of the lines behind a
 * directory or surface hash; the GC of uncited target hashes and snapshots;
 * and the acknowledgement that writes snapshots and stamps in one transaction.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../src/core/adapters/duckdb/client.js";
import type {
  DocReferenceEdgeRow,
  DocSectionTargetStamp,
  DocTargetHashRow,
} from "../../../../src/core/contracts/types/codegraph.js";
import { DATABASE_MIGRATIONS } from "../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../src/core/domains/maintenance/migration/database/runner.js";
import { encodeDocTargetKey } from "../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const stamp = (
  docRelPath: string,
  sectionOrdinal: number,
  targetKey: string,
  stampedHash: string,
): DocSectionTargetStamp => ({
  docRelPath,
  headingPath: ["Guide"],
  sectionOrdinal,
  sectionTextHash: `${docRelPath}:${sectionOrdinal}`,
  targetKey,
  stampedHash,
});

const symbolEdge = (docRelPath: string, targetRelPath: string, targetSymbolId: string): DocReferenceEdgeRow => ({
  docRelPath,
  sectionStart: 1,
  sectionEnd: 5,
  headingPath: ["Guide"],
  kind: "symbol",
  mention: targetSymbolId,
  targetSymbolId,
  targetRelPath,
  resolution: "exact",
});

const linkEdge = (docRelPath: string, targetRelPath: string): DocReferenceEdgeRow => ({
  docRelPath,
  sectionStart: 1,
  sectionEnd: 5,
  headingPath: ["Guide"],
  kind: "link",
  mention: targetRelPath,
  targetSymbolId: null,
  targetRelPath,
  resolution: "exact",
});

const symbolKey = (relPath: string, symbolId: string): string =>
  encodeDocTargetKey({ kind: "symbol", relPath, symbolId });
const surfaceKey = (relPath: string, symbolId: string): string =>
  encodeDocTargetKey({ kind: "surface", relPath, symbolId });
const fileKey = (relPath: string): string => encodeDocTargetKey({ kind: "file", relPath });
const directoryKey = (relPath: string): string => encodeDocTargetKey({ kind: "directory", relPath });
const linesKey = (relPath: string, startLine: number, endLine: number): string =>
  encodeDocTargetKey({ kind: "lines", relPath, startLine, endLine });

describe("DuckDbGraphClient — doc target snapshots (bd tea-rags-mcp-bwilt.2)", () => {
  let dir: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-snapshots-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const hashesOf = async (): Promise<string[]> => (await db.listDocTargetHashes()).map((row) => row.targetKey);

  describe("write / read / list", () => {
    it("round-trips lines carrying NUL, quotes, backslashes and non-ASCII text verbatim", async () => {
      const lines = ["m\u0000Foo#bar\u0000bar(x: 'a', y = \"b\"): void", "r\u00001\u0000C:\\path % _ é 日本", ""];
      await db.writeDocTargetSnapshots([{ hash: "h1", lines }]);

      expect(await db.readDocTargetSnapshots(["h1"])).toEqual([{ hash: "h1", lines }]);
    });

    it("inserts a hash once: the same hash twice, across calls or in one call, keeps the first lines", async () => {
      await db.writeDocTargetSnapshots([
        { hash: "h1", lines: ["first"] },
        { hash: "h1", lines: ["second"] },
      ]);
      await db.writeDocTargetSnapshots([{ hash: "h1", lines: ["third"] }]);

      expect(await db.listDocTargetSnapshotHashes()).toEqual(["h1"]);
      expect(await db.readDocTargetSnapshots(["h1"])).toEqual([{ hash: "h1", lines: ["first"] }]);
    });

    it("stores an empty line list, and an empty write is a no-op", async () => {
      await db.writeDocTargetSnapshots([]);
      await db.writeDocTargetSnapshots([{ hash: "empty", lines: [] }]);

      expect(await db.readDocTargetSnapshots(["empty"])).toEqual([{ hash: "empty", lines: [] }]);
    });

    it("a read of an unknown hash is absent, and a read of no hashes is empty", async () => {
      await db.writeDocTargetSnapshots([{ hash: "h1", lines: ["a"] }]);

      expect(await db.readDocTargetSnapshots(["unknown"])).toEqual([]);
      expect(await db.readDocTargetSnapshots([])).toEqual([]);
      expect(await db.readDocTargetSnapshots(["unknown", "h1"])).toEqual([{ hash: "h1", lines: ["a"] }]);
    });

    it("lists every stored hash in order", async () => {
      expect(await db.listDocTargetSnapshotHashes()).toEqual([]);
      await db.writeDocTargetSnapshots([
        { hash: "hb", lines: ["b"] },
        { hash: "ha", lines: ["a"] },
      ]);

      expect(await db.listDocTargetSnapshotHashes()).toEqual(["ha", "hb"]);
    });
  });

  it("collects an env hash no doc cites and keeps a cited one, stamped or not, without its reading file's", async () => {
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: "docs/env.md", contentHash: "e" },
        edges: [{ ...linkEdge("docs/env.md", "src/env.ts"), kind: "env", mention: "POOL_SIZE" }],
        broken: [],
      },
    ]);
    const cited = "env\u0000POOL_SIZE";
    await db.replaceDocTargetHashes(
      [cited, "env\u0000POOL_GONE", fileKey("src/env.ts")].map((targetKey) => ({ targetKey, targetHash: "h" })),
      [],
    );
    await db.deleteUncitedDocTargets();
    expect((await db.listDocTargetHashes()).map((row) => row.targetKey)).toEqual([cited]);
  });

  describe("deleteUncitedDocTargets", () => {
    beforeEach(async () => {
      await db.replaceDocReferenceFiles([
        {
          file: { relPath: "docs/a.md", contentHash: "a#h" },
          edges: [symbolEdge("docs/a.md", "src/a.ts", "A"), linkEdge("docs/a.md", "src/dir")],
          broken: [],
          sectionStamps: [stamp("docs/a.md", 0, linesKey("src/l.ts", 3, 9), "stamp-only")],
        },
      ]);
      const rows: DocTargetHashRow[] = [
        { targetKey: symbolKey("src/a.ts", "A"), targetHash: "sym-a" },
        { targetKey: surfaceKey("src/a.ts", "A"), targetHash: "surf-a" },
        { targetKey: fileKey("src/a.ts"), targetHash: "file-a" },
        { targetKey: fileKey("src/dir"), targetHash: "file-dir" },
        { targetKey: directoryKey("src/dir"), targetHash: "dir-dir" },
        { targetKey: linesKey("src/l.ts", 3, 9), targetHash: "lines-l" },
        { targetKey: fileKey("src/l.ts"), targetHash: "file-l" },
        // Uncited: no stamp, no edge, no retained per-file key on the path.
        { targetKey: symbolKey("src/x.ts", "X"), targetHash: "sym-x" },
        { targetKey: fileKey("src/x.ts"), targetHash: "file-x" },
        { targetKey: directoryKey("src/gone"), targetHash: "dir-gone" },
        { targetKey: linesKey("src/z.ts", 1, 2), targetHash: "lines-z" },
      ];
      await db.replaceDocTargetHashes(rows, []);
      await db.writeDocTargetSnapshots([
        { hash: "surf-a", lines: ["m\u0000A#run\u0000run()"] },
        { hash: "dir-dir", lines: ["one.ts"] },
        { hash: "stamp-only", lines: ["stamped"] },
        { hash: "dir-gone", lines: ["gone.ts"] },
        { hash: "orphan", lines: ["nobody"] },
      ]);
    });

    it("keeps stamp-cited and edge-reconstructed keys with their file baselines, and deletes the rest", async () => {
      const outcome = await db.deleteUncitedDocTargets();

      expect(outcome).toEqual({ targetHashes: 4, snapshots: 2 });
      expect(await hashesOf()).toEqual(
        [
          symbolKey("src/a.ts", "A"),
          surfaceKey("src/a.ts", "A"),
          fileKey("src/a.ts"),
          fileKey("src/dir"),
          directoryKey("src/dir"),
          linesKey("src/l.ts", 3, 9),
          fileKey("src/l.ts"),
        ].sort(),
      );
    });

    it("keeps snapshots a stamp or a retained target hash points at, and deletes the rest", async () => {
      await db.deleteUncitedDocTargets();

      expect(await db.listDocTargetSnapshotHashes()).toEqual(["dir-dir", "stamp-only", "surf-a"]);
    });

    it("is idempotent: a second run deletes nothing", async () => {
      await db.deleteUncitedDocTargets();

      expect(await db.deleteUncitedDocTargets()).toEqual({ targetHashes: 0, snapshots: 0 });
    });

    it("deletes nothing a link edge with an empty path or an empty store would not cite", async () => {
      await db.deleteDocReferenceFiles(["docs/a.md"]);
      await db.replaceDocTargetHashes([], await hashesOf());

      expect(await db.deleteUncitedDocTargets()).toEqual({ targetHashes: 0, snapshots: 5 });
      expect(await db.deleteUncitedDocTargets()).toEqual({ targetHashes: 0, snapshots: 0 });
    });
  });

  it("reconstructs edge keys whose paths and ids carry quotes, LIKE metacharacters, spaces and non-ASCII", async () => {
    const relPath = "src/it's 100%_done/é.ts";
    const symbolId = "Weird_%'Name#run";
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: "docs/w.md", contentHash: "w#h" },
        edges: [symbolEdge("docs/w.md", relPath, symbolId), linkEdge("docs/w.md", "lib/o'dir %")],
        broken: [],
      },
    ]);
    const kept = [
      symbolKey(relPath, symbolId),
      surfaceKey(relPath, symbolId),
      fileKey(relPath),
      fileKey("lib/o'dir %"),
      directoryKey("lib/o'dir %"),
    ];
    await db.replaceDocTargetHashes(
      [...kept, fileKey("src/it's 100%_done/other.ts")].map((targetKey) => ({ targetKey, targetHash: "h" })),
      [],
    );

    expect(await db.deleteUncitedDocTargets()).toEqual({ targetHashes: 1, snapshots: 0 });
    expect(await hashesOf()).toEqual([...kept].sort());
  });

  describe("acknowledgeDocSectionsWithSnapshots", () => {
    const key = fileKey("src/factory.ts");

    beforeEach(async () => {
      await db.replaceDocReferenceFiles([
        {
          file: { relPath: "docs/a.md", contentHash: "a#h" },
          edges: [],
          broken: [],
          sectionStamps: [stamp("docs/a.md", 0, key, "old")],
        },
      ]);
      await db.replaceDocTargetHashes([{ targetKey: key, targetHash: "index-hash" }], []);
    });

    it("stamps the overrides and writes the snapshots, reporting unknown locators", async () => {
      const outcome = await db.acknowledgeDocSectionsWithSnapshots(
        [
          { docRelPath: "docs/a.md", headingPath: ["Guide"], sectionOrdinal: 0 },
          { docRelPath: "docs/none.md", headingPath: ["X"] },
        ],
        [{ targetKey: key, targetHash: "tree-hash" }],
        [{ hash: "tree-hash", lines: ["tree line"] }],
      );

      expect(outcome).toEqual({
        sections: 1,
        stamps: 1,
        unknown: [{ docRelPath: "docs/none.md", headingPath: ["X"] }],
      });
      expect((await db.storedDocSectionStamps()).map((s) => s.stampedHash)).toEqual(["tree-hash"]);
      expect(await db.readDocTargetSnapshots(["tree-hash"])).toEqual([{ hash: "tree-hash", lines: ["tree line"] }]);
    });

    it("with no snapshots stamps exactly as acknowledgeDocSections does", async () => {
      const outcome = await db.acknowledgeDocSectionsWithSnapshots(
        [{ docRelPath: "docs/a.md", headingPath: ["Guide"] }],
        [],
        [],
      );

      expect(outcome).toEqual({ sections: 1, stamps: 1, unknown: [] });
      expect((await db.storedDocSectionStamps()).map((s) => s.stampedHash)).toEqual(["index-hash"]);
      expect(await db.listDocTargetSnapshotHashes()).toEqual([]);
    });

    it("rolls back the snapshot when the stamp write fails after it, leaving neither", async () => {
      // A NULL override violates `stamped_hash NOT NULL`: the stamp UPDATE fails
      // after the snapshot insert ran inside the same transaction.
      const failing = { targetKey: key, targetHash: null as unknown as string };

      await expect(
        db.acknowledgeDocSectionsWithSnapshots(
          [{ docRelPath: "docs/a.md", headingPath: ["Guide"] }],
          [failing],
          [{ hash: "tree-hash", lines: ["tree line"] }],
        ),
      ).rejects.toThrow();

      expect(await db.listDocTargetSnapshotHashes()).toEqual([]);
      expect((await db.storedDocSectionStamps()).map((s) => s.stampedHash)).toEqual(["old"]);
    });
  });
});
