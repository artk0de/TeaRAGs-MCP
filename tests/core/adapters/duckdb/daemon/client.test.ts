import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { fixturePhysicalCollectionName } from "../../../__helpers__/collection-identity.js";
import { DaemonGraphDbClient } from "../../../../../src/core/adapters/duckdb/daemon/client.js";
import {
  decodeFrames,
  encodeFrame,
  type DaemonRequest,
} from "../../../../../src/core/adapters/duckdb/daemon/protocol.js";

let dir: string;
let srv: Server | undefined;
afterEach(async () => {
  await new Promise<void>((res) => {
    if (srv) {
      srv.close(() => {
        res();
      });
    } else {
      res();
    }
  });
  srv = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function echoServer(socketPath: string, onReq: (r: DaemonRequest) => unknown): Promise<void> {
  srv = createServer((sock) => {
    let buf = "";
    sock.on("data", (d) => {
      buf += d.toString("utf8");
      const { frames, rest } = decodeFrames(buf);
      buf = rest;
      for (const f of frames) {
        const req = JSON.parse(f) as DaemonRequest;
        sock.write(encodeFrame({ id: req.id, ok: true, result: onReq(req) }));
      }
    });
  });
  srv.unref();
  const server = srv;
  return new Promise((res) => {
    server.listen(socketPath, () => {
      res();
    });
  });
}

/**
 * Like `echoServer`, but `onReq` may return an `Error` to answer `ok: false` —
 * used to stand in for a daemon whose build predates an op.
 */
async function faultyServer(socketPath: string, onReq: (r: DaemonRequest) => unknown): Promise<void> {
  srv = createServer((sock) => {
    let buf = "";
    sock.on("data", (d) => {
      buf += d.toString("utf8");
      const { frames, rest } = decodeFrames(buf);
      buf = rest;
      for (const f of frames) {
        const req = JSON.parse(f) as DaemonRequest;
        const out = onReq(req);
        sock.write(
          encodeFrame(
            out instanceof Error
              ? { id: req.id, ok: false, error: { name: out.name, message: out.message } }
              : { id: req.id, ok: true, result: out },
          ),
        );
      }
    });
  });
  srv.unref();
  const server = srv;
  return new Promise((res) => {
    server.listen(socketPath, () => {
      res();
    });
  });
}

describe("DaemonGraphDbClient", () => {
  it("upsertFile sends an upsertFile request and resolves on ok", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    await client.upsertFile({ relPath: "a.ts", language: "typescript" }, { fileEdges: [], methodEdges: [] });
    await client.close();

    expect(seen.map((r) => r.op)).toContain("upsertFile");
    // The request must carry the collection injected by the client.
    const upsert = seen.find((r) => r.op === "upsertFile");
    expect((upsert?.params as { collection: string }).collection).toBe("code_x_v1");
  });

  it("getCallers / getCallees / findCycles proxy through the daemon socket and resolve the result", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    // Echo server returns a deterministic payload per read op so the client
    // proxy round-trip can be asserted end-to-end.
    await echoServer(socketPath, (r) => {
      seen.push(r);
      if (r.op === "getCallers") {
        return [{ sourceSymbolId: "A#run", sourceRelPath: "a.ts", callExpression: "b.help()" }];
      }
      if (r.op === "getCallees") {
        return [{ targetSymbolId: "B#help", targetRelPath: "b.ts", callExpression: "b.help()" }];
      }
      if (r.op === "findCycles") {
        return [{ cycleId: 0, scope: "file", members: ["a.ts", "b.ts"] }];
      }
      return null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();

    const callers = await client.getCallers("B#help");
    const callees = await client.getCallees("A#run");
    const cycles = await client.findCycles("file");
    await client.close();

    expect(callers).toEqual([{ sourceSymbolId: "A#run", sourceRelPath: "a.ts", callExpression: "b.help()" }]);
    expect(callees).toEqual([{ targetSymbolId: "B#help", targetRelPath: "b.ts", callExpression: "b.help()" }]);
    expect(cycles).toEqual([{ cycleId: 0, scope: "file", members: ["a.ts", "b.ts"] }]);
    // Each read op carries the client-injected collection + its query param.
    expect(seen.map((r) => r.op)).toEqual(["getCallers", "getCallees", "findCycles"]);
    expect(seen.every((r) => r.params.collection === "code_x_v1")).toBe(true);
    expect((seen[0].params as { symbolId: string }).symbolId).toBe("B#help");
    expect((seen[2].params as { scope: string }).scope).toBe("file");
  });

  it("getAmbiguousCallersByMember proxies member + limit over the socket (f2jsb A4)", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return r.op === "getAmbiguousCallersByMember"
        ? [{ sourceSymbolId: "Runner#go", sourceRelPath: "runner.rb", callExpression: "x.firm", candidateCount: 240 }]
        : null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const rows = await client.getAmbiguousCallersByMember("firm", 25);
    await client.close();

    expect(rows).toEqual([
      { sourceSymbolId: "Runner#go", sourceRelPath: "runner.rb", callExpression: "x.firm", candidateCount: 240 },
    ]);
    const req = seen.find((r) => r.op === "getAmbiguousCallersByMember");
    expect(req?.params).toMatchObject({ collection: "code_x_v1", member: "firm", limit: 25 });
  });

  it("findCycles forwards a pathPattern scope filter over the socket", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return r.op === "findCycles" ? [] : null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    await client.findCycles("method", "**/domains/ingest/**");
    await client.close();

    const req = seen.find((r) => r.op === "findCycles");
    expect(req?.params).toMatchObject({ scope: "method", pathPattern: "**/domains/ingest/**" });
  });

  it("the full write subset proxies the matching op + injected collection over the socket", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v9"));
    await client.init();
    await client.removeSymbolsForFile("a.ts");
    await client.checkpoint();
    await client.computeAndPersistCyclesAndSignals();
    await client.finalizeReindex("code_x_v8", "code_x_v9");
    await client.close();

    expect(seen.map((r) => r.op)).toEqual([
      "removeSymbolsForFile",
      "checkpoint",
      "computeAndPersistCyclesAndSignals",
      "finalizeReindex",
    ]);
    // Every request carries the client-injected collection.
    expect(seen.every((r) => r.params.collection === "code_x_v9")).toBe(true);
    // finalizeReindex threads both versions through params.
    const fin = seen.find((r) => r.op === "finalizeReindex");
    expect(fin?.params).toMatchObject({ oldVersion: "code_x_v8", newVersion: "code_x_v9" });
  });

  it("the full codegraph read surface proxies through the daemon socket and resolves the server result", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    // Echo server returns a deterministic, op-specific payload so every proxied
    // read can be asserted end-to-end — none must throw UnsupportedDaemonReadError.
    const replies: Partial<Record<DaemonRequest["op"], unknown>> = {
      getFanIn: 3,
      getFanOut: 7,
      getCalledByCount: 11,
      getCallSiteCount: 13,
      getTransitiveImpact: 42,
      getFileMetricsBulk: [["a.ts", { fanIn: 3, fanOut: 7, transitiveImpact: 42 }]],
      getPageRank: 0.25,
      hasData: true,
      listAllSymbols: [{ symbolId: "A#run", fqName: "A.run", shortName: "run", relPath: "a.ts", scope: [] }],
      listAdjacency: [["a.ts", ["b.ts", "c.ts"]]],
    };
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return replies[r.op] ?? null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();

    expect(await client.getFanIn("a.ts")).toBe(3);
    expect(await client.getFanOut("a.ts")).toBe(7);
    expect(await client.getCalledByCount("Foo#bar")).toBe(11);
    expect(await client.getCallSiteCount("Foo#bar")).toBe(13);
    expect(await client.getTransitiveImpact("a.ts", 4)).toBe(42);
    // getFileMetricsBulk serialises as entries over the wire; the client rebuilds the Map.
    expect(await client.getFileMetricsBulk(["a.ts", "b.ts"], 5)).toEqual(
      new Map([["a.ts", { fanIn: 3, fanOut: 7, transitiveImpact: 42 }]]),
    );
    expect(await client.getPageRank("Foo#bar")).toBe(0.25);
    expect(await client.hasData()).toBe(true);
    expect(await client.listAllSymbols()).toEqual([
      { symbolId: "A#run", fqName: "A.run", shortName: "run", relPath: "a.ts", scope: [] },
    ]);
    // listAdjacency serialises as entries over the wire; the client rebuilds the Map.
    expect(await client.listAdjacency("file")).toEqual(new Map([["a.ts", ["b.ts", "c.ts"]]]));

    await client.close();

    // getTransitiveImpact threads maxDepth; getFanIn/getFanOut/removeFile thread relPath.
    const impact = seen.find((r) => r.op === "getTransitiveImpact");
    expect(impact?.params).toMatchObject({ relPath: "a.ts", maxDepth: 4 });
    const bulk = seen.find((r) => r.op === "getFileMetricsBulk");
    expect(bulk?.params).toMatchObject({ relPaths: ["a.ts", "b.ts"], maxDepth: 5 });
    const fanIn = seen.find((r) => r.op === "getFanIn");
    expect((fanIn?.params as { relPath: string }).relPath).toBe("a.ts");
    expect(seen.every((r) => r.params.collection === "code_x_v1")).toBe(true);
  });

  it("degrades getFileMetricsBulk to the per-file reads when the daemon predates the op", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    const fan: Record<string, [number, number, number]> = { "a.ts": [3, 7, 42], "b.ts": [0, 0, 0] };
    // A pool that cannot respawn TOLERATES a daemon from another build
    // (pool.ts: "no respawn hook wired, proceeding with the running daemon"),
    // so a new client can meet an old daemon. That daemon answers an op it
    // never heard of with the dispatcher's fall-through error.
    await faultyServer(socketPath, (r) => {
      seen.push(r);
      if (r.op === "getFileMetricsBulk") return new Error("unknown daemon op: getFileMetricsBulk");
      const { relPath } = r.params as { relPath: string };
      if (r.op === "getFanIn") return fan[relPath][0];
      if (r.op === "getFanOut") return fan[relPath][1];
      if (r.op === "getTransitiveImpact") return fan[relPath][2];
      return null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const metrics = await client.getFileMetricsBulk(["a.ts", "b.ts"]);
    await client.close();

    // Same shape and same absent-means-zero contract as the setwise op.
    expect(metrics).toEqual(new Map([["a.ts", { fanIn: 3, fanOut: 7, transitiveImpact: 42 }]]));
    // It really went the long way round rather than silently answering empty.
    expect(seen.filter((r) => r.op === "getFanIn")).toHaveLength(2);
    expect(seen.filter((r) => r.op === "getTransitiveImpact")).toHaveLength(2);
  });

  it("propagates a genuine daemon failure instead of degrading to the per-file reads", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await faultyServer(socketPath, (r) => {
      seen.push(r);
      if (r.op === "getFileMetricsBulk") return new Error("IO Error: database is invalidated");
      return 0;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    await expect(client.getFileMetricsBulk(["a.ts"])).rejects.toThrow("database is invalidated");
    await client.close();

    // A real error must NOT turn into a 30x-slower read-back that hides it.
    expect(seen.some((r) => r.op === "getFanIn")).toBe(false);
  });

  it("the full codegraph write surface proxies the matching op + injected collection over the socket", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_w_v1"));
    await client.init();
    await client.removeFile("a.ts");
    await client.upsertSymbols("a.ts", [
      { symbolId: "A#run", fqName: "A.run", shortName: "run", relPath: "a.ts", scope: [] },
    ]);
    await client.updateSymbolChunkIds("a.ts", new Map([["A#run", "chunk_abc"]]));
    await client.replaceCycles("file", [["a.ts", "b.ts"]]);
    await client.replacePageRanks(new Map([["A#run", 0.5]]));
    await client.close();

    expect(seen.map((r) => r.op)).toEqual([
      "removeFile",
      "upsertSymbols",
      "updateSymbolChunkIds",
      "replaceCycles",
      "replacePageRanks",
    ]);
    expect(seen.every((r) => r.params.collection === "code_w_v1")).toBe(true);
    const upsert = seen.find((r) => r.op === "upsertSymbols");
    expect((upsert?.params as { relPath: string }).relPath).toBe("a.ts");
    const chunkIds = seen.find((r) => r.op === "updateSymbolChunkIds");
    expect(chunkIds?.params).toMatchObject({ relPath: "a.ts", chunkIds: [["A#run", "chunk_abc"]] });
    const cycles = seen.find((r) => r.op === "replaceCycles");
    expect(cycles?.params).toMatchObject({ scope: "file", sccs: [["a.ts", "b.ts"]] });
    // replacePageRanks Map serialises as entries over the wire.
    const ranks = seen.find((r) => r.op === "replacePageRanks");
    expect((ranks?.params as { ranks: [string, number][] }).ranks).toEqual([["A#run", 0.5]]);
  });

  it("updateSymbolChunkIdsBulk proxies the whole pass as ONE op with map entries per file", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_w_v1"));
    await client.init();
    await client.updateSymbolChunkIdsBulk([
      { relPath: "a.ts", chunkIds: new Map([["A#run", "chunk_a"]]) },
      { relPath: "b.ts", chunkIds: new Map([["B#go", "chunk_b"]]) },
    ]);
    await client.close();

    // One round-trip for the whole pass — the per-file op must not reappear.
    expect(seen.map((r) => r.op)).toEqual(["updateSymbolChunkIdsBulk"]);
    // A Map does not survive JSON, so each file's join travels as entries.
    expect(seen[0].params).toMatchObject({
      collection: "code_w_v1",
      entries: [
        { relPath: "a.ts", chunkIds: [["A#run", "chunk_a"]] },
        { relPath: "b.ts", chunkIds: [["B#go", "chunk_b"]] },
      ],
    });
  });

  it("findSymbolChunk proxies through the daemon socket and resolves the result", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      if (r.op === "findSymbolChunk") {
        return { relPath: "a.ts", chunkId: "chunk_abc" };
      }
      return null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const result = await client.findSymbolChunk("A#run");
    await client.close();

    expect(result).toEqual({ relPath: "a.ts", chunkId: "chunk_abc" });
    const req = seen.find((r) => r.op === "findSymbolChunk");
    expect((req?.params as { symbolId: string }).symbolId).toBe("A#run");
  });

  it("findSymbolChunks proxies a whole id list in ONE daemon request (bd tea-rags-mcp-4qdj0)", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    const answer = [
      { symbolId: "A#run", location: { relPath: "a.ts", chunkId: "chunk_abc" } },
      { symbolId: "B#gone", location: null },
    ];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return r.op === "findSymbolChunks" ? answer : null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const result = await client.findSymbolChunks(["A#run", "B#gone"]);
    await client.close();

    expect(result).toEqual(answer);
    const requests = seen.filter((r) => r.op === "findSymbolChunks");
    expect(requests).toHaveLength(1);
    expect((requests[0].params as { symbolIds: string[] }).symbolIds).toEqual(["A#run", "B#gone"]);
  });

  it("streamAdjacency STILL throws UnsupportedDaemonReadError (daemon-internal, never proxied)", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    await echoServer(socketPath, () => null);
    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();

    // streamAdjacency is the ONLY read that stays daemon-internal: the heavy
    // analysis runs inside the daemon (computeAndPersistCyclesAndSignals) and
    // must NOT stream over IPC. It throws on first iteration.
    await expect(async () => {
      for await (const _ of client.streamAdjacency("method")) {
        /* unreachable — first next() throws */
      }
    }).rejects.toThrow(/streamAdjacency/);

    await client.close();
  });

  it("close() rejects any in-flight call awaiting a response", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    // Server that NEVER responds — the call stays pending until close.
    // Track connections so the test can destroy them itself (a hung
    // never-responding socket would otherwise stall the afterEach close).
    const conns = new Set<Socket>();
    const noReplyServer = createServer((sock) => {
      conns.add(sock);
      sock.on("close", () => conns.delete(sock));
    });
    noReplyServer.unref();
    await new Promise<void>((res) => {
      noReplyServer.listen(socketPath, () => {
        res();
      });
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const pending = client.checkpoint();
    await client.close();
    await expect(pending).rejects.toThrow(/closed before response/);

    for (const c of conns) c.destroy();
    await new Promise<void>((res) => {
      noReplyServer.close(() => {
        res();
      });
    });
  });

  it("calling a write op after close() throws (no live socket)", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    await echoServer(socketPath, () => null);
    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    await client.close();
    await expect(client.checkpoint()).rejects.toThrow(/before init|after close/);
  });

  it("init() retries the connect until the daemon's socket appears (spawn race)", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "late.sock");

    // The server starts listening ~150ms AFTER init() is called — simulating
    // the detached-spawn → connect race the daemon default exposes. init()
    // must keep retrying the connect rather than reject on the first ENOENT.
    const seen: DaemonRequest[] = [];
    const startServerLate = setTimeout(() => {
      void echoServer(socketPath, (r) => {
        seen.push(r);
        return null;
      });
    }, 150);

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_late_v1"), {
      connectTimeoutMs: 5000,
      retryDelayMs: 50,
    });
    await client.init();
    // A real round-trip after the late connect proves the socket is usable.
    await client.upsertFile({ relPath: "a.ts", language: "typescript" }, { fileEdges: [], methodEdges: [] });
    await client.close();

    clearTimeout(startServerLate);
    expect(seen.map((r) => r.op)).toContain("upsertFile");
  });

  it("handshake() sends the client build fingerprint and resolves the daemon's fingerprint", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return r.op === "handshake" ? { buildFingerprint: "daemon-fp" } : null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_hs_v1"));
    await client.init();
    const result = await client.handshake("client-fp");
    await client.close();

    expect(result).toEqual({ buildFingerprint: "daemon-fp" });
    const req = seen.find((r) => r.op === "handshake");
    expect(req?.params).toMatchObject({ collection: "code_hs_v1", buildFingerprint: "client-fp" });
  });

  it("handshake() against a LEGACY daemon (null result) resolves null — no fingerprint, no restart signal", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    // Legacy daemon answers every op with null (the pre-fingerprint handshake shape).
    await echoServer(socketPath, () => null);

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_hs_v1"));
    await client.init();
    expect(await client.handshake("client-fp")).toBeNull();
    await client.close();
  });

  it("requestShutdown() sends the shutdown op and resolves on the daemon's ack", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_hs_v1"));
    await client.init();
    await client.requestShutdown();
    await client.close();

    expect(seen.map((r) => r.op)).toContain("shutdown");
  });

  it("init() rejects within the configured timeout when no daemon ever appears", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "never.sock");
    // No server is ever started. init() must give up after connectTimeoutMs
    // rather than retry forever.
    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_never_v1"), {
      connectTimeoutMs: 300,
      retryDelayMs: 50,
    });
    const start = Date.now();
    await expect(client.init()).rejects.toThrow();
    const elapsed = Date.now() - start;
    // Bounded: gave up near the configured timeout, not after the default 5s.
    expect(elapsed).toBeLessThan(2000);
  });

  // The spawn discards the daemon's own output, so a daemon that died on
  // startup reaches the caller as a bare ENOENT on the socket. The message has
  // to say where the daemon's side of the story was written down.
  it("init() failure names the daemon log so the operator can find the cause", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "codegraph-daemon.sock");
    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_never_v1"), {
      connectTimeoutMs: 200,
      retryDelayMs: 50,
    });

    await expect(client.init()).rejects.toThrow(join(dir, "codegraph-daemon.log"));
  });

  // The daemon proxies whole result sets as one frame, so any response bigger
  // than a socket chunk (~64KB) reaches the client split across several `data`
  // events. Non-ASCII content must survive that split: decoding each chunk on
  // its own turns a straddling multi-byte character into U+FFFD.
  // The daemon exits on its own after 30s idle (IDLE_SHUTDOWN_MS), and the pool
  // caches one client per collection for the life of the process — so a client
  // outliving its daemon is the NORMAL case, not an edge case. A call in flight
  // when that happens used to sit in `pending` forever: nothing rejects it, and
  // `call` sets no timeout. Observed as a graph query hanging 30 minutes at 0%
  // CPU until the MCP idle timeout killed it.
  it("rejects an in-flight call when the daemon drops the connection", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    srv = createServer((sock: Socket) => {
      // Accept, take the request, then vanish without answering — what an
      // idle-exiting daemon looks like from this side.
      sock.on("data", () => {
        sock.destroy();
      });
    });
    srv.unref();
    await new Promise<void>((res) => {
      (srv as Server).listen(socketPath, () => {
        res();
      });
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    await expect(client.getCallers("Foo#bar")).rejects.toThrow(/connection/i);
  });

  // Once the socket is gone the client must say so immediately rather than
  // queue another promise nobody will ever settle. The pool reads this to know
  // the cached client is spent and a reconnect is due.
  it("reports itself disconnected and fails fast after the daemon drops the connection", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    srv = createServer((sock: Socket) => {
      sock.on("data", () => {
        sock.destroy();
      });
    });
    srv.unref();
    await new Promise<void>((res) => {
      (srv as Server).listen(socketPath, () => {
        res();
      });
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    expect(client.isConnected()).toBe(true);
    await expect(client.getCallers("Foo#bar")).rejects.toThrow();

    expect(client.isConnected()).toBe(false);
    await expect(client.getCallers("Foo#bar")).rejects.toThrow(/before init\(\) \/ after close\(\)/);
  });

  it("round-trips a response larger than one socket chunk with non-ASCII content intact", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const symbols = Array.from({ length: 4000 }, (_, i) => ({
      symbolId: `Пользователь${i}#обработать→日本語・🚀`,
      relPath: `app/models/пользователь_${i}.rb`,
      kind: "method" as const,
      startLine: i,
      endLine: i + 1,
    }));
    await echoServer(socketPath, () => symbols);

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const received = await client.listAllSymbols();
    await client.close();

    // Larger than a single socket chunk, so the split genuinely happened.
    expect(Buffer.byteLength(JSON.stringify(symbols), "utf8")).toBeGreaterThan(64 * 1024);
    expect(received).toHaveLength(symbols.length);
    expect(received.map((s) => s.symbolId)).toEqual(symbols.map((s) => s.symbolId));
    expect(received.map((s) => s.relPath)).toEqual(symbols.map((s) => s.relPath));
  });
});

