/**
 * `DocReferenceBuilder` target snapshots and uncited-target GC over a real
 * migrated DuckDB store (bd tea-rags-mcp-bwilt.2, spec §3 B6, §4).
 *
 * Invariants under test:
 *   - a full rebuild and an incremental run leave the same target hashes AND
 *     the same snapshot set, step after step (stamps and snapshots persist in
 *     the rebuilt store: they are the acknowledgement history);
 *   - the revision-11 pass leaves no uncited target row and no unreferenced
 *     snapshot behind it: a row a pre-revision run left, which nothing cites
 *     now, is gone after the run, and a GC right after it deletes nothing;
 *   - a second unchanged complete run writes no snapshot and no target hash,
 *     and its GC drops 0.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import type { CodegraphCollectionCompletionContext } from "../../../../../../src/core/contracts/types/codegraph-collection-completion.js";
import type { SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import type {
  DocSection,
  DocSectionSplitter,
} from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import { DATABASE_MIGRATIONS } from "../../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";
import { DocReferenceBuilder } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";
import { setDebug } from "../../../../../../src/core/primitives/diagnostics/index.js";
import { fileContentHash } from "../../../../../../src/core/primitives/ids/index.js";

const CHARGE_PATH = "app/billing/charge.rb";
const chargeSource = (params: string): string =>
  [
    "module Billing",
    "  class Charge",
    `    def perform(${params})`,
    "      amount",
    "    end",
    "  end",
    "end",
    "",
  ].join("\n");
const chargeSymbols = (): SymbolDefinition[] => [
  {
    relPath: CHARGE_PATH,
    symbolId: "Billing::Charge",
    fqName: "Billing::Charge",
    shortName: "Charge",
    scope: ["Billing"],
    startLine: 2,
    endLine: 6,
    symbolKind: "class",
  },
  {
    relPath: CHARGE_PATH,
    symbolId: "Billing::Charge#perform",
    fqName: "Billing::Charge#perform",
    shortName: "perform",
    scope: ["Billing", "Charge"],
    startLine: 3,
    endLine: 5,
    symbolKind: "method",
  },
];
const GUIDE = "docs/guide.md";
const GUIDE_TEXT = "The `Billing::Charge` class; see [billing](../app/billing/).";

class WholeFileSplitter implements DocSectionSplitter {
  split = async (relPath: string, content: string): Promise<DocSection[]> => [
    { relPath, headingPath: [], startLine: 1, endLine: content.split("\n").length, text: content },
  ];
}

/** A project tree: path → text. */
type Tree = Record<string, string>;

const contextOf = (
  graphDb: CodegraphCollectionCompletionContext["graphDb"],
  tree: Tree,
): CodegraphCollectionCompletionContext => ({
  projectRoot: "/repo",
  graphDb,
  fileContentHashes: new Map(Object.entries(tree).map(([path, text]) => [path, fileContentHash(text)])),
  runCoversCorpus: true,
});

