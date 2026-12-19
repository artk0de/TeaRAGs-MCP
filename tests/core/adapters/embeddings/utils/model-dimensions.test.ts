import { afterEach, describe, expect, test, vi } from "vitest";

import {
  getModelDimensions,
  resolveStartingDimensions,
  stripQuantizationSuffix,
} from "../../../../../src/core/adapters/embeddings/utils/model-dimensions.js";

describe("stripQuantizationSuffix", () => {
  test("strips -fp16 suffix", () => {
    expect(stripQuantizationSuffix("jinaai/jina-embeddings-v2-base-code-fp16")).toBe(
      "jinaai/jina-embeddings-v2-base-code",
    );
  });

  test("strips -fp32 suffix", () => {
    expect(stripQuantizationSuffix("jinaai/jina-embeddings-v2-base-code-fp32")).toBe(
      "jinaai/jina-embeddings-v2-base-code",
    );
  });

  test("strips -q8 suffix", () => {
    expect(stripQuantizationSuffix("nomic-ai/nomic-embed-text-v1.5-q8")).toBe("nomic-ai/nomic-embed-text-v1.5");
  });

  test("strips -q4 suffix", () => {
    expect(stripQuantizationSuffix("model-q4")).toBe("model");
  });

  test("strips -q8_0 suffix", () => {
    expect(stripQuantizationSuffix("model-q8_0")).toBe("model");
  });

  test("does not strip from model names where it is not a suffix", () => {
    expect(stripQuantizationSuffix("fp16-model")).toBe("fp16-model");
  });

  test("returns model unchanged when no quantization suffix", () => {
    expect(stripQuantizationSuffix("text-embedding-3-small")).toBe("text-embedding-3-small");
  });
});

describe("getModelDimensions", () => {
  // OpenAI models
  test("returns 1536 for text-embedding-3-small", () => {
    expect(getModelDimensions("text-embedding-3-small")).toBe(1536);
  });

  test("returns 3072 for text-embedding-3-large", () => {
    expect(getModelDimensions("text-embedding-3-large")).toBe(3072);
  });

  test("returns 1536 for text-embedding-ada-002", () => {
    expect(getModelDimensions("text-embedding-ada-002")).toBe(1536);
  });

  // Cohere models
  test("returns 1024 for embed-english-v3.0", () => {
    expect(getModelDimensions("embed-english-v3.0")).toBe(1024);
  });

  test("returns 384 for embed-english-light-v3.0", () => {
    expect(getModelDimensions("embed-english-light-v3.0")).toBe(384);
  });

  test("returns 1024 for embed-multilingual-v3.0", () => {
    expect(getModelDimensions("embed-multilingual-v3.0")).toBe(1024);
  });

  test("returns 384 for embed-multilingual-light-v3.0", () => {
    expect(getModelDimensions("embed-multilingual-light-v3.0")).toBe(384);
  });

  // Voyage models (including new ones)
  test("returns 1024 for voyage-2", () => {
    expect(getModelDimensions("voyage-2")).toBe(1024);
  });

  test("returns 1536 for voyage-large-2", () => {
    expect(getModelDimensions("voyage-large-2")).toBe(1536);
  });

  test("returns 1536 for voyage-code-2", () => {
    expect(getModelDimensions("voyage-code-2")).toBe(1536);
  });

  test("returns 1024 for voyage-code-3", () => {
    expect(getModelDimensions("voyage-code-3")).toBe(1024);
  });

  test("returns 1024 for voyage-3-large", () => {
    expect(getModelDimensions("voyage-3-large")).toBe(1024);
  });

  test("returns 1024 for voyage-lite-02-instruct", () => {
    expect(getModelDimensions("voyage-lite-02-instruct")).toBe(1024);
  });

  test("returns 1024 for voyage-4", () => {
    expect(getModelDimensions("voyage-4")).toBe(1024);
  });

  test("returns 1024 for voyage-3.5", () => {
    expect(getModelDimensions("voyage-3.5")).toBe(1024);
  });

  test("returns 512 for voyage-4-lite", () => {
    expect(getModelDimensions("voyage-4-lite")).toBe(512);
  });

  test("returns 512 for voyage-3.5-lite", () => {
    expect(getModelDimensions("voyage-3.5-lite")).toBe(512);
  });

  // Ollama models
  test("returns 768 for nomic-embed-text", () => {
    expect(getModelDimensions("nomic-embed-text")).toBe(768);
  });

  test("returns 1024 for mxbai-embed-large", () => {
    expect(getModelDimensions("mxbai-embed-large")).toBe(1024);
  });

  test("returns 384 for all-minilm", () => {
    expect(getModelDimensions("all-minilm")).toBe(384);
  });

  test("returns 768 for unclemusclez/jina-embeddings-v2-base-code:latest", () => {
    expect(getModelDimensions("unclemusclez/jina-embeddings-v2-base-code:latest")).toBe(768);
  });

  // ONNX / HuggingFace models
  test("returns 768 for jinaai/jina-embeddings-v2-base-code", () => {
    expect(getModelDimensions("jinaai/jina-embeddings-v2-base-code")).toBe(768);
  });

  test("returns 768 for Xenova/bge-base-en-v1.5", () => {
    expect(getModelDimensions("Xenova/bge-base-en-v1.5")).toBe(768);
  });

  test("returns 384 for Xenova/all-MiniLM-L6-v2", () => {
    expect(getModelDimensions("Xenova/all-MiniLM-L6-v2")).toBe(384);
  });

  test("returns 768 for nomic-ai/nomic-embed-text-v1.5", () => {
    expect(getModelDimensions("nomic-ai/nomic-embed-text-v1.5")).toBe(768);
  });

  test("returns 384 for BAAI/bge-small-en-v1.5", () => {
    expect(getModelDimensions("BAAI/bge-small-en-v1.5")).toBe(384);
  });

  test("returns 768 for Xenova/multilingual-e5-base", () => {
    expect(getModelDimensions("Xenova/multilingual-e5-base")).toBe(768);
  });

  // Quantization suffix stripping
  test("resolves fp16-suffixed model to same dimensions", () => {
    expect(getModelDimensions("jinaai/jina-embeddings-v2-base-code-fp16")).toBe(768);
  });

  test("resolves q8-suffixed model to same dimensions", () => {
    expect(getModelDimensions("nomic-ai/nomic-embed-text-v1.5-q8")).toBe(768);
  });

  // Unknown model
  test("returns undefined for unknown model", () => {
    expect(getModelDimensions("unknown-model-xyz")).toBeUndefined();
  });

  // Widths below were read from Ollama's own /api/show `*.embedding_length`,
  // not inferred from model cards. Every one of them is 1024 except gemma —
  // 1024 is the common non-768 width, which is why a 768 fallback misses so
  // loudly (PR #2).
  test("returns 1024 for qwen3-embedding", () => {
    expect(getModelDimensions("qwen3-embedding:0.6b")).toBe(1024);
  });

  test("returns 1024 for bge-m3", () => {
    expect(getModelDimensions("bge-m3")).toBe(1024);
  });

  test("returns 768 for embeddinggemma", () => {
    expect(getModelDimensions("embeddinggemma")).toBe(768);
  });

  // A user-namespace repack stays out of the table on purpose: the name can be
  // re-uploaded with different weights. The provider is asked instead.
  test("leaves a user-namespace repack unknown", () => {
    expect(getModelDimensions("leoipulsar/harrier-0.6b:latest")).toBeUndefined();
  });
});