describe("DaemonGraphDbClient — readFileDependencyGraph (bd tea-rags-mcp-94hd9)", () => {
  it("proxies the whole-graph read through the daemon socket", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const graph = {
      files: [{ relPath: "a.ts", language: "typescript", symbolCount: 1 }],
      edges: [{ sourceRelPath: "a.ts", targetRelPath: "b.ts", callWeight: 2 }],
    };
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return r.op === "readFileDependencyGraph" ? graph : null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const result = await client.readFileDependencyGraph();
    await client.close();

    expect(result).toEqual(graph);
    expect(seen.find((r) => r.op === "readFileDependencyGraph")?.params).toMatchObject({ collection: "code_x_v1" });
  });
});

describe("DaemonGraphDbClient — readFileReexportEdges (bd tea-rags-mcp-lnor0)", () => {
  it("proxies the re-export edge projection through the daemon socket", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const edges = [{ sourceRelPath: "index.ts", targetRelPath: "a.ts", reexportedExportNames: ["A"] }];
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return r.op === "readFileReexportEdges" ? edges : null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const result = await client.readFileReexportEdges();
    await client.close();

    expect(result).toEqual(edges);
    expect(seen.find((r) => r.op === "readFileReexportEdges")?.params).toMatchObject({ collection: "code_x_v1" });
  });
});

