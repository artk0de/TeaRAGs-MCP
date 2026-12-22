import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { EmbeddingPooling } from "../../contracts/types/config.js";
import { isPidAlive } from "../process-tree/pid-liveness.js";
import type { EmbeddingProvider, EmbeddingResult } from "./base.js";
import { onnxModelPooling } from "./model-catalog.js";
import { parseLine, serialize, type DaemonRequest, type DaemonResponse } from "./onnx/daemon-types.js";
import { OnnxInferenceError, OnnxModelLoadError } from "./onnx/errors.js";
import { OnnxHandshakeGate } from "./onnx/handshake-gate.js";
import { LineSplitter } from "./onnx/line-splitter.js";
import { resolveStartingDimensions } from "./utils/model-dimensions.js";

export const DEFAULT_ONNX_MODEL = "jinaai/jina-embeddings-v2-base-code-fp16";
export const DEFAULT_ONNX_DIMENSIONS = 768;

const HEARTBEAT_INTERVAL_MS = 30_000;
const DEFAULT_SOCKET_PATH = "/tmp/onnx-embedding-daemon.sock";
/**
 * Timeout for the connect handshake.
 * Model loading can take 30-60s on cold start (download + ONNX init + warm-up + calibration).
 * The gate resets it on each "log" message from the daemon (proves the daemon is alive and loading).
 */
const HANDSHAKE_TIMEOUT_MS = 120_000;

/** The daemon's handshake frame — what a successful connect reports back. */
type OnnxConnectedFrame = Extract<DaemonResponse, { type: "connected" }>;

export class OnnxEmbeddings implements EmbeddingProvider {
  private readonly model: string;
  /**
   * Vector width this provider reports. Starts as the static model-registry
   * guess and is corrected once the daemon reports what it actually loaded —
   * unless an operator pinned it explicitly.
   */
  private dimensions: number;
  /** True when the width came from configuration, which outranks the daemon. */
  private readonly dimensionsPinned: boolean;
  private readonly cacheDir: string | undefined;
  private readonly device: string;
  private readonly pooling: EmbeddingPooling;
  private readonly socketPath: string;
  private readonly pidFile: string | undefined;
  /** Dir the socket belongs to; handed to a spawned daemon so it can make the socket's tmp alias (64j9p). */
  private readonly socketHomeDir: string | undefined;

  private socket: Socket | null = null;
  private splitter: LineSplitter | null = null;
  private connectPromise: Promise<void> | null = null;
  private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private nextId = 0;

  public recommendedBatchSize?: number;
  private cachedModelInfo?: { model: string; contextLength: number; dimensions: number };

  // Pending embed requests: id → { resolve, reject }
  private readonly pending = new Map<
    number,
    { resolve: (embeddings: number[][]) => void; reject: (err: Error) => void }
  >();

  /** Max time (ms) to wait for daemon socket to appear after spawn. @internal */
  private readonly spawnTimeoutMs: number;

  constructor(
    model = DEFAULT_ONNX_MODEL,
    dimensions?: number,
    cacheDir?: string,
    device = "cpu",
    socketPath = DEFAULT_SOCKET_PATH,
    pidFile?: string,
    spawnTimeoutMs = 30_000,
    socketHomeDir?: string,
    pooling?: EmbeddingPooling,
  ) {
    this.model = model;
    this.dimensionsPinned = dimensions !== undefined && dimensions > 0;
    this.dimensions = resolveStartingDimensions(model, dimensions, DEFAULT_ONNX_DIMENSIONS);
    this.cacheDir = cacheDir;
    this.device = device;
    this.pooling = onnxModelPooling(model, pooling);
    this.socketPath = socketPath;
    this.pidFile = pidFile;
    this.spawnTimeoutMs = spawnTimeoutMs;
    this.socketHomeDir = socketHomeDir;
  }

  // ---------------------------------------------------------------------------
  // Connection lifecycle
  // ---------------------------------------------------------------------------

