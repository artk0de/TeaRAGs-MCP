import { createHash } from "node:crypto";
import { join } from "node:path";

import type { EmbeddingPooling } from "../../../contracts/types/config.js";
import { boundedUnixSocketPath } from "../../filesystem/unix-socket-path.js";

export interface OnnxDaemonPaths {
  /** Holds this daemon's files only, so its tmp socket alias is not shared with another daemon. */
  homeDir: string;
  socketPath: string;
  pidFile: string;
}

/**
 * Where the daemon serving `model` under `pooling` listens: a daemon loads one
 * model, so each pair gets its own dir under `<dataDir>/onnx/`. The dtype is
 * part of the model name. The device is not keyed: a daemon answers with the
 * device it was first started on.
 *
 * Builds before this one shared `<dataDir>/onnx.sock` for every model. A daemon
 * still running there keeps its old clients and exits on its idle timeout.
 */
export function onnxDaemonPaths(dataDir: string, model: string, pooling: EmbeddingPooling): OnnxDaemonPaths {
  const key = createHash("sha256")
    .update(JSON.stringify([model, pooling]))
    .digest("hex")
    .slice(0, 12);
  const homeDir = join(dataDir, "onnx", key);
  return {
    homeDir,
    socketPath: boundedUnixSocketPath(homeDir, "onnx.sock"),
    pidFile: join(homeDir, "onnx-daemon.pid"),
  };
}
