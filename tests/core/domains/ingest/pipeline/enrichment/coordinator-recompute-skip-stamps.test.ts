/**
 * What a recompute does with the skip stamps it finds (bd tea-rags-mcp-ckfof,
 * tea-rags-mcp-pb435).
 *
 * A stamp is the policy's decision under the configuration of the run that wrote
 * it. The recompute decides again for every point: a point it now enriches must
 * lose the stamp before the overlay lands, and a point it still declines keeps
 * one terminal marker.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EnrichmentApplier } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/applier.js";
import { EnrichmentCoordinator } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/coordinator.js";
import { EnrichmentMarkerStore } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/marker-store.js";
import { EnrichmentRecovery } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/recovery.js";
import { finalizeOnlyRunSpec } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/run-spec.js";
import type { EnrichmentProvider } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/types.js";
import { pipelineLog } from "../../../../../../src/core/domains/ingest/pipeline/infra/debug-log/index.js";
import {
  PROJECT_ROOT,
  provider,
  seedStampedCollection,
  STAMPED_COLLECTION,
  stampedAs,
  type StampedCollectionQdrant,
} from "./__helpers__/stamped-collection.js";

const enriched = { fresh: true, enrichedAt: expect.any(String) };
const declineAll: EnrichmentProvider["shouldEnrich"] = () => "none";
/** Codegraph-like: test code is declined at every level, everything else is owed. */
const declineTests: EnrichmentProvider["shouldEnrich"] = ({ classification }) =>
  classification.isTest ? "none" : "full";

let phases: ReturnType<typeof vi.spyOn>;

function loggedPhases(name: string): Record<string, unknown>[] {
  return phases.mock.calls
    .filter(([phase]: unknown[]) => phase === name)
    .map(([, fields]: unknown[]) => fields as Record<string, unknown>);
}

async function recompute(
  qdrant: StampedCollectionQdrant,
  providers: EnrichmentProvider[],
  options: { selectors?: string[]; languages?: string[]; handedOver?: Set<string> } = {},
): Promise<void> {
  // The last argument is a zero barrier budget: a queue that never drains is
  // given up on after one round instead of ten minutes.
  const coordinator = new EnrichmentCoordinator(
    qdrant as never,
    providers,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    0,
  );
  await coordinator.recomputeEnrichments(
    STAMPED_COLLECTION,
    PROJECT_ROOT,
    options.selectors ?? providers.map((p) => p.key),
    options.languages,
    options.handedOver,
  );
}