describe("DaemonGraphDbClient — getFileImporters / getFileImports (bd tea-rags-mcp-gfvr8)", () => {
  it("proxies both per-file reads through the daemon socket with the relPath", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const lookup = {
      fileKnown: true,
      edges: [{ sourceRelPath: "a.ts", targetRelPath: "b.ts", importText: "./b", callWeight: 1 }],
    };
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return r.op === "getFileImporters" || r.op === "getFileImports" ? lookup : null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const importers = await client.getFileImporters("b.ts");
    const imports = await client.getFileImports("a.ts");
    await client.close();

    expect(importers).toEqual(lookup);
    expect(imports).toEqual(lookup);
    expect(seen.find((r) => r.op === "getFileImporters")?.params).toMatchObject({
      collection: "code_x_v1",
      relPath: "b.ts",
    });
    expect(seen.find((r) => r.op === "getFileImports")?.params).toMatchObject({
      collection: "code_x_v1",
      relPath: "a.ts",
    });
  });
});

describe("DaemonGraphDbClient — getSymbolVisibilities (bd tea-rags-mcp-sqqkz)", () => {
  it("proxies the batched visibility read through the daemon socket with the symbolIds", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const rows = [
      { relPath: "a.ts", symbolId: "A#x", visibility: "private" },
      { relPath: "a.ts", symbolId: "A#y", visibility: null },
    ];
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return r.op === "getSymbolVisibilities" ? rows : null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const result = await client.getSymbolVisibilities(["A#x", "A#y"]);
    await client.close();

    expect(result).toEqual(rows);
    expect(seen.find((r) => r.op === "getSymbolVisibilities")?.params).toMatchObject({
      collection: "code_x_v1",
      symbolIds: ["A#x", "A#y"],
    });
  });
});

