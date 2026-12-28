import { describe, expect, it } from "vitest";

import { formatIndexStatus, formatIndexStatusJson } from "../../../src/cli/index-progress/status-format.js";
import { createColorizer } from "../../../src/cli/infra/color.js";
import type { IndexStatus } from "../../../src/core/api/public/index.js";

const plain = createColorizer({ env: {}, isTTY: false });

const baseStatus: IndexStatus = {
  isIndexed: true,
  status: "indexed",
  collectionName: "code_abc",
  filesCount: 120,
  chunksCount: 3400,
  languages: ["typescript", "markdown"],
  embeddingModel: "jina-v2",
};

describe("formatIndexStatus", () => {
  it("renders core index fields", () => {
    const out = formatIndexStatus(baseStatus, plain);
    expect(out).toContain("indexed");
    expect(out).toContain("code_abc");
    expect(out).toContain("3400");
    expect(out).toContain("120");
    expect(out).toContain("jina-v2");
    expect(out).toContain("typescript");
  });

  it("emits no ANSI escape codes with the plain colorizer", () => {
    const out = formatIndexStatus(baseStatus, plain);
    expect(out).not.toContain("\x1b");
  });

  it("renders per-provider enrichment health", () => {
    const out = formatIndexStatus(
      {
        ...baseStatus,
        enrichment: {
          git: { file: { status: "healthy" }, chunk: { status: "healthy" } },
          "codegraph.symbols": {
            file: { status: "in_progress" },
            chunk: { status: "failed", message: "spill write failed" },
          },
        },
      },
      plain,
    );
    expect(out).toContain("git");
    expect(out).toContain("codegraph.symbols");
    expect(out).toContain("healthy");
    expect(out).toContain("in_progress");
    expect(out).toContain("failed");
    expect(out).toContain("spill write failed");
  });

  it("handles a not_indexed status without throwing", () => {
    const out = formatIndexStatus({ isIndexed: false, status: "not_indexed" }, plain);
    expect(out).toContain("not_indexed");
  });

  it("renders project name, qdrant health, counts, size and enrichment metrics", () => {
    const status: IndexStatus = {
      ...baseStatus,
      infraHealth: {
        qdrant: { available: true, url: "http://localhost:6333", status: "green", indexSizeBytes: 1048576 },
        embedding: { available: true, provider: "jina" },
      },
      enrichmentMetrics: {
        prefetchDurationMs: 100,
        streamingApplies: 5,
        flushApplies: 2,
        chunkChurnDurationMs: 50,
        totalDurationMs: 300,
        matchedFiles: 80,
        missedFiles: 10,
        missedPathSamples: [],
      },
    };
    const out = formatIndexStatus(status, plain, { projectName: "tea-rags", path: "/x" });
    expect(out).toContain("project:    tea-rags");
    expect(out).toMatch(/qdrant:\s+(green|yellow|red)/);
    expect(out).toContain("chunks:");
    expect(out).toContain("size:");
    expect(out).toMatch(/matched\s+80/);
  });

  it("falls back to path when no projectName", () => {
    const out = formatIndexStatus(baseStatus, plain, { path: "/my/project" });
    expect(out).toContain("path:       /my/project");
  });

  it("omits size line when indexSizeBytes is absent", () => {
    const out = formatIndexStatus(baseStatus, plain, { projectName: "p" });
    expect(out).not.toContain("size:");
  });

  it("renders yellow qdrant status with warn color word", () => {
    const status: IndexStatus = {
      ...baseStatus,
      infraHealth: {
        qdrant: { available: true, url: "http://localhost:6333", status: "yellow" },
        embedding: { available: true, provider: "jina" },
      },
    };
    const out = formatIndexStatus(status, plain);
    expect(out).toContain("yellow");
  });

  it("renders red qdrant status with alert color word", () => {
    const status: IndexStatus = {
      ...baseStatus,
      infraHealth: {
        qdrant: { available: true, url: "http://localhost:6333", status: "red" },
        embedding: { available: true, provider: "jina" },
      },
    };
    const out = formatIndexStatus(status, plain);
    expect(out).toContain("red");
  });

  it("renders size in KB for small sizes", () => {
    const out = formatIndexStatus(
      {
        ...baseStatus,
        infraHealth: {
          qdrant: { available: true, url: "http://localhost:6333", indexSizeBytes: 2048 },
          embedding: { available: true, provider: "jina" },
        },
      },
      plain,
    );
    expect(out).toContain("KB");
  });

  it("renders size in GB for very large sizes", () => {
    const out = formatIndexStatus(
      {
        ...baseStatus,
        infraHealth: {
          qdrant: { available: true, url: "http://localhost:6333", indexSizeBytes: 2 * 1024 * 1024 * 1024 },
          embedding: { available: true, provider: "jina" },
        },
      },
      plain,
    );
    expect(out).toContain("GB");
  });

  it("renders codegraph size line when codegraphSizeBytes is present", () => {
    const out = formatIndexStatus({ ...baseStatus, indexSizeBytes: 1048576, codegraphSizeBytes: 14680064 }, plain);
    expect(out).toContain("codegraph:");
    expect(out).toContain("MB");
  });

  it("omits codegraph line when codegraphSizeBytes is absent", () => {
    const out = formatIndexStatus({ ...baseStatus, indexSizeBytes: 1048576 }, plain);
    expect(out).not.toContain("codegraph:");
  });
});

