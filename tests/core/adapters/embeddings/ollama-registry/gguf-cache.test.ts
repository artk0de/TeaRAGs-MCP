import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { findCachedOllamaGguf } from "../../../../../src/core/adapters/embeddings/ollama-registry/gguf-source.js";

const JINA_FILE = "jina-embeddings-v2-base-code@latest-33a8a1b6a1cb.gguf";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gguf-cache-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("findCachedOllamaGguf", () => {
  it("finds the downloaded GGUF of a namespaced reference — the file name carries no namespace", async () => {
    await writeFile(join(dir, JINA_FILE), "gguf");

    await expect(findCachedOllamaGguf("unclemusclez/jina-embeddings-v2-base-code:latest", dir)).resolves.toBe(
      join(dir, JINA_FILE),
    );
  });

  it("finds the same file under the bare name:tag reference that models list prints", async () => {
    await writeFile(join(dir, JINA_FILE), "gguf");

    await expect(findCachedOllamaGguf("jina-embeddings-v2-base-code:latest", dir)).resolves.toBe(join(dir, JINA_FILE));
  });

  it("an untagged reference looks for the latest tag, as the registry resolves it", async () => {
    await writeFile(join(dir, JINA_FILE), "gguf");

    await expect(findCachedOllamaGguf("unclemusclez/jina-embeddings-v2-base-code", dir)).resolves.toBe(
      join(dir, JINA_FILE),
    );
  });

  it("prefers the most recently written digest when re-tagged weights left several files", async () => {
    const older = join(dir, "nomic-embed-text@latest-000000000000.gguf");
    const newer = join(dir, "nomic-embed-text@latest-ffffffffffff.gguf");
    await writeFile(older, "a");
    await writeFile(newer, "b");
    await utimes(older, new Date("2026-01-01"), new Date("2026-01-01"));
    await utimes(newer, new Date("2026-06-01"), new Date("2026-06-01"));

    await expect(findCachedOllamaGguf("nomic-embed-text", dir)).resolves.toBe(newer);
  });

  it("negative: another tag, another name, a partial download or a missing directory is no cache hit", async () => {
    await writeFile(join(dir, "jina-embeddings-v2-base-code@q8-33a8a1b6a1cb.gguf"), "x");
    await writeFile(join(dir, "jina-embeddings-v2-base-code-extra@latest-33a8a1b6a1cb.gguf"), "x");
    await writeFile(join(dir, `${JINA_FILE}.partial`), "x");
    await mkdir(join(dir, "jina-embeddings-v2-base-code@latest-aaaaaaaaaaaa.gguf"));

    await expect(findCachedOllamaGguf("jina-embeddings-v2-base-code:latest", dir)).resolves.toBeUndefined();
    await expect(
      findCachedOllamaGguf("jina-embeddings-v2-base-code:latest", join(dir, "absent")),
    ).resolves.toBeUndefined();
  });
});
