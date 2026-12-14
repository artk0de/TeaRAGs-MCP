/**
 * Managed llama-server pool health in `infraHealth` (bd tea-rags-mcp-lfs8e.8):
 * the facade reads the process pool runtime for the provider's model and
 * reports it under `infraHealth.embedding.llamaServerPool`; get_index_status
 * text, the index `--json` and the prime digest render the same state.
 */

import { describe, expect, it, vi } from "vitest";

import { formatIndexStatusJson } from "../../../src/cli/index-progress/status-format.js";
import { IngestFacade } from "../../../src/core/api/internal/facades/ingest-facade.js";
import { formatInfraHealth } from "../../../src/core/api/tools/code/register-status-tools.js";
import type { LlamaServerPoolHealth } from "../../../src/core/contracts/types/llama-server-pool-health.js";
import type { IndexStatus } from "../../../src/core/types.js";
import { formatFullDigest } from "../../../src/mcp/resources/project/digest.js";
import type { ProjectDigestData } from "../../../src/mcp/resources/project/types.js";

const failed: LlamaServerPoolHealth = {
  model: "model-b",
  state: "failed",
  failure: "checksum",
  message: "llama-server pool for model-b failed (checksum): sha mismatch",
  hint: "Re-run `tea-rags llama-server ensure --model model-b`",
};

function facadeWith(read: (model: string) => LlamaServerPoolHealth | undefined) {
  return new IngestFacade({
    qdrant: {
      collectionExists: vi.fn().mockResolvedValue(false),
      listCollections: vi.fn().mockResolvedValue([]),
      checkHealth: vi.fn().mockResolvedValue(true),
      getCollectionInfo: vi.fn(),
      aliases: { listAliases: vi.fn().mockResolvedValue([]) },
      url: "http://localhost:6333",
      getServerVersion: vi.fn().mockResolvedValue(undefined),
      getCollectionDiskBytes: vi.fn().mockResolvedValue(undefined),
    } as any,
    embeddings: {
      embed: vi.fn(),
      checkHealth: vi.fn().mockResolvedValue(false),
      getProviderName: vi.fn().mockReturnValue("llama-server"),
      getModel: vi.fn().mockReturnValue("model-b"),
    } as any,
    config: {} as any,
    trajectoryConfig: { enableGitMetadata: false },
    blobReaderFactory: vi.fn() as any,
    llamaServerPoolHealth: { readLlamaServerPoolHealth: vi.fn(read) },
  });
}

function statusWith(health?: LlamaServerPoolHealth): IndexStatus {
  return {
    isIndexed: true,
    status: "indexed",
    collectionName: "code_abc",
    filesCount: 1,
    chunksCount: 1,
    infraHealth: {
      qdrant: { available: true, url: "http://127.0.0.1:6333", status: "green", optimizerStatus: "ok" },
      embedding: {
        available: health === undefined,
        provider: "llama-server",
        ...(health ? { llamaServerPool: health } : {}),
      },
    },
  };
}

function digestOf(status: IndexStatus): string {
  const data = {
    path: "/repo",
    projectName: null,
    status,
    metrics: null,
  } as unknown as ProjectDigestData;
  return formatFullDigest(data, new Date("2026-12-15T00:00:00Z"));
}

describe("infraHealth.embedding.llamaServerPool", () => {
  it("the facade reports the pool health of the provider's model", async () => {
    const read = vi.fn(() => failed);
    const status = await facadeWith(read).getIndexStatus("/tmp/test-project-lfs8e");
    expect(read).toHaveBeenCalledWith("model-b");
    expect(status.infraHealth?.embedding.llamaServerPool).toEqual(failed);
  });

  it("the facade reports nothing when the pool is healthy (negative)", async () => {
    const status = await facadeWith(() => undefined).getIndexStatus("/tmp/test-project-lfs8e");
    expect(status.infraHealth?.embedding).not.toHaveProperty("llamaServerPool");
  });

  it("get_index_status text names the model, the failure kind and the hint", () => {
    const text = formatInfraHealth(statusWith(failed).infraHealth!);
    expect(text).toContain("model-b");
    expect(text).toContain("checksum");
    expect(text).toContain(failed.hint);
  });

  it("get_index_status text shows the provisioning phase and percent", () => {
    const text = formatInfraHealth(
      statusWith({
        model: "model-b",
        state: "provisioning",
        phase: "downloading",
        percent: 42,
        message: "llama-server pool for model-b: downloading 42%",
      }).infraHealth!,
    );
    expect(text).toContain("downloading");
    expect(text).toContain("42%");
  });

  it("get_index_status text has no pool line when healthy (negative)", () => {
    expect(formatInfraHealth(statusWith().infraHealth!)).not.toContain("llama-server pool");
  });

  it("index --json carries the pool health under infraHealth.embedding", () => {
    const json = formatIndexStatusJson(statusWith(failed), { path: "/repo" }) as {
      infraHealth: { embedding: Record<string, unknown> };
    };
    expect(json.infraHealth.embedding.llamaServerPool).toEqual(failed);
    const healthy = formatIndexStatusJson(statusWith(), { path: "/repo" }) as {
      infraHealth: { embedding: Record<string, unknown> };
    };
    expect(healthy.infraHealth.embedding).not.toHaveProperty("llamaServerPool");
  });

  it("prime renders the failure with its kind and hint", () => {
    const digest = digestOf(statusWith(failed));
    expect(digest).toContain("## Infra");
    expect(digest).toContain("model-b");
    expect(digest).toContain("checksum");
    expect(digest).toContain(failed.hint);
  });

  it("prime renders a degraded pool even when the endpoint answers", () => {
    const status = statusWith({
      model: "model-b",
      state: "degraded",
      phase: "downloading",
      message: "llama-server provisioning model-b: attempt 1/3 failed (ECONNRESET)",
    });
    status.infraHealth!.embedding.available = true;
    expect(digestOf(status)).toContain("ECONNRESET");
  });

  it("prime has no pool line when healthy (negative)", () => {
    const status = statusWith();
    status.infraHealth!.embedding.available = true;
    expect(digestOf(status)).not.toContain("llama-server pool");
  });
});
