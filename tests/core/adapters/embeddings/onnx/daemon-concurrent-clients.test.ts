/**
 * Two clients of one daemon embed at the same moment. Every client numbers its
 * requests from 0, so the numbers collide; each must still get its own vectors.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { OnnxEmbeddings } from "../../../../../src/core/adapters/embeddings/onnx.js";
import { OnnxDaemon } from "../../../../../src/core/adapters/embeddings/onnx/daemon.js";
import type { WorkerRequest, WorkerResponse } from "../../../../../src/core/adapters/embeddings/onnx/worker-types.js";

type EmbedRequest = Extract<WorkerRequest, { type: "embed" }>;

const GPU_BATCH = 4;

/** Holds embeds until both clients' first ones arrived, then answers each text with its own number. */
class HoldingWorker extends EventEmitter {
  private held: EmbedRequest[] | null = [];

  postMessage(msg: WorkerRequest): void {
    if (msg.type === "init") {
      this.reply({ type: "ready" });
      this.reply({ type: "calibrated", batchSize: GPU_BATCH });
    }
    if (msg.type !== "embed") return;
    if (this.held === null) {
      this.answer(msg);
      return;
    }
    this.held.push(msg);
    if (this.held.length < 2) return;
    const { held } = this;
    this.held = null;
    for (const request of held) this.answer(request);
  }

  async terminate(): Promise<number> {
    return 0;
  }

  private answer({ id, texts }: EmbedRequest): void {
    this.reply({ type: "result", id, embeddings: texts.map((text) => [Number(text)]), durationMs: 1 });
  }

  private reply(response: WorkerResponse): void {
    setImmediate(() => this.emit("message", response));
  }
}

const UNANSWERED = "unanswered";
/** What a client got back, or `unanswered` when its reply never came. */
const settled = async (request: Promise<{ embedding: number[] }[]>): Promise<number[][] | typeof UNANSWERED> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const lapse = new Promise<typeof UNANSWERED>((resolve) => {
    timer = setTimeout(() => {
      resolve(UNANSWERED);
    }, 500);
  });
  const vectors = request.then((results) => results.map(({ embedding }) => embedding));
  return Promise.race([vectors, lapse]).finally(() => {
    clearTimeout(timer);
  });
};

describe("ONNX daemon — clients embedding at once", () => {
  let dataDir: string;
  let daemon: OnnxDaemon;
  let clients: OnnxEmbeddings[];

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "onnx-"));
    const socketPath = join(dataDir, "onnx.sock");
    daemon = new OnnxDaemon({
      socketPath,
      idleTimeoutMs: 30_000,
      heartbeatTimeoutMs: 45_000,
      workerFactory: () => new HoldingWorker(),
    });
    await daemon.start();
    clients = [0, 1].map(() => new OnnxEmbeddings("acme/main", 1, undefined, "cpu", socketPath));
    await Promise.all(clients.map(async (client) => client.initialize()));
  });

  afterEach(async () => {
    await Promise.all(clients.map(async (client) => client.terminate()));
    await daemon.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it.each([
    ["one batch each", ["1", "2"], ["3", "4"]],
    ["requests split into sub-batches", ["1", "2", "3", "4", "5"], ["6", "7", "8", "9", "10"]],
  ])("answers each client with its own vectors: %s", async (_case, first, second) => {
    const vectorsOf = (texts: string[]) => texts.map((text) => [Number(text)]);

    const answers = await Promise.all([settled(clients[0].embedBatch(first)), settled(clients[1].embedBatch(second))]);

    expect(answers).toEqual([vectorsOf(first), vectorsOf(second)]);
  });
});