describe("formatIndexStatusJson", () => {
  it("passes embedding endpoint state through to the JSON report", () => {
    const status: IndexStatus = {
      ...baseStatus,
      infraHealth: {
        qdrant: { available: true, url: "http://localhost:6333" },
        embedding: {
          available: true,
          provider: "ollama",
          url: "http://192.168.1.71:11434",
          primaryAvailable: true,
          fallbackUrl: "http://localhost:11434",
          fallbackAvailable: false,
          activeUrl: "http://localhost:11434",
        },
      },
    };
    const o = formatIndexStatusJson(status, { path: "/p" }) as {
      infraHealth: { embedding: Record<string, unknown> };
    };
    expect(o.infraHealth.embedding).toEqual({
      available: true,
      provider: "ollama",
      url: "http://192.168.1.71:11434",
      primaryAvailable: true,
      fallbackUrl: "http://localhost:11434",
      fallbackAvailable: false,
      activeUrl: "http://localhost:11434",
    });
  });

  it("carries the unavailable reasons into the infraHealth JSON (bd fembu)", () => {
    const status: IndexStatus = {
      ...baseStatus,
      infraHealth: {
        qdrant: { available: true, url: "http://localhost:6333" },
        embedding: {
          available: false,
          provider: "llama-server",
          url: "http://192.168.1.71:8081",
          primaryAvailable: false,
          primaryUnavailableReason: "EHOSTUNREACH: host unreachable",
          fallbackUrl: "http://127.0.0.1:8080",
          fallbackAvailable: false,
          fallbackUnavailableReason: "port 8080 is held by a non-llama-server process",
        },
      },
    };
    const o = formatIndexStatusJson(status, { path: "/p" }) as {
      infraHealth: { embedding: Record<string, unknown> };
    };
    expect(o.infraHealth.embedding.primaryUnavailableReason).toBe("EHOSTUNREACH: host unreachable");
    expect(o.infraHealth.embedding.fallbackUnavailableReason).toBe("port 8080 is held by a non-llama-server process");
  });

  it("carries the settled embedding batch size and concurrency into the JSON (bd tea-rags-mcp-7ju66)", () => {
    const throughputTune = {
      batchSize: 64,
      concurrency: 1,
      charsPerSecond: 81_000,
      settledAt: "2026-10-02T00:00:00.000Z",
    };
    const status: IndexStatus = {
      ...baseStatus,
      infraHealth: {
        qdrant: { available: true, url: "http://localhost:6333" },
        embedding: { available: true, provider: "ollama", activeUrl: "http://localhost:11434", throughputTune },
      },
    };
    const o = formatIndexStatusJson(status, { path: "/p" }) as {
      infraHealth: { embedding: Record<string, unknown> };
    };
    expect(o.infraHealth.embedding.throughputTune).toEqual(throughputTune);
  });

  it("carries the run's producer-starvation verdict into the JSON (bd tea-rags-mcp-y1ynz)", () => {
    const producerStarvation = { formedBatches: 40, starvedBatches: 31, producerStarved: true };
    const status: IndexStatus = {
      ...baseStatus,
      infraHealth: {
        qdrant: { available: true, url: "http://localhost:6333" },
        embedding: { available: true, provider: "llama-server", producerStarvation },
      },
    };
    const o = formatIndexStatusJson(status, { path: "/p" }) as {
      infraHealth: { embedding: Record<string, unknown> };
    };
    expect(o.infraHealth.embedding.producerStarvation).toEqual(producerStarvation);
  });

  it("returns a stable machine object with expected shape", () => {
    const status: IndexStatus = {
      ...baseStatus,
      indexSizeBytes: 2097152,
      enrichmentMetrics: {
        prefetchDurationMs: 200,
        streamingApplies: 3,
        flushApplies: 1,
        chunkChurnDurationMs: 60,
        totalDurationMs: 500,
        matchedFiles: 100,
        missedFiles: 5,
        missedPathSamples: ["a/b.ts"],
      },
    };
    const o = formatIndexStatusJson(status, { path: "/x", projectName: "tea-rags", overallMs: 4200 });
    expect(o).toMatchObject({ projectName: "tea-rags", status: status.status, overallMs: 4200 });
  });

  it("contains no ANSI escape codes", () => {
    const o = formatIndexStatusJson(baseStatus, { path: "/x", projectName: "p", overallMs: 100 });
    const s = JSON.stringify(o);
    expect(s).not.toContain("\x1b");
  });

  it("includes indexSizeBytes and enrichmentMetrics when present", () => {
    const status: IndexStatus = {
      ...baseStatus,
      infraHealth: {
        qdrant: { available: true, url: "http://localhost:6333", indexSizeBytes: 512 },
        embedding: { available: true, provider: "jina" },
      },
      enrichmentMetrics: {
        prefetchDurationMs: 10,
        streamingApplies: 1,
        flushApplies: 0,
        chunkChurnDurationMs: 5,
        totalDurationMs: 50,
        matchedFiles: 20,
        missedFiles: 2,
        missedPathSamples: [],
      },
    };
    const o = formatIndexStatusJson(status, { path: "/p" }) as Record<string, unknown>;
    expect((o.infraHealth as { qdrant: { indexSizeBytes?: number } }).qdrant.indexSizeBytes).toBe(512);
    expect(o.enrichmentMetrics).toBeDefined();
  });

  it("carries the per-step durations of the enrichment run, and no key for a run that timed none", () => {
    const enrichmentMetrics = {
      prefetchDurationMs: 0,
      streamingApplies: 0,
      flushApplies: 0,
      chunkChurnDurationMs: 0,
      totalDurationMs: 50,
      matchedFiles: 0,
      missedFiles: 0,
      missedPathSamples: [],
    };
    const report = (metrics: IndexStatus["enrichmentMetrics"]) =>
      formatIndexStatusJson({ ...baseStatus, enrichmentMetrics: metrics }, { path: "/p" }) as {
        enrichmentMetrics: Record<string, unknown>;
      };

    const stepDurationsMs = { recomputeScroll: 7, statsRefresh: 40 };
    expect(report({ ...enrichmentMetrics, stepDurationsMs }).enrichmentMetrics.stepDurationsMs).toEqual(
      stepDurationsMs,
    );
    expect(report(enrichmentMetrics).enrichmentMetrics).not.toHaveProperty("stepDurationsMs");
  });

  it("omits indexSizeBytes when absent", () => {
    const o = formatIndexStatusJson(baseStatus, { path: "/p" }) as Record<string, unknown>;
    expect(o.indexSizeBytes).toBeUndefined();
  });

  it("includes codegraphSizeBytes when present", () => {
    const status: IndexStatus = { ...baseStatus, codegraphSizeBytes: 14680064 };
    const o = formatIndexStatusJson(status, { path: "/p" }) as Record<string, unknown>;
    expect(o.codegraphSizeBytes).toBe(14680064);
  });

  it("omits codegraphSizeBytes when absent", () => {
    const o = formatIndexStatusJson(baseStatus, { path: "/p" }) as Record<string, unknown>;
    expect(o.codegraphSizeBytes).toBeUndefined();
  });

  it("includes infraHealth when present", () => {
    const status: IndexStatus = {
      ...baseStatus,
      infraHealth: {
        qdrant: { available: true, url: "http://localhost:6333", status: "green" },
        embedding: { available: true, provider: "jina" },
      },
    };
    const o = formatIndexStatusJson(status, { path: "/p" }) as Record<string, unknown>;
    expect(o.infraHealth).toBeDefined();
  });

  it("includes enrichmentHealth when enrichment is present", () => {
    const status: IndexStatus = {
      ...baseStatus,
      enrichment: { git: { file: { status: "healthy" }, chunk: { status: "healthy" } } },
    };
    const o = formatIndexStatusJson(status, { path: "/p" }) as Record<string, unknown>;
    expect(o.enrichmentHealth).toBeDefined();
  });

  it("omits phases key when phases object is empty", () => {
    const o = formatIndexStatusJson(baseStatus, { path: "/p", phases: {} }) as Record<string, unknown>;
    expect(o.phases).toBeUndefined();
  });

  it("includes phases key when phases object has entries", () => {
    const o = formatIndexStatusJson(baseStatus, {
      path: "/p",
      phases: { embedding: 1200, enrichment: 2300 },
    }) as Record<string, unknown>;
    expect(o.phases).toBeDefined();
    expect(o.phases).toEqual({ embedding: 1200, enrichment: 2300 });
  });
});

