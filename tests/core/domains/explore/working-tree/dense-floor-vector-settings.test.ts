/**
 * The dense floor's caches hold vectors of uncommitted edits. A changed pooling
 * or document prefix changes the vectors under the same model name, so neither
 * the memory nor the chunk store may answer with the ones kept before it.
 */
import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { codeRow } from "../__fixtures__/working-tree-view.js";
import { WorkingTreeDenseVectorSource } from "../../../../../src/core/domains/explore/working-tree/dense-floor.js";

const MODEL = "acme/unknown";
const PATH = "src/touched.ts";
const CONTENT = "edited body";
const CONTENT_SHA256 = createHash("sha256").update(CONTENT).digest("hex");
const row = codeRow("t-new", { relativePath: PATH, content: CONTENT });

function provider(vector: number[], vectorSettings?: string) {
  return {
    getModel: () => MODEL,
    ...(vectorSettings === undefined ? {} : { vectorSettings }),
    embedBatch: vi.fn(async (texts: string[]) => texts.map(() => ({ embedding: vector, dimensions: vector.length }))),
  };
}

/** One entry holding one model's vectors at a time, like the chunk store on disk. */
function entryStore(model?: string, vectors: Record<string, number[]> = {}) {
  const entry = { model, vectors: new Map(Object.entries(vectors)) };
  return {
    entry,
    getVectors: async (_collection: string, _key: unknown, asked: string) =>
      asked === entry.model ? entry.vectors : undefined,
    putVectors: async (_collection: string, _key: unknown, written: string, added: ReadonlyMap<string, number[]>) => {
      entry.vectors = new Map([...(entry.model === written ? entry.vectors : []), ...added]);
      entry.model = written;
    },
  };
}

const request = {
  collectionName: "code_a",
  rows: [row],
  storeKeys: new Map([
    [PATH, { treeRoot: "/tree", relativePath: PATH, contentSha256: "file-sha", chunkerFingerprint: "fp" }],
  ]),
};

describe("WorkingTreeDenseVectorSource — vector settings in the cache key", () => {
  it("does not serve a vector kept in memory under other settings", async () => {
    let current = provider([1, 0]);
    const source = new WorkingTreeDenseVectorSource({
      embeddings: current,
      embeddingsForCollection: async () => current,
    });
    await source.warm(request)(2_000);

    current = provider([0, 1], '{"pooling":"cls"}');
    const read = await source.warm(request)(2_000);

    expect(read.vectors.get("t-new")).toEqual([0, 1]);
  });

  it("does not serve a vector stored under other settings", async () => {
    const source = new WorkingTreeDenseVectorSource({
      embeddings: provider([0, 1], '{"documentPrefix":"passage: "}'),
      store: entryStore(MODEL, { [CONTENT_SHA256]: [1, 0] }),
    });

    const read = await source.warm(request)(2_000);

    expect(read.vectors.get("t-new")).toEqual([0, 1]);
  });

  it("serves a vector stored under the same settings", async () => {
    const settings = '{"pooling":"cls"}';
    const store = entryStore();
    await new WorkingTreeDenseVectorSource({ embeddings: provider([0, 1], settings), store }).warm(request)(2_000);
    await vi.waitFor(() => {
      expect(store.entry.vectors.size).toBe(1);
    });
    const next = provider([9, 9], settings);

    const read = await new WorkingTreeDenseVectorSource({ embeddings: next, store }).warm(request)(2_000);

    expect(read.vectors.get("t-new")).toEqual([0, 1]);
    expect(next.embedBatch).not.toHaveBeenCalled();
  });

  it("keeps the model name alone as the key when no setting is made", async () => {
    const embeddings = provider([9, 9]);
    const source = new WorkingTreeDenseVectorSource({
      embeddings,
      store: entryStore(MODEL, { [CONTENT_SHA256]: [1, 0] }),
    });

    const read = await source.warm(request)(2_000);

    expect(read.vectors.get("t-new")).toEqual([1, 0]);
    expect(embeddings.embedBatch).not.toHaveBeenCalled();
  });
});