describe("DaemonGraphDbClient — lookupSymbolIdsByShortName (bd tea-rags-mcp-wrosj)", () => {
  it("proxies the short-name suggestion read through the daemon socket with the name and limit", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return r.op === "lookupSymbolIdsByShortName" ? ["A#run", "B.run"] : null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const result = await client.lookupSymbolIdsByShortName("run", 5);
    await client.close();

    expect(result).toEqual(["A#run", "B.run"]);
    expect(seen.find((r) => r.op === "lookupSymbolIdsByShortName")?.params).toMatchObject({
      collection: "code_x_v1",
      shortName: "run",
      limit: 5,
    });
  });
});

describe("DaemonGraphDbClient — getContainerMemberSymbolIds (bd tea-rags-mcp-znzv3)", () => {
  it("proxies the container member read through the daemon socket with the container id and limit", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return r.op === "getContainerMemberSymbolIds" ? ["Shop::Basket#add", "Shop::Basket.build"] : null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const result = await client.getContainerMemberSymbolIds("Shop::Basket", 500);
    await client.close();

    expect(result).toEqual(["Shop::Basket#add", "Shop::Basket.build"]);
    expect(seen.find((r) => r.op === "getContainerMemberSymbolIds")?.params).toMatchObject({
      collection: "code_x_v1",
      containerSymbolId: "Shop::Basket",
      limit: 500,
    });
  });
});

