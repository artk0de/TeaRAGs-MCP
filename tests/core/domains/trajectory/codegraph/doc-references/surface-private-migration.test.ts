/**
 * The revision-12 surface recipe migration (bd tea-rags-mcp-lfj89): private
 * members left the member surface, so every surface hash of a class with a
 * private member moved without its code moving. Invariants under test:
 *   - `stampDocSections`: an unchanged section's carried surface stamp equal to
 *     the key's previous-recipe hash (clean under revision 11) is restamped
 *     with the current hash; a stamp differing from it (dirty under 11) and a
 *     key with no previous-recipe hash carry over unchanged;
 *   - `DocTargetHashes#refreshSurfaceKeys` rehashes every stored surface key,
 *     its file unchanged or not, and `previousRecipeSurfaceHashOf` answers the
 *     revision-11 hash of a surface key only;
 *   - end to end, an index at revision 11 whose section was clean (or acked)
 *     on a class with a private member reads clean after the upgrade, and one
 *     that was dirty stays dirty.
 */
import { describe, expect, it } from "vitest";

import type { CodegraphCollectionCompletionContext } from "../../../../../../src/core/contracts/types/codegraph-collection-completion.js";
import type {
  DocReferenceFileWrite,
  DocReferenceMeta,
  DocSectionTargetStamp,
} from "../../../../../../src/core/contracts/types/codegraph-storage.js";
import type { SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import type {
  DocSection,
  DocSectionSplitter,
} from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import { LanguageFactory } from "../../../../../../src/core/domains/language/index.js";
import { collectSymbols } from "../../../../../../src/core/domains/language/kernel/collect-symbols.js";
import { DefaultSymbolIdComposer } from "../../../../../../src/core/domains/language/kernel/symbol-id.js";
import { DocReferenceBuilder } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/builder.js";
import {
  memberSurfaceHash,
  MemberSurfaceIndex,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/member-surface.js";
import { DOC_REFERENCE_REVISION } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/section-references.js";
import {
  stampDocSections,
  type DocSectionTargets,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/section-stamps.js";
import { DocTargetHashes } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/target-body-hash.js";
import { encodeDocTargetKey } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/target-key.js";
import {
  extractFileInMemory,
  symbolDefinitionsOf,
} from "../../../../../../src/core/domains/trajectory/codegraph/index.js";

const deps = {
  languageFactory: await LanguageFactory.preloaded(),
  collectSymbols,
  composer: new DefaultSymbolIdComposer(),
};

const DOC = "docs/guide.md";
const CODE = "src/svc.ts";
const SURFACE = encodeDocTargetKey({ kind: "surface", relPath: CODE, symbolId: "Svc" });
const SYMBOL = encodeDocTargetKey({ kind: "symbol", relPath: CODE, symbolId: "Svc" });
const SVC_TS = [
  "export class Svc {",
  "  run(a: number): number {",
  "    return a;",
  "  }",
  "  private helper(x: string): void {",
  "    void x;",
  "  }",
  "}",
  "",
].join("\n");
const SYMBOLS: SymbolDefinition[] = symbolDefinitionsOf(
  extractFileInMemory(deps, CODE, SVC_TS) ?? ({ chunks: [] } as never),
);

function surfaceHashOf(includesPrivateMembers: boolean): string {
  const lines = new MemberSurfaceIndex({
    definitions: SYMBOLS,
    readFile: (relPath) => (relPath === CODE ? SVC_TS : undefined),
    includesPrivateMembers,
  }).linesOf(CODE, "Svc");
  if (lines === undefined) throw new Error("no surface");
  return memberSurfaceHash(lines);
}
const NEW = surfaceHashOf(false);
const OLD = surfaceHashOf(true);

const section: DocSectionTargets = { headingPath: [], sectionOrdinal: 0, sectionTextHash: "s1", targetKeys: [SURFACE] };
const stamp = (stampedHash: string, targetKey = SURFACE): DocSectionTargetStamp => ({
  docRelPath: DOC,
  headingPath: [],
  sectionOrdinal: 0,
  sectionTextHash: "s1",
  targetKey,
  stampedHash,
});

describe("stampDocSections — previous-recipe surface stamps (bd tea-rags-mcp-lfj89)", () => {
  const hashOf = (key: string): string | undefined => (key === SURFACE ? NEW : undefined);
  const previousRecipeHashOf = (key: string): string | undefined => (key === SURFACE ? OLD : undefined);

  it("the fixture's two recipes differ (the class has a private member)", () => {
    expect(OLD).not.toBe(NEW);
  });

  it("a carried stamp clean under the previous recipe is restamped current", () => {
    const [row] = stampDocSections(DOC, [section], [stamp(OLD)], hashOf, undefined, previousRecipeHashOf);
    expect(row?.stampedHash).toBe(NEW);
  });

  it("near miss: a carried stamp dirty under the previous recipe is kept", () => {
    const [row] = stampDocSections(DOC, [section], [stamp("older")], hashOf, undefined, previousRecipeHashOf);
    expect(row?.stampedHash).toBe("older");
  });

  it("near miss: without a previous-recipe hash the carried stamp is kept", () => {
    const [row] = stampDocSections(DOC, [section], [stamp(OLD)], hashOf);
    expect(row?.stampedHash).toBe(OLD);
  });
});

describe("DocTargetHashes — the surface recipe refresh (bd tea-rags-mcp-lfj89)", () => {
  const hashes = (): DocTargetHashes =>
    new DocTargetHashes({
      stored: new Map([
        [SURFACE, OLD],
        [encodeDocTargetKey({ kind: "file", relPath: CODE }), "c1"],
      ]),
      symbols: SYMBOLS,
      fileContentHashes: new Map([[CODE, "c1"]]),
      fileContentHashesComplete: true,
      readFile: (relPath) => (relPath === CODE ? SVC_TS : undefined),
    });

  it("an unchanged file's stored surface key keeps its stored hash without the refresh", () => {
    const targets = hashes();
    targets.refreshChangedFiles();
    expect(targets.hashOf(SURFACE)).toBe(OLD);
  });

  it("refreshSurfaceKeys rehashes it under the current recipe", () => {
    const targets = hashes();
    targets.refreshSurfaceKeys();
    expect(targets.hashOf(SURFACE)).toBe(NEW);
    expect(targets.takeWrite().rows).toContainEqual({ targetKey: SURFACE, targetHash: NEW });
  });

  it("previousRecipeSurfaceHashOf answers the revision-11 hash of a surface key only", () => {
    const targets = hashes();
    expect(targets.previousRecipeSurfaceHashOf(SURFACE)).toBe(OLD);
    expect(targets.previousRecipeSurfaceHashOf(SYMBOL)).toBeUndefined();
  });
});

/** The graph DB slice the builder reads and writes, in memory. */
class MigrationGraph {
  files = new Map<string, DocReferenceFileWrite>();
  targetHashes = new Map<string, string>();
  snapshots = new Map<string, readonly string[]>();
  meta: DocReferenceMeta | undefined;

  asGraphDb(): CodegraphCollectionCompletionContext["graphDb"] {
    return {
      replaceDocReferenceFiles: async (writes: readonly DocReferenceFileWrite[]) => {
        for (const write of writes) this.files.set(write.file.relPath, write);
      },
      deleteDocReferenceFiles: async () => undefined,
      storedDocReferenceFiles: async () => [...this.files.values()].map((write) => write.file),
      storedDocResolutionKeys: async () => [],
      readDocReferenceMeta: async () => this.meta,
      writeDocReferenceMeta: async (meta: DocReferenceMeta) => {
        this.meta = meta;
      },
      listAllSymbols: async () => SYMBOLS,
      storedDocSectionStamps: async () => [...this.files.values()].flatMap((write) => write.sectionStamps ?? []),
      listDocTargetHashes: async () =>
        [...this.targetHashes].map(([targetKey, targetHash]) => ({ targetKey, targetHash })),
      replaceDocTargetHashes: async (
        rows: readonly { targetKey: string; targetHash: string }[],
        removedKeys: readonly string[],
      ) => {
        for (const key of removedKeys) this.targetHashes.delete(key);
        for (const row of rows) this.targetHashes.set(row.targetKey, row.targetHash);
      },
      writeDocTargetSnapshots: async (snapshots: readonly { hash: string; lines: readonly string[] }[]) => {
        for (const snapshot of snapshots) this.snapshots.set(snapshot.hash, snapshot.lines);
      },
      listDocTargetSnapshotHashes: async () => [...this.snapshots.keys()],
      deleteUncitedDocTargets: async () => ({ targetHashes: 0, snapshots: 0 }),
    } as unknown as CodegraphCollectionCompletionContext["graphDb"];
  }
}

class WholeFileSplitter implements DocSectionSplitter {
  split = async (relPath: string, content: string): Promise<DocSection[]> => [
    { relPath, headingPath: [], startLine: 1, endLine: content.split("\n").length, text: content },
  ];
}

describe("DocReferenceBuilder — a revision-11 index upgrades without dirtying clean surfaces (bd tea-rags-mcp-lfj89)", () => {
  const files: Record<string, string> = { [DOC]: "The `Svc` class runs things.", [CODE]: SVC_TS };
  const fileContentHashes = new Map([
    [DOC, "g1"],
    [CODE, "c1"],
  ]);

  /** A built index rewound to revision 11: surface target hash and the section's stamp set to `stamped`. */
  async function revision11Index(stamped: string): Promise<{ graph: MigrationGraph; run: () => Promise<unknown> }> {
    const graph = new MigrationGraph();
    const builder = new DocReferenceBuilder({
      splitter: new WholeFileSplitter(),
      readProjectFile: (_root, relPath) => files[relPath],
      now: () => Date.parse("2026-12-21T00:00:00Z"),
    });
    const run = async () =>
      builder.onCollectionComplete({
        projectRoot: "/repo",
        graphDb: graph.asGraphDb(),
        fileContentHashes,
        fileContentHashesComplete: true,
      });
    await run();
    const write = graph.files.get(DOC);
    const surfaceStamp = write?.sectionStamps?.find((row) => row.targetKey === SURFACE);
    expect(surfaceStamp).toBeDefined();
    if (write?.sectionStamps) {
      write.sectionStamps = write.sectionStamps.map((row) =>
        row.targetKey === SURFACE ? { ...row, stampedHash: stamped } : row,
      );
    }
    graph.targetHashes.set(SURFACE, OLD);
    if (graph.meta) graph.meta = { ...graph.meta, revision: 11 };
    return { graph, run };
  }

  const surfaceStampOf = (graph: MigrationGraph): string | undefined =>
    graph.files.get(DOC)?.sectionStamps?.find((row) => row.targetKey === SURFACE)?.stampedHash;

  it("a section clean under revision 11 reads clean after the upgrade", async () => {
    const { graph, run } = await revision11Index(OLD);
    await run();
    expect(graph.targetHashes.get(SURFACE)).toBe(NEW);
    expect(surfaceStampOf(graph)).toBe(NEW);
  });

  it("near miss: a section dirty under revision 11 stays dirty", async () => {
    const { graph, run } = await revision11Index("stale-hash");
    await run();
    expect(graph.targetHashes.get(SURFACE)).toBe(NEW);
    expect(surfaceStampOf(graph)).toBe("stale-hash");
  });

  it("near miss: an index already at revision 12 re-extracts without the surface recipe migration (bd tea-rags-mcp-ze483)", async () => {
    const { graph, run } = await revision11Index(OLD);
    if (graph.meta) graph.meta = { ...graph.meta, revision: 12 };
    await run();
    expect(graph.meta?.revision).toBe(DOC_REFERENCE_REVISION);
    expect(graph.targetHashes.get(SURFACE)).toBe(OLD);
    expect(surfaceStampOf(graph)).toBe(OLD);
  });
});
