/**
 * An unparseable collection embedding stamp in `infraHealth` (bd tea-rags-mcp-csprg):
 * the facade reads the failure through an injected reader and reports it under
 * `infraHealth.embeddingStamp`; get_index_status text and the index `--json`
 * render the same state.
 */

import { describe, expect, it, vi } from "vitest";

import { formatIndexStatusJson } from "../../../src/cli/index-progress/status-format.js";
import { IngestFacade } from "../../../src/core/api/internal/facades/ingest-facade.js";
import { formatInfraHealth } from "../../../src/core/api/tools/code/register-status-tools.js";
import type {
  EmbeddingStampHealth,
  EmbeddingStampHealthReader,
} from "../../../src/core/contracts/types/embedding-stamp-health.js";
import type { IndexStatus } from "../../../src/core/types.js";

const invalid: EmbeddingStampHealth = {
  status: "invalid",
  message: "code_abc: the registry stamp does not resolve, searching with the process default embedding — bad url",
  hint: "Fix the value named above in the project's registry env.",
};

function facadeWith(embeddingStampFailure?: EmbeddingStampHealthReader) {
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
      checkHealth: vi.fn().mockResolvedValue(true),
      getProviderName: vi.fn().mockReturnValue("ollama"),
      getModel: vi.fn().mockReturnValue("model-a"),
    } as any,
    config: {} as any,
    trajectoryConfig: { enableGitMetadata: false },
    blobReaderFactory: vi.fn() as any,
    ...(embeddingStampFailure ? { embeddingStampFailure } : {}),
  });
}

function statusWith(health?: EmbeddingStampHealth): IndexStatus {
  return {
    isIndexed: true,
    status: "indexed",
    collectionName: "code_abc",
    filesCount: 1,
    chunksCount: 1,
    infraHealth: {
      qdrant: { available: true, url: "http://127.0.0.1:6333", status: "green", optimizerStatus: "ok" },
      embedding: { available: true, provider: "ollama" },
      ...(health ? { embeddingStamp: health } : {}),
    },
  };
}

describe("infraHealth.embeddingStamp", () => {
  it("the facade reports a failing stamp with message and hint", async () => {
    const read = vi.fn(() => ({ message: invalid.message, hint: invalid.hint }));
    const status = await facadeWith(read).getIndexStatus("/tmp/test-project-csprg");
    expect(read).toHaveBeenCalledOnce();
    expect(status.infraHealth?.embeddingStamp).toEqual(invalid);
  });

  it("the facade reports a failure without a hint as message only", async () => {
    const status = await facadeWith(() => ({ message: "bad" })).getIndexStatus("/tmp/test-project-csprg");
    expect(status.infraHealth?.embeddingStamp).toEqual({ status: "invalid", message: "bad" });
  });

  it("the facade reports nothing when the stamp is healthy (negative)", async () => {
    const status = await facadeWith(() => undefined).getIndexStatus("/tmp/test-project-csprg");
    expect(status.infraHealth).not.toHaveProperty("embeddingStamp");
  });

  it("the facade reports nothing when no reader is wired (negative)", async () => {
    const status = await facadeWith().getIndexStatus("/tmp/test-project-csprg");
    expect(status.infraHealth).not.toHaveProperty("embeddingStamp");
  });

  it("get_index_status text shows one embedding stamp line with the hint", () => {
    const text = formatInfraHealth(statusWith(invalid).infraHealth!);
    expect(text).toContain(`embedding stamp: invalid — ${invalid.message} (${invalid.hint})`);
  });

  it("get_index_status text has no stamp line when healthy (negative)", () => {
    expect(formatInfraHealth(statusWith().infraHealth!)).not.toContain("embedding stamp");
  });

  it("index --json carries the stamp health under infraHealth", () => {
    const json = formatIndexStatusJson(statusWith(invalid), { path: "/repo" }) as {
      infraHealth: Record<string, unknown>;
    };
    expect(json.infraHealth.embeddingStamp).toEqual(invalid);
    const healthy = formatIndexStatusJson(statusWith(), { path: "/repo" }) as { infraHealth: Record<string, unknown> };
    expect(healthy.infraHealth).not.toHaveProperty("embeddingStamp");
  });
});