describe("DaemonGraphDbClient — readNonPublicMemberEdges (bd tea-rags-mcp-r8hme.1)", () => {
  it("proxies the convention-privacy candidate read through the daemon socket with the languages", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const rows = [
      {
        sourceRelPath: "app/a.py",
        sourceSymbolId: "run",
        targetRelPath: "pkg/b.py",
        targetSymbolId: "B#_x",
        targetShortName: "_x",
        targetVisibility: null,
        targetLanguage: "python",
        callExpression: "b._x()",
      },
    ];
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return r.op === "readNonPublicMemberEdges" ? rows : null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const result = await client.readNonPublicMemberEdges(["python", "ruby"]);
    await client.close();

    expect(result).toEqual(rows);
    expect(seen.find((r) => r.op === "readNonPublicMemberEdges")?.params).toMatchObject({
      collection: "code_x_v1",
      languages: ["python", "ruby"],
    });
  });
});

describe("DaemonGraphDbClient — cg_identifiers ops (bd tea-rags-mcp-4p3sb.8)", () => {
  it("proxies the identifier write and reads through the daemon socket with their params", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const aggregate = [
      { typeName: "Doc", kind: "local", name: "doc", typeSource: "binding", n: 1, exampleOwner: "A#x" },
    ];
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      if (r.op === "aggregateIdentifiersByType") return aggregate;
      if (r.op === "countIdentifiers") return 3;
      if (r.op === "existingSymbolShortNames") return ["doc"];
      if (r.op === "identifierNameTypes" || r.op === "anchorIdentifierTypes") return [];
      if (r.op === "aggregateIdentifiersByCallee") return [];
      return null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const entries = [
      { relPath: "a.rb", rows: [{ ownerSymbolId: "A#x", kind: "local" as const, name: "doc", line: 1 }] },
    ];
    await client.replaceIdentifiersBulk(entries);
    const byType = await client.aggregateIdentifiersByType({ types: ["Doc"], pathPrefixes: ["app/"] });
    const byCallee = await client.aggregateIdentifiersByCallee({ callees: [{ member: "find", receiver: "Doc" }] });
    const count = await client.countIdentifiers({ types: ["Doc"] });
    const names = await client.identifierNameTypes(["doc"]);
    const anchors = await client.anchorIdentifierTypes(["A#x"]);
    const taken = await client.existingSymbolShortNames(["doc"]);
    await client.close();

    expect(byType).toEqual(aggregate);
    expect(byCallee).toEqual([]);
    expect(count).toBe(3);
    expect(names).toEqual([]);
    expect(anchors).toEqual([]);
    expect(taken).toEqual(["doc"]);
    const params = (op: string) => seen.find((r) => r.op === op)?.params;
    expect(params("replaceIdentifiersBulk")).toMatchObject({ collection: "code_x_v1", entries });
    expect(params("aggregateIdentifiersByType")).toMatchObject({ types: ["Doc"], pathPrefixes: ["app/"] });
    expect(params("aggregateIdentifiersByCallee")).toMatchObject({ callees: [{ member: "find", receiver: "Doc" }] });
    expect(params("countIdentifiers")).toMatchObject({ types: ["Doc"] });
    expect(params("identifierNameTypes")).toMatchObject({ names: ["doc"] });
    expect(params("anchorIdentifierTypes")).toMatchObject({ symbolIds: ["A#x"] });
    expect(params("existingSymbolShortNames")).toMatchObject({ names: ["doc"] });
  });

  it("proxies the type-declaration write with its entries (bd tea-rags-mcp-vi0wx)", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return null;
    });
    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const entries = [
      {
        relPath: "Sources/A.swift",
        rows: [
          {
            language: "swift",
            typeId: "A",
            shortName: "A",
            symbolKind: "class" as const,
            line: 1,
            reopens: false,
            supertypes: ["Base"],
          },
        ],
      },
    ];
    await client.replaceTypeDeclarationsBulk(entries);
    await client.close();

    expect(seen.find((r) => r.op === "replaceTypeDeclarationsBulk")?.params).toMatchObject({
      collection: "code_x_v1",
      entries,
    });
  });

  it("forwards the type aggregate's multiplicity split and same-type sibling count", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return [];
    });
    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    await client.aggregateIdentifiersByType({
      types: ["Doc"],
      groupByLanguage: true,
      groupByMultiplicity: true,
      countSameTypeSiblings: true,
    });
    await client.close();
    expect(seen.find((r) => r.op === "aggregateIdentifiersByType")?.params).toMatchObject({
      types: ["Doc"],
      groupByLanguage: true,
      groupByMultiplicity: true,
      countSameTypeSiblings: true,
    });
  });

  it("proxies the naming-lexicon scope reads with their params (bd tea-rags-mcp-4p3sb.11)", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const byName = [{ name: "doc", kind: "local", typeName: null, n: 2, exampleOwner: "A#x" }];
    const languages = [{ language: "ruby", n: 7 }];
    const sample = [{ kind: "local", name: "doc", typeName: "Doc", boundMember: null, boundReceiver: null, n: 1 }];
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      if (r.op === "aggregateIdentifiersByName") return byName;
      if (r.op === "identifierLanguageCounts") return languages;
      if (r.op === "sampleIdentifierShapes") return sample;
      return null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    expect(await client.aggregateIdentifiersByName({ names: ["doc"], pathPrefixes: ["app/"] })).toEqual(byName);
    expect(await client.identifierLanguageCounts({ pathPrefixes: ["app/"] })).toEqual(languages);
    expect(await client.sampleIdentifierShapes({ limit: 50 })).toEqual(sample);
    await client.close();

    const params = (op: string) => seen.find((r) => r.op === op)?.params;
    expect(params("aggregateIdentifiersByName")).toMatchObject({ names: ["doc"], pathPrefixes: ["app/"] });
    expect(params("identifierLanguageCounts")).toMatchObject({ pathPrefixes: ["app/"] });
    expect(params("sampleIdentifierShapes")).toMatchObject({ collection: "code_x_v1", limit: 50 });
  });

  it("forwards identifierLanguageCounts' path suffixes", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return [];
    });
    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    await client.identifierLanguageCounts({ pathPrefixes: ["app/"], pathSuffixes: [".rb"] });
    await client.close();
    expect(seen.find((r) => r.op === "identifierLanguageCounts")?.params).toMatchObject({
      pathPrefixes: ["app/"],
      pathSuffixes: [".rb"],
    });
  });

  it("forwards groupByLanguage on the type, callee, name and sample reads", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return [];
    });
    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    await client.aggregateIdentifiersByType({ types: ["Doc"], groupByLanguage: true });
    await client.aggregateIdentifiersByCallee({ callees: [{ member: "find" }], groupByLanguage: true });
    await client.aggregateIdentifiersByName({ names: ["doc"], groupByLanguage: true });
    await client.sampleIdentifierShapes({ limit: 5, groupByLanguage: true });
    await client.close();
    for (const op of [
      "aggregateIdentifiersByType",
      "aggregateIdentifiersByCallee",
      "aggregateIdentifiersByName",
      "sampleIdentifierShapes",
    ]) {
      expect(seen.find((r) => r.op === op)?.params, op).toMatchObject({ groupByLanguage: true });
    }
  });
});