  private async ensureInitialized(): Promise<void> {
    if (this.connectPromise) return this.connectPromise;

    if (!existsSync(this.socketPath)) {
      await this.spawnDaemon();
    } else if (this.isSocketStale()) {
      this.cleanupStaleSocket();
      await this.spawnDaemon();
    }

    this.connectPromise = this.connectToDaemon();

    try {
      await this.connectPromise;
    } catch (err) {
      this.connectPromise = null;
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // Stale socket detection
  // ---------------------------------------------------------------------------

  /** Check if socket file exists but the daemon process is dead. */
  private isSocketStale(): boolean {
    if (!this.pidFile) return false; // no pid tracking — assume alive
    if (!existsSync(this.pidFile)) return true;
    try {
      const pid = parseInt(readFileSync(this.pidFile, "utf-8").trim(), 10);
      if (isNaN(pid)) return true;
      return !isPidAlive(pid);
    } catch {
      return true; // pid file unreadable
    }
  }

  private cleanupStaleSocket(): void {
    try {
      if (existsSync(this.socketPath)) unlinkSync(this.socketPath);
    } catch {
      /* ignore */
    }
    try {
      if (this.pidFile && existsSync(this.pidFile)) unlinkSync(this.pidFile);
    } catch {
      /* ignore */
    }
  }

  // ---------------------------------------------------------------------------
  // Daemon spawn
  // ---------------------------------------------------------------------------

  private async spawnDaemon(): Promise<void> {
    const daemonPath = join(dirname(fileURLToPath(import.meta.url)), "onnx", "daemon.js");

    const child: ChildProcess = spawn(
      process.execPath,
      [daemonPath, this.socketPath, this.pidFile ?? "", this.socketHomeDir ?? ""],
      {
        detached: true,
        stdio: "ignore",
      },
    );
    child.unref();

    // Poll for socket file to appear
    const maxWaitMs = this.spawnTimeoutMs;
    const pollMs = 100;
    const deadline = Date.now() + maxWaitMs;

    while (Date.now() < deadline) {
      /* v8 ignore next -- success path tested via e2e (real daemon spawn) */
      if (existsSync(this.socketPath)) return;
      await new Promise((r) => setTimeout(r, pollMs));
    }

    throw new OnnxModelLoadError(this.socketPath, new Error(`Timed out waiting for ONNX daemon to start`));
  }

  private async connectToDaemon(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const socket = createConnection(this.socketPath);
      const splitter = new LineSplitter();
      const gate = new OnnxHandshakeGate({
        timeoutMs: HANDSHAKE_TIMEOUT_MS,
        resolve,
        reject,
        /* v8 ignore start -- expiry needs a 120s wait (real socket path, not unit-testable) */
        onExpire: () => {
          socket.destroy();
          return new OnnxModelLoadError(this.socketPath, new Error("Timeout connecting to ONNX daemon"));
        },
        /* v8 ignore stop */
      });

      this.bindDaemonSocket(socket, splitter, gate);
      splitter.onLine((line) => {
        this.routeDaemonFrame(line, socket, splitter, gate);
      });
    });
  }

  /**
   * Wire the transport: socket lifecycle events, and the "connect" request that
   * opens the handshake once TCP is up. Everything a frame means is decided in
   * `routeDaemonFrame` — this method only moves bytes and reacts to the socket
   * dying, which it does differently before and after the handshake settles.
   */
  private bindDaemonSocket(socket: Socket, splitter: LineSplitter, gate: OnnxHandshakeGate): void {
    socket.on("error", (err) => {
      if (!gate.settled) {
        // Still handshaking — the connect promise owns this failure. (The gate
        // has already cleared its timer by the time it reports settled, so
        // there is nothing left to stop on the post-handshake path below.)
        gate.fail(new OnnxModelLoadError(this.socketPath, err));
        return;
      }
      /* v8 ignore start */
      this.cleanup();
      this.rejectAllPending(new Error(`Socket error: ${err.message}`));
      /* v8 ignore stop */
    });

    socket.on("close", () => {
      this.cleanup();
      // Reject any pending requests
      this.rejectAllPending(new Error("Socket closed"));
    });

    socket.on("data", (data) => {
      splitter.feed(data.toString());
    });

    // Once TCP connection is established, send connect message
    socket.on("connect", () => {
      const req: DaemonRequest = {
        type: "connect",
        model: this.model,
        device: this.device,
        pooling: this.pooling,
        ...(this.cacheDir ? { cacheDir: this.cacheDir } : {}),
      };
      socket.write(serialize(req));
    });
  }

  /**
   * Interpret one daemon frame. Until the gate settles this is the handshake
   * protocol — "connected" completes it, "error" fails it, "log" only proves
   * the daemon is still working. Afterwards every frame is an embed response
   * and goes to `handleResponse`.
   */
  private routeDaemonFrame(line: string, socket: Socket, splitter: LineSplitter, gate: OnnxHandshakeGate): void {
    const msg = parseLine(line) as DaemonResponse | null;
    if (!msg) return;

    // Forward logs even during handshake — reset timeout to prove daemon is alive
    if (msg.type === "log") {
      console.error(msg.message);
      if (!gate.settled) gate.keepAlive();
      return;
    }

    if (!gate.settled && msg.type === "connected") {
      this.socket = socket;
      this.splitter = splitter;
      this.adoptConnectedFrame(msg);
      this.startHeartbeat();
      gate.succeed();
      return;
    }

    if (!gate.settled && msg.type === "error") {
      socket.destroy();
      gate.fail(new Error(msg.message));
      return;
    }

    // Route responses after handshake
    this.handleResponse(msg);
  }