describe("recompute over stored skip stamps", () => {
  beforeEach(() => {
    phases = vi.spyOn(pipelineLog, "enrichmentPhase").mockImplementation(() => undefined);
  });
  afterEach(() => {
    phases.mockRestore();
  });

  it("policy loosened: the stamp goes before the overlay lands, and never both stay", async () => {
    const qdrant = await seedStampedCollection([
      { id: "c1", relativePath: "src/a.ts", payload: { git: stampedAs("oversized") } },
    ]);

    await recompute(qdrant, [provider("git")]);

    expect(await qdrant.level("c1", "git.file")).toEqual(enriched);
    expect(await qdrant.level("c1", "git.chunk")).toEqual(enriched);
    expect(qdrant.writes.slice(0, 2)).toEqual([
      { kind: "delete", key: "git.file.skippedAs", point: "c1" },
      { kind: "delete", key: "git.chunk.skippedAs", point: "c1" },
    ]);
  });

  it("policy tightened: the new stamp replaces the old overlay", async () => {
    const overlay = { stale: 1, enrichedAt: "2026-01-01" };
    const qdrant = await seedStampedCollection([
      { id: "c1", relativePath: "src/a.ts", payload: { git: { file: overlay, chunk: overlay } } },
    ]);

    await recompute(qdrant, [provider("git", declineAll)]);

    expect(await qdrant.level("c1", "git.file")).toEqual({ skippedAs: "policy" });
    expect(await qdrant.level("c1", "git.chunk")).toEqual({ skippedAs: "policy" });
    expect(qdrant.retireRequests).toEqual([]);
  });

  it("reason changed: the stamp is rewritten, not retired", async () => {
    const qdrant = await seedStampedCollection([
      { id: "c1", relativePath: "src/a.test.ts", payload: { git: stampedAs("policy") } },
    ]);

    await recompute(qdrant, [provider("git", declineTests)]);

    expect(await qdrant.level("c1", "git.file")).toEqual({ skippedAs: "test" });
    expect(await qdrant.level("c1", "git.chunk")).toEqual({ skippedAs: "test" });
    expect(qdrant.retireRequests).toEqual([]);
  });

  it("still declined: no stamp is retired", async () => {
    const qdrant = await seedStampedCollection([
      { id: "c1", relativePath: "src/a.test.ts", payload: { git: stampedAs("test") } },
    ]);

    await recompute(qdrant, [provider("git", declineTests)]);

    expect(qdrant.retireRequests).toEqual([]);
    expect(await qdrant.level("c1", "git.chunk")).toEqual({ skippedAs: "test" });
  });

  it("decides the two levels separately: a file-only file loses the file stamp alone", async () => {
    const qdrant = await seedStampedCollection([
      { id: "c1", relativePath: "docs/a.md", payload: { git: stampedAs("documentation") } },
    ]);

    await recompute(qdrant, [provider("git", () => "file-only")]);

    expect(await qdrant.level("c1", "git.file")).toEqual(enriched);
    expect(await qdrant.level("c1", "git.chunk")).toEqual({ skippedAs: "documentation" });
    expect(qdrant.writes.filter((w) => w.key.endsWith(".skippedAs"))).toEqual([
      { kind: "delete", key: "git.file.skippedAs", point: "c1" },
    ]);
  });

  it("keeps the chunk stamp of a test chunk inside a production file (bd tea-rags-mcp-52wk3.7)", async () => {
    const qdrant = await seedStampedCollection([
      { id: "prod", relativePath: "src/a.rs", payload: { chunkType: "function", git: stampedAs("policy") } },
      { id: "test", relativePath: "src/a.rs", payload: { chunkType: "test", git: stampedAs("test") } },
    ]);

    await recompute(qdrant, [provider("git", declineTests)]);

    expect(await qdrant.level("prod", "git.file")).toEqual(enriched);
    expect(await qdrant.level("prod", "git.chunk")).toEqual(enriched);
    expect(await qdrant.level("test", "git.file")).toEqual(enriched);
    expect(await qdrant.level("test", "git.chunk")).toEqual({ skippedAs: "test" });
  });

  it("asks each selected provider for its own level", async () => {
    const qdrant = await seedStampedCollection([
      {
        id: "c1",
        relativePath: "src/a.test.ts",
        payload: { git: stampedAs("oversized"), codegraph: { symbols: stampedAs("test") } },
      },
    ]);

    await recompute(qdrant, [provider("git"), provider("codegraph.symbols", declineTests)]);

    expect(await qdrant.level("c1", "git.chunk")).toEqual(enriched);
    expect(await qdrant.level("c1", "codegraph.symbols.file")).toEqual({ skippedAs: "test" });
    expect(qdrant.writes.filter((w) => w.key.endsWith(".skippedAs")).map((w) => w.key)).toEqual([
      "git.file.skippedAs",
      "git.chunk.skippedAs",
    ]);
  });

  it("reaches the languages plus the handed-over paths, and nothing else", async () => {
    const git = stampedAs("policy");
    const qdrant = await seedStampedCollection([
      { id: "rb", relativePath: "app/a.rb", payload: { language: "ruby", git } },
      { id: "md", relativePath: "README.md", payload: { language: "markdown", git } },
      { id: "ts", relativePath: "src/a.ts", payload: { git } },
    ]);

    await recompute(qdrant, [provider("git")], { languages: ["ruby"], handedOver: new Set(["README.md"]) });

    expect(await qdrant.level("rb", "git.file")).toEqual(enriched);
    expect(await qdrant.level("md", "git.file")).toEqual(enriched);
    expect(await qdrant.level("ts", "git.file")).toEqual({ skippedAs: "policy" });
    expect(qdrant.writes.filter((w) => w.point === "ts")).toEqual([]);
  });

  it("decides per fed batch, as the chunk phase does: a legacy file split over two batches ends with one marker", async () => {
    // No `moduleLines`: the line count is the largest `endLine` a batch holds, so
    // the first 500 chunks are owed and only the batch with the last one is not.
    const qdrant = await seedStampedCollection(
      Array.from({ length: 501 }, (_, i) => ({
        id: `c${i}`,
        relativePath: "src/big.ts",
        payload: { moduleLines: undefined, endLine: i + 1, git: stampedAs("oversized") },
      })),
    );

    await recompute(qdrant, [
      provider("git", ({ fileLines }) => (fileLines !== undefined && fileLines > 500 ? "file-only" : "full")),
    ]);

    expect(await qdrant.level("c0", "git.chunk")).toEqual(enriched);
    expect(await qdrant.level("c500", "git.chunk")).toEqual({ skippedAs: "oversized" });
  });

  it("a crash between the retirement and the rebuild leaves the point to recovery", async () => {
    const qdrant = await seedStampedCollection([
      { id: "c1", relativePath: "src/a.ts", payload: { git: stampedAs("oversized") } },
    ]);
    qdrant.dieAfterRetirement = true;
    const git = provider("git");
    await recompute(qdrant, [git]);
    expect(await qdrant.level("c1", "git.file")).toEqual({});
    expect(await qdrant.level("c1", "git.chunk")).toEqual({});

    qdrant.revive();
    const recovery = new EnrichmentRecovery(qdrant as never, new EnrichmentApplier(qdrant as never));
    await recovery.recoverAll(
      STAMPED_COLLECTION,
      PROJECT_ROOT,
      new Map([["git", { key: "git", provider: git, effectiveRoot: PROJECT_ROOT, ignoreFilter: null }]]),
      new EnrichmentMarkerStore(qdrant as never),
    );

    expect(await qdrant.level("c1", "git.file")).toEqual(enriched);
    expect(await qdrant.level("c1", "git.chunk")).toEqual(enriched);
  });

  describe("a stamp that is already there is not written again", () => {
    const test = stampedAs("test");

    it("unchanged at both levels: the point gets no write at all", async () => {
      const qdrant = await seedStampedCollection([
        { id: "c1", relativePath: "src/a.test.ts", payload: { git: test, codegraph: { symbols: test } } },
        { id: "c2", relativePath: "src/b.test.ts" },
      ]);

      await recompute(qdrant, [provider("git", declineTests), provider("codegraph.symbols", declineTests)]);

      expect(qdrant.writes.filter((w) => w.point === "c1")).toEqual([]);
      expect(await qdrant.level("c1", "codegraph.symbols.chunk")).toEqual({ skippedAs: "test" });
      expect(await qdrant.level("c2", "git.file")).toEqual({ skippedAs: "test" });
      expect(loggedPhases("RECOMPUTE_SKIP_STAMPS_UNCHANGED")).toEqual([
        expect.objectContaining({ unchangedStamps: 4 }),
      ]);
    });

    it("judges each level on its own: only the level with another reason is rewritten", async () => {
      const qdrant = await seedStampedCollection([
        {
          id: "c1",
          relativePath: "src/a.test.ts",
          payload: { git: { file: { skippedAs: "test" }, chunk: { skippedAs: "policy" } } },
        },
      ]);

      await recompute(qdrant, [provider("git", declineTests)]);

      expect(new Set(qdrant.writes.filter((w) => w.point === "c1").map((w) => w.key))).toEqual(new Set(["git.chunk"]));
      expect(await qdrant.level("c1", "git.chunk")).toEqual({ skippedAs: "test" });
    });

    it("rewrites a level that also holds an overlay, even under the same reason", async () => {
      const both = { skippedAs: "test", stale: 1, enrichedAt: "2026-01-01" };
      const qdrant = await seedStampedCollection([
        { id: "c1", relativePath: "src/a.test.ts", payload: { git: { file: both, chunk: both } } },
      ]);

      await recompute(qdrant, [provider("git", declineTests)]);

      expect(await qdrant.level("c1", "git.file")).toEqual({ skippedAs: "test" });
      expect(await qdrant.level("c1", "git.chunk")).toEqual({ skippedAs: "test" });
    });

    it("writes every stamp when the queue before the scroll never drained — the read may be stale", async () => {
      const qdrant = await seedStampedCollection([{ id: "c1", relativePath: "src/a.test.ts", payload: { git: test } }]);
      vi.spyOn(qdrant, "awaitQueuedUpdates").mockResolvedValue("wait_timeout");

      await recompute(qdrant, [provider("git", declineTests)]);

      expect(qdrant.writes).toContainEqual({ kind: "set", key: "git.file", point: "c1" });
      expect(loggedPhases("RECOMPUTE_SKIP_STAMPS_UNCHANGED")).toEqual([
        expect.objectContaining({ unchangedStamps: 0 }),
      ]);
    });

    it("a run that is not a recompute writes its stamps as before", async () => {
      const qdrant = await seedStampedCollection([{ id: "c1", relativePath: "src/a.test.ts", payload: { git: test } }]);
      const coordinator = new EnrichmentCoordinator(qdrant as never, [provider("git", declineTests)]);
      await coordinator.recomputeEnrichments(STAMPED_COLLECTION, PROJECT_ROOT, ["git"]);
      qdrant.writes.length = 0;

      const run = coordinator.beginRun(
        finalizeOnlyRunSpec({ absolutePath: PROJECT_ROOT, collection: STAMPED_COLLECTION, onlyProviderKeys: ["git"] }),
      );
      coordinator.onChunksStored(run, [
        {
          chunkId: "c1",
          chunk: { content: "", startLine: 1, endLine: 5, metadata: { filePath: `${PROJECT_ROOT}/src/a.test.ts` } },
        } as never,
      ]);
      await coordinator.awaitCompletion(run);

      expect(qdrant.writes).toContainEqual({ kind: "set", key: "git.file", point: "c1" });
      expect(qdrant.writes).toContainEqual({ kind: "set", key: "git.chunk", point: "c1" });
    });
  });

  describe("the retirement as a write", () => {
    it("waits for bounded batches of point ids and reports its counts", async () => {
      const qdrant = await seedStampedCollection(
        Array.from({ length: 2500 }, (_, i) => ({
          id: `c${i}`,
          relativePath: `src/f${i}.ts`,
          payload: { git: stampedAs("policy") },
        })),
      );

      await recompute(qdrant, [provider("git")]);

      expect(qdrant.retireRequests.length).toBeGreaterThan(1);
      expect(qdrant.retireRequests.every((r) => r.points <= 1000 && r.wait === true)).toBe(true);
      expect(loggedPhases("RECOMPUTE_SKIP_STAMP_RETIRE")).toEqual([
        expect.objectContaining({ stampedPoints: 2500, retiredPoints: 2500, durationMs: expect.any(Number) }),
      ]);
    });

    it("reports the phase when there was nothing to retire", async () => {
      const qdrant = await seedStampedCollection([{ id: "c1", relativePath: "src/a.ts" }]);

      await recompute(qdrant, [provider("git")]);

      expect(loggedPhases("RECOMPUTE_SKIP_STAMP_RETIRE")).toEqual([
        expect.objectContaining({ stampedPoints: 0, retiredPoints: 0 }),
      ]);
      expect(qdrant.retireRequests).toEqual([]);
    });

    it("logs a delete that throws and rebuilds anyway", async () => {
      const qdrant = await seedStampedCollection([
        { id: "c1", relativePath: "src/a.ts", payload: { git: stampedAs("policy") } },
      ]);
      vi.spyOn(qdrant, "batchDeletePayload").mockRejectedValue(new Error("qdrant down"));

      await recompute(qdrant, [provider("git")]);

      expect(loggedPhases("RECOMPUTE_SKIP_STAMP_RETIRE_FAILED")).toEqual([
        expect.objectContaining({ error: "qdrant down", retiredPoints: 0 }),
      ]);
      expect(await qdrant.level("c1", "git.file")).toEqual({ ...enriched, skippedAs: "policy" });
    });

    /** A stamped, now owed point; the barrier behind its delete answers `barrier`, the one before the scroll drains. */
    async function recomputeWithDeleteBarrier(barrier: "completed" | "wait_timeout"): Promise<void> {
      const qdrant = await seedStampedCollection([
        { id: "c1", relativePath: "src/a.ts", payload: { git: stampedAs("policy") } },
      ]);
      vi.spyOn(qdrant, "awaitQueuedUpdates").mockResolvedValueOnce("completed").mockResolvedValue(barrier);
      await recompute(qdrant, [provider("git")]);
      expect(await qdrant.level("c1", "git.file")).toEqual(enriched);
    }

    it("a delete still queued when the barrier's budget is spent is logged as failed, not as success", async () => {
      await recomputeWithDeleteBarrier("wait_timeout");
      expect(loggedPhases("RECOMPUTE_SKIP_STAMP_RETIRE_FAILED")).toEqual([
        expect.objectContaining({ error: expect.stringContaining("timedOut") }),
      ]);
      expect(loggedPhases("RECOMPUTE_SKIP_STAMP_RETIRE")).toHaveLength(0);
    });

    it("a delete the barrier confirms counts as applied", async () => {
      await recomputeWithDeleteBarrier("completed");
      expect(loggedPhases("RECOMPUTE_SKIP_STAMP_RETIRE_FAILED")).toHaveLength(0);
      expect(loggedPhases("RECOMPUTE_SKIP_STAMP_RETIRE")).toEqual([expect.objectContaining({ retiredPoints: 1 })]);
    });

    it("retires every owed point when the queue before the scroll never drained — a stamp may still be queued", async () => {
      const qdrant = await seedStampedCollection([{ id: "c1", relativePath: "src/a.ts" }]);
      vi.spyOn(qdrant, "awaitQueuedUpdates").mockResolvedValue("wait_timeout");

      await recompute(qdrant, [provider("git")]);

      expect(qdrant.writes.slice(0, 2)).toEqual([
        { kind: "delete", key: "git.file.skippedAs", point: "c1" },
        { kind: "delete", key: "git.chunk.skippedAs", point: "c1" },
      ]);
    });
  });
});