describe("DaemonGraphDbClient — type-name rows op (bd tea-rags-mcp-vi0wx)", () => {
  it("proxies readTypeNameRows through the daemon socket with the whole query", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const rows = [{ symbolId: "A", relPath: "src/a.ts", shortName: "A", symbolKind: "class", ancestors: ["Base"] }];
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return r.op === "readTypeNameRows" ? rows : null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const q = {
      pathPrefixes: ["src/"],
      excludePaths: ["src/b.ts"],
      kinds: ["class" as const],
      nonProductionPaths: { caseInsensitive: ["scripts/"], caseSensitive: [] },
    };
    const result = await client.readTypeNameRows(q);
    await client.close();

    expect(result).toEqual(rows);
    expect(seen.find((r) => r.op === "readTypeNameRows")?.params).toEqual({ collection: "code_x_v1", query: q });
  });
});

describe("DaemonGraphDbClient — env variable ops (bd tea-rags-mcp-rgogz)", () => {
  it("proxies both writes and the three reads through the daemon socket", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const row = { name: "APP_PORT", isAlias: false, line: 4, expression: "process.env.APP_PORT" };
    const sampleRows = [{ relPath: ".env.example", name: "APP_PORT" }];
    const answers: Record<string, unknown> = {
      listEnvVariableReads: [{ relPath: "src/port.ts", ...row }],
      listEnvSampleNames: sampleRows,
      getEnvVariableReadCoverage: { trackedFiles: 2, coveredFiles: 1 },
    };
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return answers[r.op] ?? null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const entries = [{ relPath: "src/port.ts", rows: [row] }];
    await client.replaceEnvVariableReadsBulk(entries);
    await client.replaceEnvSampleNames(sampleRows);
    const reads = await client.listEnvVariableReads();
    const names = await client.listEnvSampleNames();
    const coverage = await client.getEnvVariableReadCoverage();
    await client.close();

    const params = (op: string) => seen.find((r) => r.op === op)?.params;
    expect(params("replaceEnvVariableReadsBulk")).toEqual({ collection: "code_x_v1", entries });
    expect(params("replaceEnvSampleNames")).toEqual({ collection: "code_x_v1", rows: sampleRows });
    expect(reads).toEqual(answers.listEnvVariableReads);
    expect(names).toEqual(answers.listEnvSampleNames);
    expect(coverage).toEqual(answers.getEnvVariableReadCoverage);
  });
});