describe("formatIndexStatusJson — enrichment outcome reporting (3h0wx)", () => {
  it("emits the outcome key with measured:false when no outcome was ever observed", () => {
    const o = formatIndexStatusJson(baseStatus, { path: "/p" }) as Record<string, unknown>;
    // The key must be PRESENT — its absence is the defect: a consumer reading
    // `outcome?.failed` on a detached run gets undefined, indistinguishable
    // from "nothing failed" on a run that actually waited.
    expect(Object.keys(o)).toContain("outcome");
    expect(o.outcome).toEqual({ measured: false });
  });

  it("reports measured:true with empty arrays when enrichment completed cleanly", () => {
    const o = formatIndexStatusJson(baseStatus, {
      path: "/p",
      outcome: { failed: [], degraded: [] },
    }) as Record<string, unknown>;
    expect(o.outcome).toEqual({ measured: true, failed: [], degraded: [] });
  });

  it("distinguishes a measured-and-clean run from a run that measured nothing", () => {
    const clean = formatIndexStatusJson(baseStatus, {
      path: "/p",
      outcome: { failed: [], degraded: [] },
    }) as Record<string, unknown>;
    const unmeasured = formatIndexStatusJson(baseStatus, { path: "/p" }) as Record<string, unknown>;
    expect(clean.outcome).not.toEqual(unmeasured.outcome);
  });

  it("carries real failures and degradations through under measured:true", () => {
    const o = formatIndexStatusJson(baseStatus, {
      path: "/p",
      outcome: { failed: ["git"], degraded: ["codegraph.symbols"] },
    }) as Record<string, unknown>;
    expect(o.outcome).toEqual({
      measured: true,
      failed: ["git"],
      degraded: ["codegraph.symbols"],
    });
  });

  it("leaves the human render free of any outcome wording", () => {
    const out = formatIndexStatus(baseStatus, plain, { projectName: "tea-rags" });
    expect(out).not.toContain("measured");
    expect(out).not.toContain("outcome");
  });
});
