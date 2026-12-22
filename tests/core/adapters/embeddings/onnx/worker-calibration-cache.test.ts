/**
 * onnx-calibration.json keeps the calibrated batch size of every ONNX model,
 * so two models used in turn are each probed once.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  async calibratedBatchSize(): Promise<number> {
    for (;;) {
      const calibrated = this.posted.find((msg) => msg.type === "calibrated");
      if (calibrated) return calibrated.batchSize;
      await new Promise((resolve) => this.once("posted", resolve));
    }
  }
}

describe("ONNX worker calibration cache", () => {
  let dataDir: string;
  let cachePath: string;
  const originalConsoleError = console.error;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "onnx-calibration-"));
    cachePath = join(dataDir, "onnx-calibration.json");
    vi.stubEnv("TEA_RAGS_DATA_DIR", dataDir);
    console.error = () => undefined;
    extractor.mockReset().mockResolvedValue({ tolist: () => [[1]] });
  });

  afterEach(() => {
    console.error = originalConsoleError;
    vi.unstubAllEnvs();
    rmSync(dataDir, { recursive: true, force: true });
  });

  /** Cold-starts a worker on `model`: its batch size, and whether it had to probe for it. */
  async function coldStart(model: string, device = "cpu"): Promise<{ batchSize: number; probed: boolean }> {
    vi.resetModules();
    extractor.mockClear();
    const fake = new FakePort();
    port.set("current", fake);
    await import("../../../../../src/core/adapters/embeddings/onnx/worker.js");
    fake.emit("message", { type: "init", device, model } satisfies WorkerRequest);
    const batchSize = await fake.calibratedBatchSize();
    const probed = extractor.mock.calls.some(([texts]) => (texts as string[])[0]?.startsWith("export class"));
    return { batchSize, probed };
  }

  it("probes each of two models once, however they alternate", async () => {
    expect((await coldStart("acme/main-fp16")).probed).toBe(true);
    expect((await coldStart("acme/recipes-fp16")).probed).toBe(true);

    expect((await coldStart("acme/main-fp16")).probed).toBe(false);
    expect((await coldStart("acme/recipes-fp16")).probed).toBe(false);
  });

  it("reads a file written with a single entry, and keeps that entry when another model is added", async () => {
    writeFileSync(cachePath, JSON.stringify({ model: "acme/main-fp16", device: "cpu", batchSize: 7 }));

    expect(await coldStart("acme/main-fp16")).toEqual({ batchSize: 7, probed: false });
    expect((await coldStart("acme/recipes-fp16")).probed).toBe(true);
    expect(await coldStart("acme/main-fp16")).toEqual({ batchSize: 7, probed: false });
  });

  it("probes again when the model was calibrated on another device", async () => {
    writeFileSync(cachePath, JSON.stringify({ model: "acme/main-fp16", device: "webgpu", batchSize: 7 }));

    expect((await coldStart("acme/main-fp16")).probed).toBe(true);
    expect((await coldStart("acme/main-fp16")).probed).toBe(false);
  });

  it.each([["not json"], ["null"], ['{"models":null}'], ['{"models":{"acme/main-fp16":{"device":"cpu"}}}']])(
    "probes and rewrites a file it cannot use: %s",
    async (content) => {
      writeFileSync(cachePath, content);

      expect((await coldStart("acme/main-fp16")).probed).toBe(true);
      expect((await coldStart("acme/main-fp16")).probed).toBe(false);
    },
  );
});