describe("DocReferenceBuilder — snapshots and uncited GC over DuckDB (bd tea-rags-mcp-bwilt.2)", () => {
  let dir: string;
  let stores: DuckDbGraphClient[];

  const openStore = async (name: string): Promise<DuckDbGraphClient> => {
    const db = new DuckDbGraphClient({ path: join(dir, `${name}.duckdb`) });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    await db.upsertSymbolsBulk([{ relPath: CHARGE_PATH, definitions: chargeSymbols() }]);
    stores.push(db);
    return db;
  };
  const builderOver = (tree: () => Tree, records: Record<string, unknown>[] = []): DocReferenceBuilder =>
    new DocReferenceBuilder({
      splitter: new WholeFileSplitter(),
      readProjectFile: (_root, relPath) => tree()[relPath],
      phaseLog: { phase: (_name, data) => records.push(data) },
    });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-snapshots-"));
    stores = [];
  });

  afterEach(async () => {
    for (const db of stores) await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("a full rebuild and an incremental run agree on target hashes and on the snapshot set", async () => {
    const incremental = await openStore("inc");
    const scratch = await openStore("scratch");
    let tree: Tree = { [GUIDE]: GUIDE_TEXT, [CHARGE_PATH]: chargeSource("amount") };
    const builder = builderOver(() => tree);
    const steps: (() => void)[] = [
      () => {},
      // A member header edit moves the surface hash.
      () => {
        tree = { ...tree, [CHARGE_PATH]: chargeSource("amount, currency") };
      },
      // A file added under the cited directory moves the directory hash.
      () => {
        tree = { ...tree, "app/billing/refund.rb": "module Billing\nend\n" };
      },
    ];

    for (const step of steps) {
      step();
      await builder.onCollectionComplete(contextOf(incremental, tree));
      // The rebuilt store: every doc re-extracts and every target rehashes from the current code.
      await scratch.writeDocReferenceMeta({ revision: -1, symbolFingerprint: "", builtAt: "1970-01-01T00:00:00Z" });
      const rows = await scratch.listDocTargetHashes();
      await scratch.replaceDocTargetHashes(
        [],
        rows.map((row) => row.targetKey),
      );
      await builder.onCollectionComplete(contextOf(scratch, tree));

      expect(await incremental.listDocTargetHashes()).toEqual(await scratch.listDocTargetHashes());
      expect(await incremental.listDocTargetSnapshotHashes()).toEqual(await scratch.listDocTargetSnapshotHashes());
    }
    // The stamped surface and directory hashes all have a snapshot.
    const snapshots = new Set(await incremental.listDocTargetSnapshotHashes());
    const snapshotted = (await incremental.listDocTargetHashes()).filter(
      (row) => row.targetKey.startsWith("surface\u0000") || row.targetKey.startsWith("directory\u0000"),
    );
    expect(snapshotted.length).toBe(2);
    for (const row of snapshotted) expect(snapshots.has(row.targetHash)).toBe(true);
  });

  it("the revision-11 pass removes the uncited row a pre-revision run left, and a GC after it deletes nothing", async () => {
    const db = await openStore("rev");
    const tree: Tree = { [GUIDE]: GUIDE_TEXT, [CHARGE_PATH]: chargeSource("amount") };
    const builder = builderOver(() => tree);
    await builder.onCollectionComplete(contextOf(db, tree));
    // A key on a live file that no stamp and no edge names (the doc cites the class, not the method).
    const uncitedKey = `symbol\u0000${CHARGE_PATH}\u0000Billing::Charge#perform`;
    await db.replaceDocTargetHashes([{ targetKey: uncitedKey, targetHash: "legacy-hash" }], []);
    await db.writeDocTargetSnapshots([{ hash: "orphan-snapshot", lines: ["gone"] }]);
    await db.writeDocReferenceMeta({ revision: 10, symbolFingerprint: "", builtAt: "1970-01-01T00:00:00Z" });

    const outcome = await builder.onCollectionComplete(contextOf(db, tree));

    expect(outcome).toMatchObject({ status: "built", fullRebuild: true });
    expect((await db.listDocTargetHashes()).map((row) => row.targetKey)).not.toContain(uncitedKey);
    expect(await db.listDocTargetSnapshotHashes()).not.toContain("orphan-snapshot");
    expect(await db.deleteUncitedDocTargets()).toEqual({ targetHashes: 0, snapshots: 0 });
  });

  it("near miss: a partial-map revision pass keeps the uncited row for the next complete run", async () => {
    const db = await openStore("partial");
    const tree: Tree = { [GUIDE]: GUIDE_TEXT, [CHARGE_PATH]: chargeSource("amount") };
    const builder = builderOver(() => tree);
    await builder.onCollectionComplete(contextOf(db, tree));
    // A key on a live file that no stamp and no edge names (the doc cites the class, not the method).
    const uncitedKey = `symbol\u0000${CHARGE_PATH}\u0000Billing::Charge#perform`;
    await db.replaceDocTargetHashes([{ targetKey: uncitedKey, targetHash: "legacy-hash" }], []);
    await db.writeDocReferenceMeta({ revision: 10, symbolFingerprint: "", builtAt: "1970-01-01T00:00:00Z" });

    await builder.onCollectionComplete({ ...contextOf(db, tree), runCoversCorpus: false });

    expect((await db.listDocTargetHashes()).map((row) => row.targetKey)).toContain(uncitedKey);
  });

  it("a second unchanged complete run writes no snapshot or target hash, and its GC drops 0", async () => {
    setDebug(true);
    const db = await openStore("second");
    const tree: Tree = { [GUIDE]: GUIDE_TEXT, [CHARGE_PATH]: chargeSource("amount") };
    const records: Record<string, unknown>[] = [];
    const builder = builderOver(() => tree, records);
    await builder.onCollectionComplete(contextOf(db, tree));
    const writes: string[] = [];
    const watched = new Proxy(db, {
      get(target, prop, receiver) {
        const value: unknown = Reflect.get(target, prop, receiver);
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          if (prop === "writeDocTargetSnapshots" || prop === "replaceDocTargetHashes") writes.push(prop);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    }) as unknown as CodegraphCollectionCompletionContext["graphDb"];

    const outcome = await builder.onCollectionComplete(contextOf(watched, tree));

    expect(outcome.status).toBe("fresh");
    expect(writes).toEqual([]);
    expect(records.at(-1)).toMatchObject({ snapshotsWritten: 0, uncitedTargetHashes: 0, uncitedSnapshots: 0 });
  });
});
