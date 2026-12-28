/**
 * Per-step durations in the metrics of an enrichment run (bd
 * tea-rags-mcp-pb435): a step that became slow must be visible in the run's
 * report, without reading the pipeline log.
 */
import { describe, expect, it, vi } from "vitest";

import { EnrichmentCoordinator } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/coordinator.js";
import { finalizeOnlyRunSpec } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/run-spec.js";
import { PROJECT_ROOT, provider, seedStampedCollection, STAMPED_COLLECTION } from "./__helpers__/stamped-collection.js";

const COMPLETION_STEPS = [
  "fileDrain",
  "fileFinalize",
  "backfillAwait",
  "fileMarkers",
  "chunkDrain",
  "deferredChunk",
  "chunkMarkers",
  "collectionCompletion",
];

async function coordinatorOver(extra: Parameters<typeof provider>[2] = {}): Promise<EnrichmentCoordinator> {
  const qdrant = await seedStampedCollection([{ id: "c1", relativePath: "src/a.ts", payload: {} }]);
  return new EnrichmentCoordinator(qdrant as never, [provider("git", undefined, extra)]);
}

describe("per-step durations of an enrichment run", () => {
  it("a recompute reports its own steps and those of its completion, in the order they ran", async () => {
    const coordinator = await coordinatorOver();

    const metrics = await coordinator.recomputeEnrichments(STAMPED_COLLECTION, PROJECT_ROOT, ["git"]);

    expect(Object.keys(metrics.stepDurationsMs ?? {})).toEqual([
      "queuedWritesAwait",
      "recomputeScroll",
      "skipStampRetire",
      ...COMPLETION_STEPS,
    ]);
  });

  it("attributes the time to the step that spent it", async () => {
    const realNow = Date.now.bind(Date);
    let skippedMs = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + skippedMs);
    try {
      const coordinator = await coordinatorOver({
        completeCollection: async () => {
          skippedMs += 3_600_000;
        },
      });

      const { stepDurationsMs = {} } = await coordinator.recomputeEnrichments(STAMPED_COLLECTION, PROJECT_ROOT, [
        "git",
      ]);

      const slowSteps = Object.keys(stepDurationsMs).filter((step) => stepDurationsMs[step] >= 3_600_000);
      expect(slowSteps).toEqual(["collectionCompletion"]);
    } finally {
      clock.mockRestore();
    }
  });

  it("two overlapping runs each report only their own steps", async () => {
    const coordinator = await coordinatorOver();
    const begin = () =>
      coordinator.beginRun(finalizeOnlyRunSpec({ absolutePath: PROJECT_ROOT, collection: STAMPED_COLLECTION }));
    const first = begin();
    const second = begin();

    const [a, b] = await Promise.all([coordinator.awaitCompletion(first), coordinator.awaitCompletion(second)]);

    expect(Object.keys(a.stepDurationsMs ?? {})).toEqual(COMPLETION_STEPS);
    expect(Object.keys(b.stepDurationsMs ?? {})).toEqual(COMPLETION_STEPS);
    expect(a.stepDurationsMs).not.toBe(b.stepDurationsMs);
  });
});
