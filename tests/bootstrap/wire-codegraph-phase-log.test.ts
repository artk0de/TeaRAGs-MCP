/**
 * `wireCodegraph` hands the codegraph deps a phase log backed by the pipeline
 * debug logger (bd tea-rags-mcp-msbg7), so the main-thread provider and its
 * collection-completion hooks record their `PHASE:` lines into the pipeline log
 * file rather than to stderr alone.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppConfig, getZodConfig } from "../../src/bootstrap/config/index.js";
import { wireCodegraph } from "../../src/bootstrap/factory.js";
import { initDebugLogger, pipelineLog } from "../../src/core/domains/ingest/pipeline/infra/debug-log/index.js";
import type { CollectionRegistry } from "../../src/core/domains/maintenance/registry/index.js";
import { setDebug } from "../../src/core/primitives/diagnostics/debug-flag.js";

let base: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "wire-codegraph-phase-log-"));
});

afterEach(() => {
  setDebug(false);
  vi.restoreAllMocks();
  rmSync(base, { recursive: true, force: true });
});

function wire() {
  const zodConfig = {
    core: { debug: true },
    codegraph: {
      enabled: true,
      dbMemoryLimit: "2GB",
      dbThreads: 2,
      customExcludePatterns: [],
      ambiguousResolveMode: "strict",
      residual: {
        kevUrls: undefined,
        kevThreshold: 0.7,
        concurrency: 96,
        menuLimit: 40,
        minMenu: 4,
        retentionDays: 180,
      },
      rustDriver: { enabled: true, timeoutSec: 3600, maxRssMb: 12_288 },
    },
  } as unknown as ReturnType<typeof getZodConfig>;
  const config = { paths: { appData: join(base, "app-data") } } as unknown as AppConfig;
  const ctx = wireCodegraph(config, zodConfig, {} as CollectionRegistry);
  expect(ctx).toBeDefined();
  return ctx!;
}

describe("wireCodegraph — pipeline phase log", () => {
  it("injects a phase log whose records land in the pipeline log file", () => {
    setDebug(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    initDebugLogger({
      logsDir: join(base, "logs"),
      getConfigDump: () => ({}),
      getConcurrency: () => ({ pipelineConcurrency: 1, chunkerPoolSize: 4, gitChunkConcurrency: 10 }),
    });
    const ctx = wire();

    expect(ctx.deps.phaseLog).toBeDefined();
    ctx.deps.phaseLog!.phase("CODEGRAPH_WIRING_PROBE", { probe: 1 });

    const logPath = pipelineLog.getLogPath();
    expect(logPath).not.toBeNull();
    expect(existsSync(logPath!)).toBe(true);
    expect(readFileSync(logPath!, "utf8")).toContain('[Codegraph] PHASE: CODEGRAPH_WIRING_PROBE | {"probe":1}');
  });
});