describe("DaemonGraphDbClient — cg_symbols_edges_field ops (bd tea-rags-mcp-zy6hx)", () => {
  it("proxies the field-access write and both reads through the daemon socket", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const row = {
      sourceSymbolId: "Order#total",
      ownerKind: "self" as const,
      ownerType: "Order",
      fieldName: "@items",
      accessKind: "read" as const,
      accessCount: 2,
      firstLine: 4,
    };
    const stored = [{ relPath: "app/order.rb", ...row }];
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return r.op === "readFieldAccessesBySymbols" || r.op === "readFieldAccessesByFiles" ? stored : null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const entries = [{ relPath: "app/order.rb", rows: [row] }];
    await client.replaceFieldAccessesBulk(entries);
    const bySymbols = await client.readFieldAccessesBySymbols(["Order#total"]);
    const byFiles = await client.readFieldAccessesByFiles(["app/order.rb"]);
    await client.close();

    const params = (op: string) => seen.find((r) => r.op === op)?.params;
    expect(params("replaceFieldAccessesBulk")).toEqual({ collection: "code_x_v1", entries });
    expect(params("readFieldAccessesBySymbols")).toEqual({ collection: "code_x_v1", symbolIds: ["Order#total"] });
    expect(params("readFieldAccessesByFiles")).toEqual({ collection: "code_x_v1", relPaths: ["app/order.rb"] });
    expect(bySymbols).toEqual(stored);
    expect(byFiles).toEqual(stored);
  });
});

describe("DaemonGraphDbClient — ontology report op (bd tea-rags-mcp-4p3sb.20)", () => {
  it("proxies both ontology report reads through the daemon socket with the whole query and the excluded names", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const summaryRows = { totals: { identifierRows: 2, symbolRows: 1 }, genericNameCount: 0, genericNames: [] };
    const sectionRows = { evidenceRows: 2, homonyms: [] };
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      if (r.op === "readOntologyReportSummary") return summaryRows;
      return r.op === "readOntologyReportSections" ? sectionRows : null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const q = {
      pathPrefixes: ["app/"],
      extensions: [".rb"],
      nonConceptTypes: [{ extensions: [".rb"], typeNames: ["String"] }],
      nonProductionPaths: { caseInsensitive: [], caseSensitive: [] },
      shadowsMethodExtensions: [],
      sections: ["homonyms" as const],
      limit: 5,
      thresholds: {
        minSupport: 5,
        synonymDominantShareCeiling: 0.8,
        genericMinTypes: 5,
        genericMaxTopTypeShare: 0.5,
        homonymMinTypeRows: 2,
        homonymMinTypeShare: 0.1,
        outlierMinDominantShare: 0.5,
        confidenceSupport: 20,
        namesPerItem: 6,
        groupPool: 20,
      },
    };
    const summary = await client.readOntologyReportSummary(q);
    const sections = await client.readOntologyReportSections(q, ["actor", "data"]);
    await client.close();

    expect(summary).toEqual(summaryRows);
    expect(sections).toEqual(sectionRows);
    expect(seen.find((r) => r.op === "readOntologyReportSummary")?.params).toEqual({
      collection: "code_x_v1",
      query: q,
    });
    expect(seen.find((r) => r.op === "readOntologyReportSections")?.params).toEqual({
      collection: "code_x_v1",
      query: q,
      excludedGenericNames: ["actor", "data"],
    });
  });
});