  /** Take on what the daemon reported about the model it actually loaded. */
  private adoptConnectedFrame(msg: OnnxConnectedFrame): void {
    if (msg.recommendedBatchSize !== undefined) {
      this.recommendedBatchSize = msg.recommendedBatchSize;
    }
    if (msg.dimensions !== undefined && msg.contextLength !== undefined) {
      this.cachedModelInfo = {
        model: this.model,
        dimensions: msg.dimensions,
        contextLength: msg.contextLength,
      };
      // The daemon read the width off the model config; the constructor
      // could only guess it. Adopt the truth so every artifact sized from
      // getDimensions() matches the vectors this provider will emit.
      if (!this.dimensionsPinned) this.dimensions = msg.dimensions;
    }
  }

  // ---------------------------------------------------------------------------
  // Response routing
  // ---------------------------------------------------------------------------

  private handleResponse(msg: DaemonResponse): void {
    switch (msg.type) {
      case "result": {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          p.resolve(msg.embeddings);
        }
        break;
      }

      case "error": {
        // Daemon-level error (not tied to a specific request id)
        // Could be a general error — reject oldest pending or log
        // For now, reject all pending since we don't have request id
        this.rejectAllPending(new OnnxInferenceError(msg.message));
        break;
      }

      /* v8 ignore next 3 -- logs intercepted in onLine callback before reaching handleResponse */
      case "log":
        console.error(msg.message);
        break;

      case "pong":
        // Heartbeat acknowledged, nothing to do
        break;

      case "bye":
        // Server confirmed disconnect
        break;

      case "status":
      case "connected":
        // Informational responses — not expected during normal client flow
        break;
    }
  }

  // ---------------------------------------------------------------------------
  // Heartbeat
  // ---------------------------------------------------------------------------

  private startHeartbeat(): void {
    this.stopHeartbeat();
    /* v8 ignore start */
    this.heartbeatInterval = setInterval(() => {
      if (this.socket && !this.socket.destroyed) {
        this.socket.write(serialize({ type: "heartbeat" }));
      }
    }, HEARTBEAT_INTERVAL_MS);
    /* v8 ignore stop */
    // Don't prevent process exit
    if (this.heartbeatInterval.unref) {
      this.heartbeatInterval.unref();
    }
  }

  private stopHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Cleanup helpers
  // ---------------------------------------------------------------------------

  private cleanup(): void {
    this.stopHeartbeat();
    this.socket = null;
    this.splitter = null;
    this.connectPromise = null;
  }

  private rejectAllPending(err: Error): void {
    for (const [id, p] of this.pending) {
      this.pending.delete(id);
      p.reject(err);
    }
  }

  // ---------------------------------------------------------------------------
  // EmbeddingProvider implementation
  // ---------------------------------------------------------------------------

  async embed(text: string): Promise<EmbeddingResult> {
    await this.ensureInitialized();

    const id = this.nextId++;
    const { socket } = this;
    if (!socket) throw new OnnxInferenceError("Socket not connected");

    const embeddings = await new Promise<number[][]>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      socket.write(serialize({ type: "embed", id, texts: [text] }));
    });

    return {
      embedding: embeddings[0],
      dimensions: this.dimensions,
    };
  }

  async embedBatch(texts: string[]): Promise<EmbeddingResult[]> {
    if (texts.length === 0) return [];

    await this.ensureInitialized();

    const { socket } = this;
    if (!socket) throw new OnnxInferenceError("Socket not connected");

    const id = this.nextId++;
    const embeddings = await new Promise<number[][]>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      socket.write(serialize({ type: "embed", id, texts }));
    });

    return embeddings.map((embedding) => ({
      embedding,
      dimensions: this.dimensions,
    }));
  }

  getDimensions(): number {
    return this.dimensions;
  }

  getModel(): string {
    return this.model;
  }

  async checkHealth(): Promise<boolean> {
    return true;
  }

  getProviderName(): string {
    return "onnx";
  }

  async resolveModelInfo(): Promise<{ model: string; contextLength: number; dimensions: number } | undefined> {
    if (this.cachedModelInfo) return this.cachedModelInfo;
    try {
      await this.ensureInitialized();
      return this.cachedModelInfo;
    } catch {
      return undefined;
    }
  }

  /** Eagerly initialize connection to daemon (for batch size calibration) */
  async initialize(): Promise<void> {
    await this.ensureInitialized();
  }

  async terminate(): Promise<void> {
    if (!this.socket || this.socket.destroyed) {
      this.cleanup();
      return;
    }

    const { socket } = this;

    try {
      await new Promise<void>((resolve) => {
        let resolved = false;
        const done = () => {
          if (resolved) return;
          resolved = true;
          resolve();
        };

        socket.on("close", done);

        socket.write(serialize({ type: "disconnect" }));

        // Give 500ms for graceful disconnect, then force
        setTimeout(() => {
          /* v8 ignore start */
          if (!socket.destroyed) {
            socket.destroy();
          }
          /* v8 ignore stop */
          done();
        }, 500);
      });
    } catch {
      // Ignore errors during terminate
    } finally {
      /* v8 ignore start */
      if (!socket.destroyed) {
        socket.destroy();
      }
      /* v8 ignore stop */
      this.cleanup();
    }
  }
}
