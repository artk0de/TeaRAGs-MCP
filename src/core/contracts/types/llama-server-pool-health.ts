/**
 * Provisioning state of a managed llama-server pool, as `infraHealth` and the
 * `prime` digest report it (bd tea-rags-mcp-lfs8e.8). Absent = healthy: no
 * ensure in flight and none failed since the last success.
 */
export interface LlamaServerPoolHealth {
  model: string;
  /**
   * `provisioning` — an ensure is in flight; `degraded` — in flight after a
   * retried attempt failed; `failed` — the last ensure threw.
   */
  state: "provisioning" | "degraded" | "failed";
  /** Phase of the ensure in flight (`downloading`, `benchmarking`, …). */
  phase?: string;
  percent?: number;
  /** `LlamaServerPoolProvisionError#failure` (`network`, `checksum`, …) when that is what failed. */
  failure?: string;
  /** One line naming the model and what is wrong. */
  message: string;
  /** The typed error's remedy, when it carried one. */
  hint?: string;
}

/** The one line get_index_status and the prime digest render for a pool that is not healthy. */
export function formatLlamaServerPoolHealthLine(health: LlamaServerPoolHealth): string {
  const line = `llama-server pool (${health.state}): ${health.message}`;
  return health.hint ? `${line} — hint: ${health.hint}` : line;
}

/** Where `infraHealth` reads a managed pool's state from (the bootstrap's process pool runtime). */
export interface LlamaServerPoolHealthReader {
  readLlamaServerPoolHealth: (model: string) => LlamaServerPoolHealth | undefined;
}
