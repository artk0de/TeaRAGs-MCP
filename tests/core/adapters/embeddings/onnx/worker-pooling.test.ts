/**
 * The ONNX worker's pooling: catalog entry, then EMBEDDING_POOLING, then mean —
 * the same in the warm-up, the calibration probe and every embed.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkerRequest, WorkerResponse } from "../../../../../src/core/adapters/embeddings/onnx/worker-types.js";

const { port, extractor } = vi.hoisted(() => ({
  port: new Map<"current", unknown>(),
  extractor: vi.fn(),
}));

vi.mock("node:worker_threads", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  get parentPort() {
    return port.get("current");
  },
}));
vi.mock("@huggingface/transformers", () => ({ pipeline: async () => extractor, env: { cacheDir: "" } }));

class FakePort extends EventEmitter {
  readonly posted: WorkerResponse[] = [];
  postMessage(msg: WorkerResponse): void {
    this.posted.push(msg);
    this.emit("posted");
  }
  async until(type: WorkerResponse["type"]): Promise<void> {
    while (!this.posted.some((msg) => msg.type === type)) await new Promise((r) => this.once("posted", r));
  }
}

describe("ONNX worker pooling", () => {
  let dataDir: string;
  const originalConsoleError = console.error;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "onnx-worker-"));
    vi.stubEnv("TEA_RAGS_DATA_DIR", dataDir);
    vi.resetModules();
    console.error = () => undefined;
    extractor.mockReset().mockResolvedValue({ tolist: () => [[1]] });
  });

  afterEach(() => {
    console.error = originalConsoleError;
    vi.unstubAllEnvs();
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function poolingsUsed(init: Omit<Extract<WorkerRequest, { type: "init" }>, "type" | "device">) {
    const fake = new FakePort();
    port.set("current", fake);
    await import("../../../../../src/core/adapters/embeddings/onnx/worker.js");
    fake.emit("message", { type: "init", device: "cpu", ...init } satisfies WorkerRequest);
    await fake.until("calibrated");
    fake.emit("message", { type: "embed", id: 1, texts: ["embedded"] } satisfies WorkerRequest);
    await fake.until("result");
    const options = (first: string) =>
      extractor.mock.calls.find(([texts]) => (texts as string[])[0]?.startsWith(first))?.[1] as unknown;
    return [options("warm-up"), options("export class UserService"), options("embedded")];
  }

  it("takes the catalog entry's pooling for its ONNX build, over a configured one", async () => {
    const used = await poolingsUsed({
      model: "onnx-community/granite-embedding-english-r2-ONNX-fp16",
      pooling: "mean",
    });

    expect(used).toEqual(Array(3).fill({ pooling: "cls", normalize: true }));
  });

  it("takes the configured pooling for a model the catalog states none for", async () => {
    expect(await poolingsUsed({ model: "acme/embedder-fp16", pooling: "cls" })).toEqual(
      Array(3).fill({ pooling: "cls", normalize: true }),
    );
  });

  it("keeps mean for a model with neither", async () => {
    expect(await poolingsUsed({ model: "jinaai/jina-embeddings-v2-base-code-fp16" })).toEqual(
      Array(3).fill({ pooling: "mean", normalize: true }),
    );
  });
});
