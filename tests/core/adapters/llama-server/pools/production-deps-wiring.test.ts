/**
 * The production seams of the llama-server pools beyond the offline basics
 * pinned in production-deps.test.ts: the real HTTP fetch, the `--version`
 * probe of a binary, the managed-install / PATH / local-import lookups, and the
 * dispatcher composed over all of them on an empty data dir.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  productionLlamaServerPoolDispatcher,
  productionLlamaServerPoolProvisionerDeps,
  productionLlamaServerPoolsDeps,
} from "../../../../../src/core/adapters/llama-server/pools/production-deps.js";

let dir: string | undefined;
let server: Server | undefined;

afterEach(async () => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
  if (server) {
    const s = server;
    await new Promise<void>((resolve) => {
      s.close(() => {
        resolve();
      });
    });
  }
  server = undefined;
});

async function serveOnce(body: string): Promise<string> {
  server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(body);
  });
  const s = server;
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  const { port } = s.address() as { port: number };
  return `http://127.0.0.1:${port}/health`;
}

describe("productionLlamaServerPoolsDeps — network seam", () => {
  it("fetches over real HTTP from a pool endpoint", async () => {
    dir = mkdtempSync(join(tmpdir(), "pools-deps-wiring-"));
    const url = await serveOnce("ok-pool");
    const deps = productionLlamaServerPoolsDeps({ dataDir: dir, env: {}, which: () => null });

    const res = await deps.fetch(url, { method: "GET" });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok-pool");
  });
});

describe("productionLlamaServerPoolProvisionerDeps — binary and install lookups", () => {
  it("reads a binary's --version output and answers null for one that cannot run", async () => {
    dir = mkdtempSync(join(tmpdir(), "provisioner-deps-wiring-"));
    const deps = productionLlamaServerPoolProvisionerDeps({ dataDir: dir, env: {}, which: () => null });

    const version = await deps.readVersion?.(process.execPath);
    expect(version).toContain(process.version);
    expect(await deps.readVersion?.(join(dir, "no-such-llama-server"))).toBeNull();
  });

  it("ignores an empty LLAMA_SERVER_PATH and reports the PATH binary separately", () => {
    dir = mkdtempSync(join(tmpdir(), "provisioner-deps-wiring-"));
    const seen: string[] = [];
    const deps = productionLlamaServerPoolProvisionerDeps({
      dataDir: dir,
      env: { LLAMA_SERVER_PATH: "" },
      which: (cmd) => {
        seen.push(cmd);
        return cmd === "llama-server" ? "/usr/local/bin/llama-server" : null;
      },
    });

    expect(deps.resolveBinary()).toBeNull();
    expect(deps.pathBinary?.()).toBe("/usr/local/bin/llama-server");
    expect(seen).toContain("llama-server");
  });

  it("finds no managed install and no local GGUF import in a fresh data dir", async () => {
    dir = mkdtempSync(join(tmpdir(), "provisioner-deps-wiring-"));
    const deps = productionLlamaServerPoolProvisionerDeps({ dataDir: dir, env: {}, which: () => null });

    expect(deps.listManagedInstalls?.()).toEqual([]);
    expect(deps.findLocalImport).toBeTypeOf("function");
    expect(await deps.findLocalImport?.("nomic-embed-text")).toBeUndefined();
  });
});

describe("productionLlamaServerPoolDispatcher", () => {
  it("composes a dispatcher that serves nothing and has nothing in flight over an empty data dir", async () => {
    dir = mkdtempSync(join(tmpdir(), "pool-dispatcher-wiring-"));
    const lines: string[] = [];
    const dispatcher = productionLlamaServerPoolDispatcher({
      dataDir: dir,
      env: {},
      which: () => null,
      instances: 1,
      idleSeconds: 60,
      log: (line) => lines.push(line),
    });

    expect(await dispatcher.servingEndpoints("nomic-embed-text")).toEqual([]);
    expect(dispatcher.inFlight("nomic-embed-text")).toBeUndefined();
    // A provision event for a model with no ensure in flight is ignored.
    dispatcher.onProvisionEvent({ model: "nomic-embed-text", phase: "downloading" });
    expect(dispatcher.inFlight("nomic-embed-text")).toBeUndefined();
    expect(lines).toEqual([]);
  });
});
