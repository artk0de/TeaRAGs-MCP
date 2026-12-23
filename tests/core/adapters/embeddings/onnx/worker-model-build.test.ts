/**
 * Which build the ONNX worker loads: a model configured under its catalog id
 * may keep its ONNX files in another repository.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkerRequest, WorkerResponse } from "../../../../../src/core/adapters/embeddings/onnx/worker-types.js";

const { port, pipeline } = vi.hoisted(() => ({ port: new Map<"current", unknown>(), pipeline: vi.fn() }));

vi.mock("node:worker_threads", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  get parentPort() {
    return port.get("current");
  },
}));
vi.mock("@huggingface/transformers", () => ({ pipeline, env: { cacheDir: "" } }));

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

describe("ONNX worker model build", () => {
  let dataDir: string;
  const originalConsoleError = console.error;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "onnx-worker-"));
    vi.stubEnv("TEA_RAGS_DATA_DIR", dataDir);
    vi.resetModules();
    console.error = () => undefined;
    pipeline.mockReset().mockResolvedValue(async () => ({ tolist: () => [[1]] }));
  });

  afterEach(() => {
    console.error = originalConsoleError;
    vi.unstubAllEnvs();
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function buildLoadedFor(model: string): Promise<{ repo: unknown; dtype: unknown }> {
    const fake = new FakePort();
    port.set("current", fake);
    await import("../../../../../src/core/adapters/embeddings/onnx/worker.js");
    fake.emit("message", { type: "init", device: "cpu", model } satisfies WorkerRequest);
    await fake.until("calibrated");
    const [, repo, options] = pipeline.mock.calls[0] as [string, string, { dtype?: string }];
    return { repo, dtype: options.dtype };
  }

  it("loads the catalog's ONNX build of a model named by its catalog id", async () => {
    expect(await buildLoadedFor("ibm-granite/granite-embedding-english-r2")).toEqual({
      repo: "onnx-community/granite-embedding-english-r2-ONNX",
      dtype: "fp16",
    });
  });

  it.each([
    ["the build's own name", "onnx-community/granite-embedding-english-r2-ONNX-fp16"],
    ["a catalog id without an ONNX build", "jinaai/jina-embeddings-v2-base-code-fp16"],
  ])("loads %s as written", async (_case, model) => {
    expect(await buildLoadedFor(model)).toEqual({ repo: model.replace(/-fp16$/, ""), dtype: "fp16" });
  });
});