// bd tea-rags-mcp-vi0wx (spec §6.4): diff mode excludes the changed files from every evidence read.
describe("DaemonGraphDbClient — excludePaths on the naming evidence reads", () => {
  it("forwards excludePaths on every identifier read that takes it", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return r.op === "countIdentifiers" ? 0 : [];
    });
    const excludePaths = ["src/changed.ts"];
    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    await client.aggregateIdentifiersByType({ types: ["Doc"], excludePaths });
    await client.countIdentifiers({ types: ["Doc"], excludePaths });
    await client.aggregateIdentifiersByCallee({ callees: [{ member: "find" }], excludePaths });
    await client.aggregateIdentifiersByName({ names: ["doc"], excludePaths });
    await client.identifierLanguageCounts({ excludePaths });
    await client.sampleIdentifierShapes({ limit: 5, excludePaths });
    await client.identifierNameTypes(["doc"], excludePaths);
    await client.existingSymbolShortNames(["Doc"], excludePaths);
    await client.close();
    for (const op of [
      "aggregateIdentifiersByType",
      "countIdentifiers",
      "aggregateIdentifiersByCallee",
      "aggregateIdentifiersByName",
      "identifierLanguageCounts",
      "sampleIdentifierShapes",
      "identifierNameTypes",
      "existingSymbolShortNames",
    ]) {
      expect(seen.find((r) => r.op === op)?.params, op).toMatchObject({ excludePaths });
    }
  });
});

// bd tea-rags-mcp-89k7k.1.14 / tea-rags-mcp-3vg0x: the daemon is the default read path, and its Maps
// travel as `[id, value][]` entries — the client, not the server, rebuilds them.
describe("DaemonGraphDbClient — readTemporalCochangeGraph", () => {
  const meta = { builtAt: 100, commitCount: 3 };
  const edges = [{ fileA: "a.ts", fileB: "b.yml", support: 2, structurallyLinked: false }];

  it("rebuilds the bundle membership, commit and burst Maps from the daemon's entry tuples", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    const seen: DaemonRequest[] = [];
    await echoServer(socketPath, (r) => {
      seen.push(r);
      return r.op === "readTemporalCochangeGraph"
        ? {
            meta,
            edges,
            bundles: [
              [0, ["a.ts", "b.yml"]],
              [1, ["a.ts"]],
            ],
            bundleCommits: [
              [0, ["s2"]],
              [1, ["s3", "s1"]],
            ],
            bundleBursts: [
              [0, 0],
              [1, 0],
            ],
            bundleTaskIds: [
              [0, ["TD-1"]],
              [1, []],
            ],
          }
        : null;
    });

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const graph = await client.readTemporalCochangeGraph();
    await client.close();

    expect(graph).toEqual({
      meta,
      edges,
      bundles: new Map([
        [0, ["a.ts", "b.yml"]],
        [1, ["a.ts"]],
      ]),
      bundleCommits: new Map([
        [0, ["s2"]],
        [1, ["s3", "s1"]],
      ]),
      bundleBursts: new Map([
        [0, 0],
        [1, 0],
      ]),
      bundleTaskIds: new Map([
        [0, ["TD-1"]],
        [1, []],
      ]),
    });
    expect(seen.find((r) => r.op === "readTemporalCochangeGraph")?.params).toMatchObject({ collection: "code_x_v1" });
  });

  it("leaves membership, commits and bursts absent when a daemon from an older build sends none", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    await echoServer(socketPath, (r) => (r.op === "readTemporalCochangeGraph" ? { meta, edges } : null));

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const graph = await client.readTemporalCochangeGraph();
    await client.close();

    // Absence is silence, never "no bundles": the significance gate then counts every bundle as its own burst.
    expect(graph).toEqual({ meta, edges });
    expect(graph).not.toHaveProperty("bundles");
    expect(graph).not.toHaveProperty("bundleCommits");
    expect(graph).not.toHaveProperty("bundleBursts");
    expect(graph).not.toHaveProperty("bundleTaskIds");
    expect(graph).not.toHaveProperty("bundleFileLines");
    expect(graph).not.toHaveProperty("bundleTimestamps");
  });

  // bd tea-rags-mcp-zf9yz: commit times travel as `[id, seconds][]` entries.
  it("rebuilds the per-bundle commit-time Map from the daemon's entry tuples", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    await echoServer(socketPath, (r) =>
      r.op === "readTemporalCochangeGraph" ? { meta, edges, bundleTimestamps: [[0, 1_760_000_000]] } : null,
    );

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const graph = await client.readTemporalCochangeGraph();
    await client.close();

    expect(graph.bundleTimestamps).toEqual(new Map([[0, 1_760_000_000]]));
  });

  // bd tea-rags-mcp-v2525: rename-sweep verdicts travel as `[id, verdict][]` entries.
  it("rebuilds the per-bundle rename-sweep Map from the daemon's entry tuples", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    await echoServer(socketPath, (r) =>
      r.op === "readTemporalCochangeGraph" ? { meta, edges, bundleRenameSweeps: [[0, true]] } : null,
    );

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const graph = await client.readTemporalCochangeGraph();
    await client.close();

    expect(graph.bundleRenameSweeps).toEqual(new Map([[0, true]]));
  });

  // bd tea-rags-mcp-dm61n: per-file line counts are a Map of Maps — nested entry tuples on the wire.
  it("rebuilds the per-bundle file line-count Maps from the daemon's nested entry tuples", async () => {
    dir = mkdtempSync(join(tmpdir(), "cgc-"));
    const socketPath = join(dir, "d.sock");
    await echoServer(socketPath, (r) =>
      r.op === "readTemporalCochangeGraph"
        ? { meta, edges, bundleFileLines: [[0, [["a.ts", { added: 5, deleted: 2 }]]]] }
        : null,
    );

    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName("code_x_v1"));
    await client.init();
    const graph = await client.readTemporalCochangeGraph();
    await client.close();

    expect(graph.bundleFileLines).toEqual(new Map([[0, new Map([["a.ts", { added: 5, deleted: 2 }]])]]));
  });
});
