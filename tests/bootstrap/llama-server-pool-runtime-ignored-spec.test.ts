/**
 * The process dispatcher is built over the FIRST spec (one data dir, one pool
 * size, one idle timeout per process). A later project whose stamp names other
 * LLAMA_SERVER_INSTANCES / LLAMA_SERVER_IDLE_SECONDS gets the values in force,
 * and is told so once per process instead of silently (bd tea-rags-mcp-qveqf).
 */

import { describe, expect, it, vi } from "vitest";

import {
  LlamaServerPoolRuntime,
  type LlamaServerPoolDispatcherPort,
} from "../../src/bootstrap/llama-server-pool-runtime.js";

function runtime() {
  const lines: string[] = [];
  const port: LlamaServerPoolDispatcherPort = { ensurePool: vi.fn(), inFlight: vi.fn() };
  const buildDispatcher = vi.fn(() => port);
  return {
    lines,
    buildDispatcher,
    runtime: new LlamaServerPoolRuntime({ buildDispatcher, log: (l) => lines.push(l) }),
  };
}

describe("LlamaServerPoolRuntime#dispatcherFor — ignored spec notice", () => {
  it("says nothing when every caller asks for the spec in force", () => {
    const { runtime: rt, lines } = runtime();
    const spec = { dataDir: "/d", instances: "auto" as const, idleSeconds: 300 };

    const a = rt.dispatcherFor(spec);
    const b = rt.dispatcherFor({ ...spec });

    expect(b).toBe(a);
    expect(lines).toEqual([]);
  });

  it("names the values in force, once per process, when a later spec differs", () => {
    const { runtime: rt, lines } = runtime();
    rt.dispatcherFor({ dataDir: "/d", instances: "auto", idleSeconds: 300 });

    rt.dispatcherFor({ dataDir: "/d", instances: 4, idleSeconds: 600 });
    rt.dispatcherFor({ dataDir: "/d", instances: 2, idleSeconds: 900 });

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("LLAMA_SERVER_INSTANCES=auto");
    expect(lines[0]).toContain("LLAMA_SERVER_IDLE_SECONDS=300");
    expect(lines[0]).toContain("instances=4");
    expect(lines[0]).toContain("idleSeconds=600");
  });
});