describe("getModelDimensions — llama-server GGUF models (HuggingFace ids)", () => {
  // Widths measured from live llama-server /v1/embeddings output on 2026-10-03.
  test.each([
    ["nomic-ai/CodeRankEmbed", 768],
    ["brokkai/Muninn-small", 384],
    ["jinaai/jina-code-embeddings-0.5b", 896],
    ["BAAI/bge-code-v1", 1536],
    ["Qodo/Qodo-Embed-1-1.5B", 1536],
    ["nomic-ai/nomic-embed-code", 3584],
    ["ibm-granite/granite-embedding-311m-multilingual-r2", 768],
  ])("returns the measured width for %s", (model, width) => {
    expect(getModelDimensions(model)).toBe(width);
  });

  test("resolves a quantization-suffixed name to the same width", () => {
    expect(getModelDimensions("nomic-ai/CodeRankEmbed-q8_0")).toBe(768);
    expect(getModelDimensions("nomic-ai/nomic-embed-code-fp16")).toBe(3584);
  });
});

describe("getModelDimensions — Ollama tag normalization", () => {
  // Invariant: a model resolves to the same dimensions whether or not the user
  // writes the Ollama tag. `ollama list` and the project's own docs print names
  // WITH the tag, so a tagged name missing the registry silently degrades to the
  // 768 fallback — a 1024-wide model then gets 768-wide zero-vectors, which
  // Qdrant rejects.
  test("resolves a tagged model to its untagged dimensions", () => {
    expect(getModelDimensions("mxbai-embed-large:latest")).toBe(getModelDimensions("mxbai-embed-large"));
    expect(getModelDimensions("mxbai-embed-large:latest")).toBe(1024);
  });

  test("resolves a parameter-size tag to the base model's dimensions", () => {
    expect(getModelDimensions("all-minilm:33m")).toBe(384);
    expect(getModelDimensions("nomic-embed-text:v1.5")).toBe(768);
  });

  test("prefers an exact tagged entry over tag stripping", () => {
    // This key is registered WITH its tag; stripping must not shadow it.
    expect(getModelDimensions("unclemusclez/jina-embeddings-v2-base-code:latest")).toBe(768);
  });

  test("strips a tag layered on a quantization suffix", () => {
    expect(getModelDimensions("nomic-ai/nomic-embed-text-v1.5-q8:latest")).toBe(768);
  });

  test("still returns undefined for an unknown tagged model", () => {
    expect(getModelDimensions("unknown-model-xyz:latest")).toBeUndefined();
  });

  test("does not treat a namespace slash as a tag", () => {
    expect(getModelDimensions("jinaai/jina-embeddings-v2-base-code")).toBe(768);
  });
});

describe("resolveStartingDimensions", () => {
  // This is the pre-verification width: what a constructor can answer before
  // anyone has asked the provider what the model actually is. It must stay
  // silent — the composition root resolves the real parameters straight after
  // and reports there.
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("prefers an explicitly configured width over everything else", () => {
    expect(resolveStartingDimensions("mxbai-embed-large:latest", 512, 768)).toBe(512);
  });

  test("ignores a non-positive configured width and keeps resolving", () => {
    expect(resolveStartingDimensions("mxbai-embed-large:latest", 0, 768)).toBe(1024);
  });

  test("uses the registry width for a known model", () => {
    expect(resolveStartingDimensions("mxbai-embed-large:latest", undefined, 768)).toBe(1024);
  });

  test("falls back to the provider default for an unknown model", () => {
    expect(resolveStartingDimensions("unknown-fallback-xyz", undefined, 1536)).toBe(1536);
  });

  test("stays silent — reporting a guess belongs to the composition root", () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});

    resolveStartingDimensions("someone/unlisted-embed-1.2b:latest", undefined, 768);

    expect(warn).not.toHaveBeenCalled();
  });
});
