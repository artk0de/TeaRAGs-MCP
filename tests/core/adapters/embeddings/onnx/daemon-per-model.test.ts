/**
 * One ONNX daemon per model: two models run side by side, two clients of one
 * model share its daemon, and a daemon on the pre-keyed path is left alone.
 */
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { EmbeddingProvider } from "../../../../../src/core/adapters/embeddings/base.js";
import { EmbeddingProviderFactory } from "../../../../../src/core/adapters/embeddings/factory.js";
import type { OnnxEmbeddings } from "../../../../../src/core/adapters/embeddings/onnx.js";
import { onnxDaemonPaths } from "../../../../../src/core/adapters/embeddings/onnx/daemon-paths.js";
import { OnnxDaemon } from "../../../../../src/core/adapters/embeddings/onnx/daemon.js";
import type { WorkerRequest, WorkerResponse } from "../../../../../src/core/adapters/embeddings/onnx/worker-types.js";
import type { EmbeddingConfig, EmbeddingPooling } from "../../../../../src/core/contracts/types/config.js";

type InitRequest = Extract<WorkerRequest, { type: "init" }>;

/** Answers every embed with a vector naming the daemon it runs in. */
class TaggedWorker extends EventEmitter {
  constructor(
    private readonly tag: number,
    private readonly inits: InitRequest[],
  ) {
    super();
  }
  postMessage(msg: WorkerRequest): void {
    if (msg.type === "init") this.inits.push(msg);
    const answer: WorkerResponse | undefined =
      msg.type === "init"
        ? { type: "ready" }
        : msg.type === "embed"
          ? { type: "result", id: msg.id, embeddings: msg.texts.map(() => [this.tag]), durationMs: 1 }
          : undefined;
    if (answer) setImmediate(() => this.emit("message", answer));
  }
  async terminate(): Promise<number> {
    return 0;
  }
}

describe("ONNX daemon per model", () => {
  let dataDir: string;
  let daemons: OnnxDaemon[];
  let clients: EmbeddingProvider[];

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "onnx-"));
    daemons = [];
    clients = [];
  });

  afterEach(async () => {
    await Promise.all(clients.map(async (client) => (client as OnnxEmbeddings).terminate()));
    await Promise.all(daemons.map(async (daemon) => daemon.stop()));
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function startDaemon(paths: { homeDir: string; socketPath: string; pidFile: string }, tag: number) {
    const inits: InitRequest[] = [];
    const daemon = new OnnxDaemon({
      socketPath: paths.socketPath,
      socketHomeDir: paths.homeDir,
      pidFile: paths.pidFile,
      idleTimeoutMs: 30_000,
      heartbeatTimeoutMs: 45_000,
      workerFactory: () => new TaggedWorker(tag, inits),
    });
    daemons.push(daemon);
    await daemon.start();
    return inits;
  }

  function client(model: string, pooling?: EmbeddingPooling): EmbeddingProvider {
    const provider = EmbeddingProviderFactory.create(
      { provider: "onnx", model, dimensions: 1, device: "cpu", pooling, tune: {} } as EmbeddingConfig,
      {
        models: dataDir,
        daemonSocket: join(dataDir, "onnx.sock"),
        daemonPid: join(dataDir, "onnx-daemon.pid"),
        dataDir,
      },
    );
    clients.push(provider);
    return provider;
  }

  const embedded = async (provider: EmbeddingProvider) => (await provider.embed("x")).embedding;

  it("runs two models side by side and shares one daemon between clients of one model", async () => {
    const mainInits = await startDaemon(onnxDaemonPaths(dataDir, "acme/main", "mean"), 1);
    const recipeInits = await startDaemon(onnxDaemonPaths(dataDir, "acme/recipes", "cls"), 2);

    expect(await embedded(client("acme/main"))).toEqual([1]);
    expect(await embedded(client("acme/recipes", "cls"))).toEqual([2]);
    expect(await embedded(client("acme/main", "mean"))).toEqual([1]);

    expect(mainInits.map(({ model, pooling }) => [model, pooling])).toEqual([["acme/main", "mean"]]);
    expect(recipeInits.map(({ model, pooling }) => [model, pooling])).toEqual([["acme/recipes", "cls"]]);
  });

  it("does not touch a daemon still running on the unkeyed path", async () => {
    const legacy = {
      homeDir: dataDir,
      socketPath: join(dataDir, "onnx.sock"),
      pidFile: join(dataDir, "onnx-daemon.pid"),
    };
    const legacyInits = await startDaemon(legacy, 9);
    await startDaemon(onnxDaemonPaths(dataDir, "acme/main", "mean"), 1);

    expect(await embedded(client("acme/main"))).toEqual([1]);

    expect(legacyInits).toEqual([]);
    expect(existsSync(legacy.socketPath)).toBe(true);
    expect(readFileSync(legacy.pidFile, "utf-8")).toBe(String(process.pid));
  });

  it("keeps the mismatch guard: a daemon refuses another model and another pooling", async () => {
    const paths = onnxDaemonPaths(dataDir, "acme/main", "mean");
    await startDaemon(paths, 1);
    await embedded(client("acme/main"));
    const { OnnxEmbeddings: Client } = await import("../../../../../src/core/adapters/embeddings/onnx.js");
    const direct = async (model: string, pooling: EmbeddingPooling) =>
      new Client(model, 1, undefined, "cpu", paths.socketPath, undefined, undefined, undefined, pooling).embed("x");

    await expect(direct("acme/other", "mean")).rejects.toThrow(/Model mismatch/);
    await expect(direct("acme/main", "cls")).rejects.toThrow(/Model mismatch/);
  });
});
