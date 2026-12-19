/**
 * A failed collection-completion hook is visible in the run outcome (bd
 * tea-rags-mcp-n6n3c).
 *
 * Live 2026-12-20: `DocReferenceBuilder` threw a DuckDB FATAL at collection
 * completion during `--force-enrichments codegraph --json`, and the result read
 * `outcome: {measured: true, failed: [], degraded: []}` — the only trace was a
 * stderr line. Hooks stay best-effort (the run never fails because of one), but
 * the provider's terminal file marker is downgraded to `degraded`, so every
 * reader of the markers — `get_index_status`, the `--json` outcome — sees it.
 *
 * Invariants under test:
 *   - a throwing hook leaves `codegraph.symbols` degraded with the hook's name
 *     and message, the run's runId and counts kept; `failed` stays empty;
 *   - a provider whose `completeCollection` itself throws is degraded the same way;
 *   - succeeding hooks leave the marker, and the outcome, untouched;
 *   - a marker that is not terminal (a newer run is open) is left alone.
 */

import { describe, expect, it, vi } from "vitest";

import { deriveEnrichmentOutcome } from "../../../../../../src/cli/index-progress/worker.js";
import { EnrichmentCoordinator } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/coordinator.js";
import { mapMarkerToHealth } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/health-mapper.js";

const PROVIDER_KEY = "codegraph.symbols";

/** In-memory INDEXING_METADATA point: `getPoint` + keyed `batchSetPayload` (subtree replace). */
function markerQdrant(enrichment: Record<string, unknown>) {
  const payload: Record<string, unknown> = { enrichment };
  return {
    payload,
    getPoint: vi.fn(async () => ({ id: 1, payload })),
    batchSetPayload: vi.fn(
      async (_coll: string, ops: { payload: Record<string, unknown>; key: string }[]): Promise<string> => {
        for (const op of ops) {
          const segments = op.key.split(".");
          let cur = payload;
          for (const seg of segments.slice(0, -1)) {
            cur[seg] ??= {};
            cur = cur[seg] as Record<string, unknown>;
          }
          cur[segments[segments.length - 1]] = op.payload;
        }
        return "completed";
      },
    ),
  };
}

function terminalMarkers(fileStatus = "completed") {
  return {
    _run: { runId: "run-1", startedAt: new Date().toISOString(), providers: [PROVIDER_KEY] },
    codegraph: {
      symbols: {
        file: {
          runId: "run-1",
          status: fileStatus,
          durationMs: 42,
          unenrichedChunks: 0,
          matchedFiles: 7,
          missedFiles: 0,
        },
        chunk: { runId: "run-1", status: "completed", durationMs: 40, unenrichedChunks: 0 },
      },
    },
  };
}

function makeProvider(overrides: Record<string, unknown>) {
  return {
    key: PROVIDER_KEY,
    signals: [],
    derivedSignals: [],
    filters: [],
    presets: [],
    resolveRoot: vi.fn((p: string) => p),
    buildFileSignals: vi.fn().mockResolvedValue(new Map()),
    buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
    ...overrides,
  } as never;
}

function makeExecutor() {
  return {
    runFileBatch: vi.fn().mockResolvedValue(new Map()),
    runFileSignalsStreaming: vi.fn().mockResolvedValue(new Map()),
    runChunkSignals: vi.fn().mockResolvedValue(new Map()),
    runFinalize: vi.fn().mockResolvedValue(new Map()),
    releaseRun: vi.fn().mockResolvedValue(undefined),
  } as never;
}

function outcomeOf(qdrant: ReturnType<typeof markerQdrant>) {
  const enrichment = mapMarkerToHealth(qdrant.payload.enrichment as never, [PROVIDER_KEY]);
  return { enrichment, outcome: deriveEnrichmentOutcome({ enrichment } as never) };
}

async function complete(qdrant: ReturnType<typeof markerQdrant>, provider: unknown): Promise<void> {
  const coordinator = new EnrichmentCoordinator(qdrant as never, [provider as never], undefined, makeExecutor());
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  try {
    await expect(coordinator.runCollectionCompletion("/repo", "code_x_v3" as never)).resolves.toBeUndefined();
  } finally {
    stderr.mockRestore();
  }
}

describe("EnrichmentCoordinator — a failed completion hook surfaces in the outcome (bd tea-rags-mcp-n6n3c)", () => {
  it("degrades the provider's terminal file marker with the hook's name and message", async () => {
    const qdrant = markerQdrant(terminalMarkers());
    const provider = makeProvider({
      completeCollection: vi.fn().mockResolvedValue(undefined),
      takeCollectionCompletionFailures: vi.fn(() => ["doc-references: FATAL Error: database has been invalidated"]),
    });

    await complete(qdrant, provider);

    const { enrichment, outcome } = outcomeOf(qdrant);
    expect(outcome).toEqual({ failed: [], degraded: [PROVIDER_KEY] });
    expect(enrichment?.[PROVIDER_KEY].file).toMatchObject({
      status: "degraded",
      degradedReason: "completion-hook-failed",
      matchedFiles: 7,
    });
    expect(enrichment?.[PROVIDER_KEY].file.message).toContain(
      "doc-references: FATAL Error: database has been invalidated",
    );
    expect(enrichment?.[PROVIDER_KEY].chunk.status).toBe("healthy");
  });

  it("degrades the marker when the provider's completion itself throws", async () => {
    const qdrant = markerQdrant(terminalMarkers());
    const provider = makeProvider({ completeCollection: vi.fn().mockRejectedValue(new Error("daemon gone")) });

    await complete(qdrant, provider);

    const { enrichment, outcome } = outcomeOf(qdrant);
    expect(outcome).toEqual({ failed: [], degraded: [PROVIDER_KEY] });
    expect(enrichment?.[PROVIDER_KEY].file.message).toContain("daemon gone");
  });

  it("leaves the marker and the outcome untouched when every hook succeeds", async () => {
    const qdrant = markerQdrant(terminalMarkers());
    const provider = makeProvider({
      completeCollection: vi.fn().mockResolvedValue(undefined),
      takeCollectionCompletionFailures: vi.fn(() => []),
    });

    await complete(qdrant, provider);

    expect(qdrant.batchSetPayload).not.toHaveBeenCalled();
    expect(outcomeOf(qdrant).outcome).toEqual({ failed: [], degraded: [] });
  });

  it("leaves a non-terminal marker alone — a newer run owns it", async () => {
    const qdrant = markerQdrant(terminalMarkers("in_progress"));
    const provider = makeProvider({
      completeCollection: vi.fn().mockResolvedValue(undefined),
      takeCollectionCompletionFailures: vi.fn(() => ["doc-references: boom"]),
    });

    await complete(qdrant, provider);

    expect(qdrant.batchSetPayload).not.toHaveBeenCalled();
  });
});
