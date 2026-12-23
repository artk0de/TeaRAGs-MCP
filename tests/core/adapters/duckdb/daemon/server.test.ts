import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { fixturePhysicalCollectionName } from "../../../__helpers__/collection-identity.js";
import { getBuildFingerprint } from "../../../../../src/core/adapters/duckdb/daemon/build-fingerprint.js";
import { DAEMON_OP_COMMANDS } from "../../../../../src/core/adapters/duckdb/daemon/op-commands.js";
import { CodegraphDaemonServer } from "../../../../../src/core/adapters/duckdb/daemon/server.js";
import { GraphDbClientPool } from "../../../../../src/core/adapters/duckdb/pool.js";
import type { IdentifierRow } from "../../../../../src/core/contracts/types/codegraph-storage.js";
import { createDatabaseMigrationApplier } from "../../../../../src/core/domains/maintenance/migration/database/index.js";
import { InMemoryGlobalSymbolTable } from "../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";
import { nonProductionPathPatterns } from "../../../../../src/core/primitives/paths/file-classification/index.js";

let root: string;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

function makeServer(buildFingerprint?: string) {
  root = mkdtempSync(join(tmpdir(), "cg-daemon-"));
  const pool = new GraphDbClientPool({
    rootDir: root,
    symbolTableFactory: () => new InMemoryGlobalSymbolTable(),
    applyMigrations: createDatabaseMigrationApplier(),
  });
  return { server: new CodegraphDaemonServer(pool, buildFingerprint), pool };
}

describe("CodegraphDaemonServer.handle — handshake build fingerprint (bd tea-rags-mcp-ji56r)", () => {
  it("handshake returns the daemon's build fingerprint and opens the collection when the client matches", async () => {
    const { server, pool } = makeServer("fp-same");
    const c = fixturePhysicalCollectionName("code_fp_match_v1");
    const res = await server.handle({ id: 1, op: "handshake", params: { collection: c, buildFingerprint: "fp-same" } });
    expect(res.ok).toBe(true);
    expect((res as { result: unknown }).result).toEqual({
      buildFingerprint: "fp-same",
      supportedOps: Object.keys(DAEMON_OP_COMMANDS),
    });
    // Matching fingerprints → the daemon opened + migrated the collection DB.
    expect(existsSync(pool.pathFor(c))).toBe(true);
    await pool.closeAll();
  });

  it("handshake from a LEGACY client (no fingerprint) still opens the collection — backward compat", async () => {
    const { server, pool } = makeServer("fp-own");
    const c = fixturePhysicalCollectionName("code_fp_legacy_v1");
    const res = await server.handle({ id: 1, op: "handshake", params: { collection: c } });
    expect(res.ok).toBe(true);
    expect((res as { result: unknown }).result).toEqual({
      buildFingerprint: "fp-own",
      supportedOps: Object.keys(DAEMON_OP_COMMANDS),
    });
    expect(existsSync(pool.pathFor(c))).toBe(true);
    await pool.closeAll();
  });

  it("handshake with a MISMATCHED client fingerprint skips the acquire (stale code must not touch the DB)", async () => {
    const { server, pool } = makeServer("fp-old");
    const c = fixturePhysicalCollectionName("code_fp_mismatch_v1");
    const res = await server.handle({ id: 1, op: "handshake", params: { collection: c, buildFingerprint: "fp-new" } });
    // Still ok — the daemon reports its fingerprint so the CLIENT decides to restart it.
    expect(res.ok).toBe(true);
    expect((res as { result: unknown }).result).toEqual({
      buildFingerprint: "fp-old",
      supportedOps: Object.keys(DAEMON_OP_COMMANDS),
    });
    // The stale daemon must NOT have opened/migrated the DB for this collection.
    expect(existsSync(pool.pathFor(c))).toBe(false);
    await pool.closeAll();
  });

  it("defaults its fingerprint to the module-computed build fingerprint when none is injected", async () => {
    const { server, pool } = makeServer();
    const res = await server.handle({ id: 1, op: "handshake", params: { collection: "code_fp_default_v1" } });
    expect(res.ok).toBe(true);
    const fp = (res as { result: { buildFingerprint?: string } }).result.buildFingerprint;
    expect(fp).toBe(getBuildFingerprint());
    await pool.closeAll();
  });

  it("shutdown op is transport-level — the request dispatcher rejects it with a clear error", async () => {
    const { server, pool } = makeServer();
    const res = await server.handle({ id: 1, op: "shutdown", params: { collection: "code_sd_v1" } });
    expect(res.ok).toBe(false);
    expect((res as { error: { message: string } }).error.message).toMatch(/transport|entry/);
    await pool.closeAll();
  });
});

describe("CodegraphDaemonServer.handle", () => {
  it("upsertFile then computeAndPersistCyclesAndSignals persists with no throw", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_test_v1");
    expect((await server.handle({ id: 1, op: "handshake", params: { collection: c } })).ok).toBe(true);
    const up = await server.handle({
      id: 2,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "a.ts", language: "typescript" },
        edges: { fileEdges: [], methodEdges: [] },
      },
    });
    expect(up.ok).toBe(true);
    const an = await server.handle({ id: 3, op: "computeAndPersistCyclesAndSignals", params: { collection: c } });
    expect(an.ok).toBe(true);
    const { graphDb } = await pool.acquire(c);
    expect(await graphDb.hasData()).toBe(true);
    await pool.closeAll();
  });

  it("returns ok:false with typed error name on a failing op", async () => {
    const { server, pool } = makeServer();
    // unknown op → error response, not a throw
    const res = await server.handle({ id: 9, op: "bogus" as never, params: { collection: "c" } });
    expect(res.ok).toBe(false);
    await pool.closeAll();
  });

  it("computeAndPersistCyclesAndSignals traverses populated adjacency (file + method edges)", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_adj_v1");
    // Two files with a file-import edge AND a method-call edge so the
    // daemon-side analysis walks non-empty adjacency for both scopes.
    await server.handle({
      id: 1,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "a.ts", language: "typescript" },
        edges: {
          fileEdges: [{ targetRelPath: "b.ts", importText: "./b" }],
          methodEdges: [
            {
              sourceSymbolId: "A#run",
              targetSymbolId: "B#help",
              targetRelPath: "b.ts",
              callExpression: "this.b.help()",
            },
          ],
        },
      },
    });
    await server.handle({
      id: 2,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "b.ts", language: "typescript" },
        edges: { fileEdges: [], methodEdges: [] },
      },
    });
    const an = await server.handle({
      id: 3,
      op: "computeAndPersistCyclesAndSignals",
      params: { collection: c },
    });
    expect(an.ok).toBe(true);
    await pool.closeAll();
  });

  // bd tea-rags-mcp-s5ato — the daemon-side compute must weight PageRank by
  // per-edge confidence: a 0.9-confidence dynamic edge routes 9× the rank
  // mass of its 0.1 sibling, so the strong target must out-rank the weak one
  // (unweighted PageRank would rank them identically).
  it("computeAndPersistCyclesAndSignals weights PageRank by per-edge confidence", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_weighted_v1");
    await server.handle({
      id: 1,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "a.ts", language: "typescript" },
        edges: {
          fileEdges: [],
          methodEdges: [
            {
              sourceSymbolId: "A#run",
              targetSymbolId: "B#hot",
              targetRelPath: "b.ts",
              callExpression: "x.hot()",
              edgeKind: "dynamic",
              confidence: 0.9,
            },
            {
              sourceSymbolId: "A#run",
              targetSymbolId: "C#cold",
              targetRelPath: "c.ts",
              callExpression: "x.cold()",
              edgeKind: "dynamic",
              confidence: 0.1,
            },
          ],
        },
      },
    });
    expect(
      (await server.handle({ id: 2, op: "computeAndPersistCyclesAndSignals", params: { collection: c } })).ok,
    ).toBe(true);
    const hot = await server.handle({ id: 3, op: "getPageRank", params: { collection: c, symbolId: "B#hot" } });
    const cold = await server.handle({ id: 4, op: "getPageRank", params: { collection: c, symbolId: "C#cold" } });
    expect(hot.ok).toBe(true);
    expect(cold.ok).toBe(true);
    expect((hot as { result: number }).result).toBeGreaterThan((cold as { result: number }).result);
    await pool.closeAll();
  });

  it("findCycles op forwards pathPattern so the daemon scopes the result by file path", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_cyc_v1");
    // Two independent file-import cycles in distinct scopes: one under
    // domains/ingest/, one under domains/explore/.
    const importCycle = async (a: string, b: string): Promise<void> => {
      await server.handle({
        id: 1,
        op: "upsertFile",
        params: {
          collection: c,
          node: { relPath: a, language: "typescript" },
          edges: { fileEdges: [{ targetRelPath: b, importText: "./x" }], methodEdges: [] },
        },
      });
      await server.handle({
        id: 2,
        op: "upsertFile",
        params: {
          collection: c,
          node: { relPath: b, language: "typescript" },
          edges: { fileEdges: [{ targetRelPath: a, importText: "./x" }], methodEdges: [] },
        },
      });
    };
    await importCycle("src/core/domains/ingest/a.ts", "src/core/domains/ingest/b.ts");
    await importCycle("src/core/domains/explore/x.ts", "src/core/domains/explore/y.ts");
    await server.handle({ id: 3, op: "computeAndPersistCyclesAndSignals", params: { collection: c } });

    const all = await server.handle({ id: 4, op: "findCycles", params: { collection: c, scope: "file" } });
    expect(all.ok).toBe(true);
    expect((all as { result: unknown[] }).result).toHaveLength(2);

    const scoped = await server.handle({
      id: 5,
      op: "findCycles",
      params: { collection: c, scope: "file", pathPattern: "**/domains/ingest/**" },
    });
    expect(scoped.ok).toBe(true);
    const cycles = (scoped as { result: { members: string[] }[] }).result;
    expect(cycles).toHaveLength(1);
    expect(cycles[0].members.slice().sort()).toEqual(["src/core/domains/ingest/a.ts", "src/core/domains/ingest/b.ts"]);
    await pool.closeAll();
  });

  it("removeSymbolsForFile and checkpoint dispatch to the pooled graphDb without throwing", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_ops_v1");
    // Seed a file, then remove its symbols and checkpoint — both are
    // write ops that route through pool.acquire(collection).
    await server.handle({
      id: 1,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "a.ts", language: "typescript" },
        edges: { fileEdges: [], methodEdges: [] },
      },
    });
    const removed = await server.handle({
      id: 2,
      op: "removeSymbolsForFile",
      params: { collection: c, relPath: "a.ts" },
    });
    const checkpointed = await server.handle({ id: 3, op: "checkpoint", params: { collection: c } });
    expect(removed.ok).toBe(true);
    expect(checkpointed.ok).toBe(true);
    await pool.closeAll();
  });

  it("getCallers read op returns the caller edge array after an upsert that creates a caller relationship", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_reads_v1");
    // a.ts: A#run calls B#help in b.ts → b's B#help has a caller A#run.
    await server.handle({
      id: 1,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "a.ts", language: "typescript" },
        edges: {
          fileEdges: [],
          methodEdges: [
            {
              sourceSymbolId: "A#run",
              targetSymbolId: "B#help",
              targetRelPath: "b.ts",
              callExpression: "this.b.help()",
            },
          ],
        },
      },
    });
    await server.handle({
      id: 2,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "b.ts", language: "typescript" },
        edges: { fileEdges: [], methodEdges: [] },
      },
    });
    const res = await server.handle({
      id: 3,
      op: "getCallers",
      params: { collection: c, symbolId: "B#help" },
    });
    expect(res.ok).toBe(true);
    expect(Array.isArray((res as { result: unknown }).result)).toBe(true);
    const callers = (res as { result: { sourceSymbolId: string }[] }).result;
    expect(callers.map((e) => e.sourceSymbolId)).toContain("A#run");
    await pool.closeAll();
  });

  it("getCallees / findCycles read ops return clean empty arrays on an empty graph", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_reads_empty_v1");
    await server.handle({ id: 1, op: "handshake", params: { collection: c } });
    const callees = await server.handle({
      id: 2,
      op: "getCallees",
      params: { collection: c, symbolId: "Nope#missing" },
    });
    const cycles = await server.handle({
      id: 3,
      op: "findCycles",
      params: { collection: c, scope: "file" },
    });
    expect(callees.ok).toBe(true);
    expect((callees as { result: unknown[] }).result).toEqual([]);
    expect(cycles.ok).toBe(true);
    expect((cycles as { result: unknown[] }).result).toEqual([]);
    await pool.closeAll();
  });

  it("dispatches the full proxied surface (reads + writes) against the pooled graphDb without throwing", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_full_v1");
    // a.ts imports b.ts and A#run calls B#help — gives both a file edge and a
    // method edge so the fan/impact/pagerank reads have real data to return.
    await server.handle({
      id: 1,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "a.ts", language: "typescript" },
        edges: {
          fileEdges: [{ targetRelPath: "b.ts", importText: "./b" }],
          methodEdges: [
            {
              sourceSymbolId: "A#run",
              targetSymbolId: "B#help",
              targetRelPath: "b.ts",
              callExpression: "this.b.help()",
            },
          ],
        },
      },
    });
    await server.handle({
      id: 2,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "b.ts", language: "typescript" },
        edges: { fileEdges: [], methodEdges: [] },
      },
    });

    // Persist symbols so listAllSymbols returns rows.
    const sym = await server.handle({
      id: 3,
      op: "upsertSymbols",
      params: {
        collection: c,
        relPath: "a.ts",
        definitions: [{ symbolId: "A#run", fqName: "A.run", shortName: "run", relPath: "a.ts", scope: [] }],
      },
    });
    expect(sym.ok).toBe(true);

    // Run analysis daemon-side, then persist cycles + ranks directly.
    expect(
      (await server.handle({ id: 4, op: "computeAndPersistCyclesAndSignals", params: { collection: c } })).ok,
    ).toBe(true);
    expect(
      (await server.handle({ id: 5, op: "replaceCycles", params: { collection: c, scope: "file", sccs: [] } })).ok,
    ).toBe(true);
    expect(
      (await server.handle({ id: 6, op: "replacePageRanks", params: { collection: c, ranks: [["A#run", 0.5]] } })).ok,
    ).toBe(true);

    // Reads.
    const fanIn = await server.handle({ id: 7, op: "getFanIn", params: { collection: c, relPath: "b.ts" } });
    expect(fanIn.ok).toBe(true);
    expect((fanIn as { result: number }).result).toBe(1); // b imported by a

    const fanOut = await server.handle({ id: 8, op: "getFanOut", params: { collection: c, relPath: "a.ts" } });
    expect((fanOut as { result: number }).result).toBe(1); // a imports b

    expect(
      (await server.handle({ id: 9, op: "getCalledByCount", params: { collection: c, symbolId: "B#help" } })).ok,
    ).toBe(true);
    expect(
      (await server.handle({ id: 10, op: "getCallSiteCount", params: { collection: c, symbolId: "A#run" } })).ok,
    ).toBe(true);
    expect(
      ((await server.handle({ id: 11, op: "hasData", params: { collection: c } })) as { result: unknown }).result,
    ).toBe(true);

    const all = await server.handle({ id: 12, op: "listAllSymbols", params: { collection: c } });
    expect((all as { result: { symbolId: string }[] }).result.map((s) => s.symbolId)).toContain("A#run");

    const impact = await server.handle({
      id: 13,
      op: "getTransitiveImpact",
      params: { collection: c, relPath: "b.ts", maxDepth: 3 },
    });
    expect(impact.ok).toBe(true);

    // Setwise file metrics: serialised as entries, one row per requested root
    // that the graph knows about (b.ts is imported by a.ts; unknown.ts is not).
    const metrics = await server.handle({
      id: 20,
      op: "getFileMetricsBulk",
      params: { collection: c, relPaths: ["b.ts", "unknown.ts"], maxDepth: 5 },
    });
    expect(metrics.ok).toBe(true);
    expect((metrics as { result: [string, { fanIn: number }][] }).result).toEqual([
      ["b.ts", { fanIn: 1, fanOut: 0, transitiveImpact: 1 }],
    ]);

    const adj = await server.handle({ id: 14, op: "listAdjacency", params: { collection: c, scope: "file" } });
    expect(adj.ok).toBe(true);
    // Serialised as entries — a.ts → [b.ts].
    expect((adj as { result: [string, string[]][] }).result).toEqual([["a.ts", ["b.ts"]]]);

    const rank = await server.handle({ id: 15, op: "getPageRank", params: { collection: c, symbolId: "A#run" } });
    expect(rank.ok).toBe(true);

    // removeFile.
    expect((await server.handle({ id: 16, op: "removeFile", params: { collection: c, relPath: "a.ts" } })).ok).toBe(
      true,
    );

    await pool.closeAll();
  });

  it("recordRunStats then getRunStats round-trips the per-receiver-kind breakdown (bd j431)", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_runstats_v1");
    await server.handle({ id: 1, op: "handshake", params: { collection: c } });
    const rec = await server.handle({
      id: 2,
      op: "recordRunStats",
      params: {
        collection: c,
        rows: [
          {
            language: "typescript",
            receiverKind: "constant",
            attempted: 100,
            resolved: 90,
            externalSkipped: 7,
            unresolvable: 0,
          },
          {
            language: "ruby",
            receiverKind: "bareCall",
            attempted: 50,
            resolved: 10,
            externalSkipped: 0,
            unresolvable: 3,
          },
        ],
      },
    });
    expect(rec.ok).toBe(true);
    const got = await server.handle({ id: 3, op: "getRunStats", params: { collection: c } });
    expect(got.ok).toBe(true);
    // ORDER BY language, receiver_kind → ruby/bareCall before typescript/constant.
    expect((got as { result: unknown }).result).toEqual([
      // noInProjectDef defaults to 0 (input omitted it) and round-trips back.
      {
        language: "ruby",
        receiverKind: "bareCall",
        attempted: 50,
        resolved: 10,
        externalSkipped: 0,
        unresolvable: 3,
        noInProjectDef: 0,
        coreAmbiguous: 0,
        ambiguousFanout: 0,
        unnarrowedTemplate: 0,
        narrowed: 0,
        narrowEmpty: 0,
        paramTyped: 0,
        schemaAttribute: 0,
      },
      {
        language: "typescript",
        receiverKind: "constant",
        attempted: 100,
        resolved: 90,
        externalSkipped: 7,
        unresolvable: 0,
        noInProjectDef: 0,
        coreAmbiguous: 0,
        ambiguousFanout: 0,
        unnarrowedTemplate: 0,
        narrowed: 0,
        narrowEmpty: 0,
        paramTyped: 0,
        schemaAttribute: 0,
      },
    ]);
    await pool.closeAll();
  });

  // bd tea-rags-mcp-xpmwg — the per-file resolve write is a daemon op of its own.
  // A covered language must read back as the SUM of its files' tallies.
  it("recordFileResolveStats then getRunStats aggregates a covered language's per-file tallies", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_file_resolve_stats_v1");
    await server.handle({ id: 1, op: "handshake", params: { collection: c } });
    const tally = (attempted: number, resolved: number) => ({
      receiverKind: "constant",
      attempted,
      resolved,
      externalSkipped: 0,
      unresolvable: 0,
    });
    const rec = await server.handle({
      id: 2,
      op: "recordFileResolveStats",
      params: {
        collection: c,
        write: {
          files: [
            { relPath: "src/a.ts", language: "typescript", rows: [tally(4, 3)] },
            { relPath: "src/b.ts", language: "typescript", rows: [tally(6, 6)] },
          ],
          completeLanguages: ["typescript"],
        },
      },
    });
    expect(rec.ok).toBe(true);
    const got = await server.handle({ id: 3, op: "getRunStats", params: { collection: c } });
    expect(got.ok).toBe(true);
    expect((got as { result: unknown }).result).toEqual([
      {
        language: "typescript",
        receiverKind: "constant",
        attempted: 10,
        resolved: 9,
        externalSkipped: 0,
        unresolvable: 0,
        noInProjectDef: 0,
        coreAmbiguous: 0,
        ambiguousFanout: 0,
        unnarrowedTemplate: 0,
        narrowed: 0,
        narrowEmpty: 0,
        paramTyped: 0,
        schemaAttribute: 0,
      },
    ]);
    await pool.closeAll();
  });

  it("dispatches getCalleeEdges and serialises the Map as entries", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_callee_edges_v1");
    // a.ts: A#run calls B#help (b.ts) AND C#aid (c.ts) — A has two callee edges.
    // The Task-3 SQL ORDERs BY source_symbol_id, target_symbol_id, so for source
    // "A#run" the targets come back sorted: B#help < C#aid.
    await server.handle({
      id: 1,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "a.ts", language: "typescript" },
        edges: {
          fileEdges: [],
          methodEdges: [
            {
              sourceSymbolId: "A#run",
              targetSymbolId: "B#help",
              targetRelPath: "b.ts",
              callExpression: "this.b.help()",
            },
            { sourceSymbolId: "A#run", targetSymbolId: "C#aid", targetRelPath: "c.ts", callExpression: "this.c.aid()" },
          ],
        },
      },
    });
    const res = await server.handle({ id: 2, op: "getCalleeEdges", params: { collection: c, symbolIds: ["A#run"] } });
    expect(res.ok).toBe(true);
    // Map serialises as [key, value][] entries over the wire; targets sorted by SQL.
    expect((res as { result: [string, string[]][] }).result).toEqual([["A#run", ["B#help", "C#aid"]]]);
    await pool.closeAll();
  });

  it("updateSymbolChunkIds dispatches the write op and returns null", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_chunk_ids_v1");
    await server.handle({
      id: 1,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "x.ts", language: "typescript" },
        edges: { fileEdges: [], methodEdges: [] },
      },
    });
    await server.handle({
      id: 2,
      op: "upsertSymbols",
      params: {
        collection: c,
        relPath: "x.ts",
        definitions: [{ symbolId: "X#run", fqName: "X.run", shortName: "run", relPath: "x.ts", scope: [] }],
      },
    });
    const res = await server.handle({
      id: 3,
      op: "updateSymbolChunkIds",
      params: { collection: c, relPath: "x.ts", chunkIds: [["X#run", "chunk_42"]] },
    });
    expect(res.ok).toBe(true);
    expect((res as { result: null }).result).toBeNull();
    await pool.closeAll();
  });

  it("updateSymbolChunkIdsBulk dispatches one write op covering every file in the pass", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_chunk_ids_bulk_v1");
    await server.handle({
      id: 1,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "x.ts", language: "typescript" },
        edges: { fileEdges: [], methodEdges: [] },
      },
    });
    await server.handle({
      id: 2,
      op: "upsertSymbols",
      params: {
        collection: c,
        relPath: "x.ts",
        definitions: [{ symbolId: "X#run", fqName: "X.run", shortName: "run", relPath: "x.ts", scope: [] }],
      },
    });
    await server.handle({
      id: 3,
      op: "upsertSymbols",
      params: {
        collection: c,
        relPath: "y.ts",
        definitions: [{ symbolId: "Y#go", fqName: "Y.go", shortName: "go", relPath: "y.ts", scope: [] }],
      },
    });

    const res = await server.handle({
      id: 4,
      op: "updateSymbolChunkIdsBulk",
      params: {
        collection: c,
        entries: [
          { relPath: "x.ts", chunkIds: [["X#run", "chunk_42"]] },
          { relPath: "y.ts", chunkIds: [["Y#go", "chunk_43"]] },
        ],
      },
    });

    expect(res.ok).toBe(true);
    expect((res as { result: null }).result).toBeNull();
    const found = await server.handle({ id: 5, op: "findSymbolChunk", params: { collection: c, symbolId: "Y#go" } });
    expect((found as { result: unknown }).result).toEqual({ relPath: "y.ts", chunkId: "chunk_43" });
    await pool.closeAll();
  });

  it("findSymbolChunk read op returns the stored SymbolChunkLocation", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_find_chunk_v1");
    await server.handle({
      id: 1,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "x.ts", language: "typescript" },
        edges: { fileEdges: [], methodEdges: [] },
      },
    });
    await server.handle({
      id: 2,
      op: "upsertSymbols",
      params: {
        collection: c,
        relPath: "x.ts",
        definitions: [{ symbolId: "X#run", fqName: "X.run", shortName: "run", relPath: "x.ts", scope: [] }],
      },
    });
    await server.handle({
      id: 3,
      op: "updateSymbolChunkIds",
      params: { collection: c, relPath: "x.ts", chunkIds: [["X#run", "chunk_42"]] },
    });
    const res = await server.handle({
      id: 4,
      op: "findSymbolChunk",
      params: { collection: c, symbolId: "X#run" },
    });
    expect(res.ok).toBe(true);
    expect((res as { result: { relPath: string; chunkId: string } }).result).toEqual({
      relPath: "x.ts",
      chunkId: "chunk_42",
    });
    await pool.closeAll();
  });

  it("findSymbolChunks read op answers every id in one round trip, absent ids as null (bd tea-rags-mcp-4qdj0)", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_find_chunks_v1");
    await server.handle({
      id: 1,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "x.ts", language: "typescript" },
        edges: { fileEdges: [], methodEdges: [] },
      },
    });
    await server.handle({
      id: 2,
      op: "upsertSymbols",
      params: {
        collection: c,
        relPath: "x.ts",
        definitions: [{ symbolId: "X#run", fqName: "X.run", shortName: "run", relPath: "x.ts", scope: [] }],
      },
    });
    await server.handle({
      id: 3,
      op: "updateSymbolChunkIds",
      params: { collection: c, relPath: "x.ts", chunkIds: [["X#run", "chunk_42"]] },
    });
    const res = await server.handle({
      id: 4,
      op: "findSymbolChunks",
      params: { collection: c, symbolIds: ["X#run", "run", "Y#gone"] },
    });
    expect(res.ok).toBe(true);
    expect((res as { result: unknown }).result).toEqual([
      { symbolId: "X#run", location: { relPath: "x.ts", chunkId: "chunk_42" } },
      { symbolId: "run", location: { relPath: "x.ts", chunkId: "chunk_42" } },
      { symbolId: "Y#gone", location: null },
    ]);
    expect(DAEMON_OP_COMMANDS.findSymbolChunks.access).toBe("read");
    await pool.closeAll();
  });

  it("finalizeReindex deletes the old version DB file, new version readable", async () => {
    const { server, pool } = makeServer();
    await server.handle({
      id: 1,
      op: "upsertFile",
      params: {
        collection: "code_x_v1",
        node: { relPath: "a.ts", language: "typescript" },
        edges: { fileEdges: [], methodEdges: [] },
      },
    });
    await server.handle({
      id: 2,
      op: "upsertFile",
      params: {
        collection: "code_x_v2",
        node: { relPath: "a.ts", language: "typescript" },
        edges: { fileEdges: [], methodEdges: [] },
      },
    });
    const oldPath = pool.pathFor(fixturePhysicalCollectionName("code_x_v1"));
    expect(existsSync(oldPath)).toBe(true);
    const res = await server.handle({
      id: 3,
      op: "finalizeReindex",
      params: { collection: "code_x_v2", oldVersion: "code_x_v1", newVersion: "code_x_v2" },
    });
    expect(res.ok).toBe(true);
    expect(existsSync(oldPath)).toBe(false); // old deleted
    const ro = await pool.acquireRead(fixturePhysicalCollectionName("code_x_v2"));
    expect(await ro.graphDb.hasData()).toBe(true); // new live
    await ro.graphDb.close();
    await pool.closeAll();
  });

  // bd tea-rags-mcp-z3bcv (f2jsb A4) — the lazy ambiguous-expansion read is a
  // full-proxy op like every other read: routed through the daemon's own RW
  // connection against cg_ambiguous_fanout.
  it("getAmbiguousCallersByMember read op returns member-matched aggregate rows", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_ambig_v1");
    await server.handle({
      id: 1,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "runner.rb", language: "ruby" },
        edges: {
          fileEdges: [],
          methodEdges: [],
          ambiguousFanouts: [
            { sourceSymbolId: "Runner#go", callExpression: "x.firm", member: "firm", candidateCount: 240 },
            { sourceSymbolId: "Runner#go", callExpression: "y.user", member: "user", candidateCount: 31 },
          ],
        },
      },
    });
    const res = await server.handle({
      id: 2,
      op: "getAmbiguousCallersByMember",
      params: { collection: c, member: "firm" },
    });
    expect(res.ok).toBe(true);
    expect((res as { result: unknown }).result).toEqual([
      { sourceSymbolId: "Runner#go", sourceRelPath: "runner.rb", callExpression: "x.firm", candidateCount: 240 },
    ]);
    await pool.closeAll();
  });
});

// bd tea-rags-mcp-94hd9: get_architecture_report reads the whole file dependency
// graph through the daemon, which holds the only connection.
describe("CodegraphDaemonServer.handle — readFileDependencyGraph", () => {
  it("is a read op that returns the walked files and file edges", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_fdg_v1");
    await server.handle({
      id: 1,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "a.ts", language: "typescript" },
        edges: { fileEdges: [{ targetRelPath: "b.ts", importText: "./b" }], methodEdges: [] },
      },
    });
    await server.handle({
      id: 2,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "b.ts", language: "typescript" },
        edges: { fileEdges: [], methodEdges: [] },
      },
    });

    const res = await server.handle({ id: 3, op: "readFileDependencyGraph", params: { collection: c } });

    expect(DAEMON_OP_COMMANDS.readFileDependencyGraph.access).toBe("read");
    expect(res.ok).toBe(true);
    expect((res as { result: unknown }).result).toEqual({
      files: [
        { relPath: "a.ts", language: "typescript", symbolCount: 0 },
        { relPath: "b.ts", language: "typescript", symbolCount: 0 },
      ],
      edges: [{ sourceRelPath: "a.ts", targetRelPath: "b.ts", callWeight: 0, importText: "./b" }],
    });
    await pool.closeAll();
  });
});

// bd tea-rags-mcp-gfvr8: file-scope get_callers / get_callees read one file's
// import edges through the daemon, which holds the only connection.
describe("CodegraphDaemonServer.handle — getFileImporters / getFileImports", () => {
  it("are read ops answering one file's importers and imports", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_fie_v1");
    await server.handle({
      id: 1,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "a.ts", language: "typescript" },
        edges: { fileEdges: [{ targetRelPath: "b.ts", importText: "./b" }], methodEdges: [] },
      },
    });
    await server.handle({
      id: 2,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "b.ts", language: "typescript" },
        edges: { fileEdges: [], methodEdges: [] },
      },
    });

    const importers = await server.handle({
      id: 3,
      op: "getFileImporters",
      params: { collection: c, relPath: "b.ts" },
    });
    const imports = await server.handle({ id: 4, op: "getFileImports", params: { collection: c, relPath: "a.ts" } });

    expect(DAEMON_OP_COMMANDS.getFileImporters.access).toBe("read");
    expect(DAEMON_OP_COMMANDS.getFileImports.access).toBe("read");
    const edge = { sourceRelPath: "a.ts", targetRelPath: "b.ts", importText: "./b", callWeight: 0 };
    expect((importers as { result: unknown }).result).toEqual({ fileKnown: true, edges: [edge] });
    expect((imports as { result: unknown }).result).toEqual({ fileKnown: true, edges: [edge] });
    await pool.closeAll();
  });
});

// bd tea-rags-mcp-sqqkz: the declared-visibility decoration reads cg_symbols
// through the daemon, which holds the only connection.
describe("CodegraphDaemonServer.handle — getSymbolVisibilities", () => {
  it("is a read op answering the definitions' declared visibility, NULL as null", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_vis_v1");
    await server.handle({
      id: 1,
      op: "upsertSymbols",
      params: {
        collection: c,
        relPath: "a.ts",
        definitions: [
          { symbolId: "A#x", fqName: "A#x", shortName: "x", relPath: "a.ts", scope: [], visibility: "private" },
          { symbolId: "A#y", fqName: "A#y", shortName: "y", relPath: "a.ts", scope: [] },
        ],
      },
    });

    const res = await server.handle({
      id: 2,
      op: "getSymbolVisibilities",
      params: { collection: c, symbolIds: ["A#x", "A#y"] },
    });

    expect(DAEMON_OP_COMMANDS.getSymbolVisibilities.access).toBe("read");
    const rows = (res as { result: { symbolId: string }[] }).result;
    expect([...rows].sort((a, b) => a.symbolId.localeCompare(b.symbolId))).toEqual([
      { relPath: "a.ts", symbolId: "A#x", visibility: "private" },
      { relPath: "a.ts", symbolId: "A#y", visibility: null },
    ]);
    await pool.closeAll();
  });
});

// bd tea-rags-mcp-r8hme.1: the convention-privacy check reads its candidate
// method edges through the daemon, which holds the only connection.
describe("CodegraphDaemonServer.handle — readNonPublicMemberEdges", () => {
  it("is a read op that returns method edges into non-public members of the requested languages", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_npm_v1");
    await server.handle({
      id: 1,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "app/a.py", language: "python" },
        edges: {
          fileEdges: [],
          methodEdges: [
            { sourceSymbolId: "run", targetSymbolId: "B#_x", targetRelPath: "pkg/b.py", callExpression: "b._x()" },
          ],
        },
      },
    });
    await server.handle({
      id: 2,
      op: "upsertFile",
      params: {
        collection: c,
        node: { relPath: "pkg/b.py", language: "python" },
        edges: { fileEdges: [], methodEdges: [] },
      },
    });
    await server.handle({
      id: 3,
      op: "upsertSymbols",
      params: {
        collection: c,
        relPath: "pkg/b.py",
        definitions: [{ symbolId: "B#_x", fqName: "B#_x", shortName: "_x", relPath: "pkg/b.py", scope: [] }],
      },
    });

    const res = await server.handle({
      id: 4,
      op: "readNonPublicMemberEdges",
      params: { collection: c, languages: ["python"] },
    });

    expect(DAEMON_OP_COMMANDS.readNonPublicMemberEdges.access).toBe("read");
    expect(res.ok).toBe(true);
    expect((res as { result: unknown }).result).toEqual([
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
    ]);
    await pool.closeAll();
  });
});

// bd tea-rags-mcp-4p3sb.8: the naming lexicon's identifier table is written and
// read through the daemon, which holds the only connection.
describe("CodegraphDaemonServer.handle — cg_identifiers ops", () => {
  it("replaces a file's identifiers (a write) and answers the aggregates (reads)", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_ident_v1");
    const doc: IdentifierRow = {
      ownerSymbolId: "A#run",
      kind: "local",
      name: "doc",
      line: 2,
      typeName: "Doc",
      typeSource: "binding",
    };
    await server.handle({
      id: 1,
      op: "replaceIdentifiersBulk",
      params: { collection: c, entries: [{ relPath: "a.rb", rows: [doc] }] },
    });
    await server.handle({
      id: 2,
      op: "upsertSymbols",
      params: {
        collection: c,
        relPath: "a.rb",
        definitions: [{ symbolId: "A#doc", fqName: "A#doc", shortName: "doc", relPath: "a.rb", scope: [] }],
      },
    });

    const byType = await server.handle({
      id: 3,
      op: "aggregateIdentifiersByType",
      params: { collection: c, types: ["Doc"] },
    });
    const count = await server.handle({ id: 4, op: "countIdentifiers", params: { collection: c, types: ["Doc"] } });
    const names = await server.handle({ id: 5, op: "identifierNameTypes", params: { collection: c, names: ["doc"] } });
    const anchors = await server.handle({
      id: 6,
      op: "anchorIdentifierTypes",
      params: { collection: c, symbolIds: ["A#run"] },
    });
    const taken = await server.handle({
      id: 7,
      op: "existingSymbolShortNames",
      params: { collection: c, names: ["doc", "other"] },
    });
    const byCallee = await server.handle({
      id: 8,
      op: "aggregateIdentifiersByCallee",
      params: { collection: c, callees: [{ member: "find" }] },
    });

    expect(DAEMON_OP_COMMANDS.replaceIdentifiersBulk.access).toBe("write");
    for (const op of [
      "aggregateIdentifiersByType",
      "aggregateIdentifiersByCallee",
      "anchorIdentifierTypes",
      "identifierNameTypes",
      "existingSymbolShortNames",
      "countIdentifiers",
    ] as const) {
      expect(DAEMON_OP_COMMANDS[op].access, op).toBe("read");
    }
    expect((byType as { result: unknown }).result).toEqual([
      { typeName: "Doc", kind: "local", name: "doc", typeSource: "binding", n: 1, exampleOwner: "A#run" },
    ]);
    expect((count as { result: unknown }).result).toBe(1);
    expect((names as { result: unknown }).result).toEqual([{ name: "doc", typeName: "Doc", n: 1 }]);
    expect((anchors as { result: unknown }).result).toEqual([]);
    expect((taken as { result: unknown }).result).toEqual(["doc"]);
    expect((byCallee as { result: unknown }).result).toEqual([]);
    await pool.closeAll();
  });

  it("answers the naming-lexicon scope reads (bd tea-rags-mcp-4p3sb.11)", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_ident_scope_v1");
    const doc: IdentifierRow = {
      ownerSymbolId: "A#run",
      kind: "local",
      name: "doc",
      line: 2,
      typeName: "Doc",
      typeSource: "binding",
    };
    await server.handle({
      id: 1,
      op: "replaceIdentifiersBulk",
      params: { collection: c, entries: [{ relPath: "a.rb", rows: [doc] }] },
    });

    const byName = await server.handle({
      id: 2,
      op: "aggregateIdentifiersByName",
      params: { collection: c, names: ["doc"] },
    });
    const languages = await server.handle({ id: 3, op: "identifierLanguageCounts", params: { collection: c } });
    const sample = await server.handle({ id: 4, op: "sampleIdentifierShapes", params: { collection: c, limit: 10 } });

    for (const op of ["aggregateIdentifiersByName", "identifierLanguageCounts", "sampleIdentifierShapes"] as const) {
      expect(DAEMON_OP_COMMANDS[op].access, op).toBe("read");
    }
    expect((byName as { result: unknown }).result).toEqual([
      { name: "doc", kind: "local", typeName: "Doc", n: 1, exampleOwner: "A#run" },
    ]);
    // a.rb has no cg_symbols_files row here, so its language reads as null.
    expect((languages as { result: unknown }).result).toEqual([{ language: null, n: 1 }]);
    expect((sample as { result: unknown }).result).toEqual([
      { kind: "local", name: "doc", typeName: "Doc", boundMember: null, boundReceiver: null, n: 1 },
    ]);
    await pool.closeAll();
  });

  it("applies identifierLanguageCounts' path suffixes", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_ident_suffix_v1");
    const doc: IdentifierRow = { ownerSymbolId: "A#run", kind: "local", name: "doc", line: 2 };
    await server.handle({
      id: 1,
      op: "replaceIdentifiersBulk",
      params: { collection: c, entries: [{ relPath: "a.rb", rows: [doc] }] },
    });
    const rb = await server.handle({
      id: 2,
      op: "identifierLanguageCounts",
      params: { collection: c, pathSuffixes: [".rb"] },
    });
    const ts = await server.handle({
      id: 3,
      op: "identifierLanguageCounts",
      params: { collection: c, pathSuffixes: [".ts"] },
    });
    expect((rb as { result: unknown }).result).toEqual([{ language: null, n: 1 }]);
    expect((ts as { result: unknown }).result).toEqual([]);
    await pool.closeAll();
  });

  it("applies groupByLanguage on the type, callee, name and sample reads", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_ident_by_language_v1");
    const doc: IdentifierRow = {
      ownerSymbolId: "A#run",
      kind: "local",
      name: "doc",
      line: 2,
      typeName: "Doc",
      typeSource: "binding",
      boundMember: "find",
      boundReceiver: "Doc",
    };
    await server.handle({
      id: 1,
      op: "replaceIdentifiersBulk",
      params: { collection: c, entries: [{ relPath: "a.rb", rows: [doc] }] },
    });
    const reads = [
      { op: "aggregateIdentifiersByType", params: { collection: c, types: ["Doc"], groupByLanguage: true } },
      {
        op: "aggregateIdentifiersByCallee",
        params: { collection: c, callees: [{ member: "find" }], groupByLanguage: true },
      },
      { op: "aggregateIdentifiersByName", params: { collection: c, names: ["doc"], groupByLanguage: true } },
      { op: "sampleIdentifierShapes", params: { collection: c, limit: 10, groupByLanguage: true } },
    ] as const;
    let id = 2;
    for (const read of reads) {
      const response = await server.handle({ id: id++, op: read.op, params: read.params });
      // a.rb has no cg_symbols_files row here, so its language reads as null.
      expect((response as { result: { language?: unknown }[] }).result, read.op).toEqual([
        expect.objectContaining({ language: null }),
      ]);
    }
    await pool.closeAll();
  });

  it("passes the multiplicity split and the same-type sibling count through to the type aggregate", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_ident_siblings_v1");
    const binding: Omit<IdentifierRow, "kind" | "name"> = {
      ownerSymbolId: "A#link",
      line: 2,
      typeName: "Node",
      typeSource: "annotation",
    };
    await server.handle({
      id: 1,
      op: "replaceIdentifiersBulk",
      params: {
        collection: c,
        entries: [
          {
            relPath: "a.ts",
            rows: [
              { ...binding, kind: "param", name: "node" },
              { ...binding, kind: "local", name: "sourceNode" },
            ],
          },
        ],
      },
    });
    const response = await server.handle({
      id: 2,
      op: "aggregateIdentifiersByType",
      params: { collection: c, types: ["Node"], groupByMultiplicity: true, countSameTypeSiblings: true },
    });
    expect((response as { result: unknown[] }).result).toEqual([
      expect.objectContaining({ kind: "local", name: "sourceNode", typeMultiplicity: "one", sameTypeSiblingN: 1 }),
      expect.objectContaining({ kind: "param", name: "node", typeMultiplicity: "one", sameTypeSiblingN: 1 }),
    ]);
    await pool.closeAll();
  });
});

// bd tea-rags-mcp-4p3sb.20: the ontology audit is a read proxied through the daemon.
describe("CodegraphDaemonServer.handle — ontology report reads", () => {
  const query = {
    nonConceptTypes: [],
    // The masks travel with the query (bd tea-rags-mcp-vjz6s): the daemon
    // process holds no language conventions of its own.
    nonProductionPaths: nonProductionPathPatterns(),
    shadowsMethodExtensions: [".rb"],
    sections: ["synonyms" as const],
    limit: 5,
    thresholds: {
      minSupport: 3,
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

  it("are reads and answer the audit over the daemon's connection, excluding the names the caller passes", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_onto_v1");
    const row = (name: string, line: number): IdentifierRow => ({
      ownerSymbolId: "A#run",
      kind: "local",
      name,
      line,
      typeName: "Doc",
      typeSource: "binding",
    });
    await server.handle({
      id: 1,
      op: "replaceIdentifiersBulk",
      params: { collection: c, entries: [{ relPath: "a.rb", rows: [row("doc", 1), row("doc", 2), row("paper", 3)] }] },
    });

    const summary = await server.handle({ id: 2, op: "readOntologyReportSummary", params: { collection: c, query } });
    const res = await server.handle({
      id: 3,
      op: "readOntologyReportSections",
      params: { collection: c, query, excludedGenericNames: [] },
    });
    const excluded = await server.handle({
      id: 4,
      op: "readOntologyReportSections",
      params: { collection: c, query, excludedGenericNames: ["paper"] },
    });

    expect(DAEMON_OP_COMMANDS.readOntologyReportSummary.access).toBe("read");
    expect(DAEMON_OP_COMMANDS.readOntologyReportSections.access).toBe("read");
    expect((summary as { result: unknown }).result).toEqual({
      totals: { identifierRows: 3, symbolRows: 0 },
      genericNameCount: 0,
      genericNames: [],
    });
    const { result } = res as { result: { evidenceRows: number; synonyms: { typeName: string; n: number }[] } };
    expect(result.evidenceRows).toBe(3);
    expect(result.synonyms.map((s) => [s.typeName, s.n])).toEqual([["Doc", 3]]);
    expect((excluded as { result: { evidenceRows: number } }).result.evidenceRows).toBe(2);
    await pool.closeAll();
  });
});

// bd tea-rags-mcp-vi0wx: type roles read the type-level symbols through the daemon.
describe("CodegraphDaemonServer.handle — type-name rows", () => {
  it("is a read that answers the same rows as the in-process store", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_type_names_v1");
    expect((await server.handle({ id: 1, op: "handshake", params: { collection: c } })).ok).toBe(true);
    const { graphDb } = await pool.acquire(c);
    // INVARIANT CHANGED (bd tea-rags-mcp-l2pkp): the read's single source is
    // `cg_type_declarations` (migration 038), so that is the table seeded here.
    const decl = (name: string, supertypes: string[] = []) => ({
      language: "typescript",
      typeId: name,
      shortName: name,
      symbolKind: "class" as const,
      line: 1,
      reopens: false,
      supertypes,
    });
    await graphDb.replaceTypeDeclarationsBulk([
      { relPath: "src/a.ts", rows: [decl("ExactStrategy", ["BaseStrategy"])] },
      { relPath: "src/b.ts", rows: [decl("FuzzyStrategy")] },
      { relPath: "scripts/c.ts", rows: [decl("ToolStrategy")] },
    ]);
    const query = {
      pathPrefixes: [],
      excludePaths: ["src/b.ts"],
      kinds: ["class" as const],
      // The masks travel with the query, as they do for the ontology report.
      nonProductionPaths: nonProductionPathPatterns(),
    };

    const res = await server.handle({ id: 2, op: "readTypeNameRows", params: { collection: c, query } });
    const inProcess = await graphDb.readTypeNameRows(query);

    expect(DAEMON_OP_COMMANDS.readTypeNameRows.access).toBe("read");
    expect(inProcess.map((r) => [r.symbolId, r.ancestors])).toEqual([["ExactStrategy", ["BaseStrategy"]]]);
    expect((res as { result: unknown }).result).toEqual(inProcess);
    await pool.closeAll();
  });
});

// bd tea-rags-mcp-rgogz: env variable reads and sample names cross the daemon.
describe("CodegraphDaemonServer.handle — env variable ops", () => {
  it("writes through the governed write path and reads back what the in-process store answers", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_env_variables_v1");
    expect((await server.handle({ id: 1, op: "handshake", params: { collection: c } })).ok).toBe(true);
    const row = { name: "APP_PORT", isAlias: false, line: 4, expression: "process.env.APP_PORT" };
    const sampleRows = [{ relPath: ".env.example", name: "APP_PORT" }];

    const writes = [
      await server.handle({
        id: 2,
        op: "replaceEnvVariableReadsBulk",
        params: { collection: c, entries: [{ relPath: "src/port.ts", rows: [row] }] },
      }),
      await server.handle({ id: 3, op: "replaceEnvSampleNames", params: { collection: c, rows: sampleRows } }),
    ];
    const reads = await server.handle({ id: 4, op: "listEnvVariableReads", params: { collection: c } });
    const names = await server.handle({ id: 5, op: "listEnvSampleNames", params: { collection: c } });
    const coverage = await server.handle({ id: 6, op: "getEnvVariableReadCoverage", params: { collection: c } });

    expect(writes.map((w) => w.ok)).toEqual([true, true]);
    expect(DAEMON_OP_COMMANDS.replaceEnvVariableReadsBulk.access).toBe("write");
    expect(DAEMON_OP_COMMANDS.replaceEnvSampleNames.access).toBe("write");
    expect(DAEMON_OP_COMMANDS.listEnvVariableReads.access).toBe("read");
    expect(DAEMON_OP_COMMANDS.listEnvSampleNames.access).toBe("read");
    expect(DAEMON_OP_COMMANDS.getEnvVariableReadCoverage.access).toBe("read");
    expect((reads as { result: unknown }).result).toEqual([{ relPath: "src/port.ts", ...row }]);
    expect((names as { result: unknown }).result).toEqual(sampleRows);
    expect((coverage as { result: unknown }).result).toEqual({ trackedFiles: 0, coveredFiles: 0 });
    await pool.closeAll();
  });
});

// bd tea-rags-mcp-zy6hx: the field-access edges are written and read through the daemon.
describe("CodegraphDaemonServer.handle — cg_symbols_edges_field ops", () => {
  it("writes through the governed write path and reads back what the in-process store answers", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_field_access_v1");
    expect((await server.handle({ id: 1, op: "handshake", params: { collection: c } })).ok).toBe(true);
    const row = {
      sourceSymbolId: "Order#total",
      ownerKind: "self" as const,
      ownerType: "Order",
      fieldName: "@items",
      accessKind: "read" as const,
      accessCount: 2,
      firstLine: 4,
    };

    const write = await server.handle({
      id: 2,
      op: "replaceFieldAccessesBulk",
      params: { collection: c, entries: [{ relPath: "app/order.rb", rows: [row] }] },
    });
    const bySymbols = await server.handle({
      id: 3,
      op: "readFieldAccessesBySymbols",
      params: { collection: c, symbolIds: ["Order#total"] },
    });
    const byFiles = await server.handle({
      id: 4,
      op: "readFieldAccessesByFiles",
      params: { collection: c, relPaths: ["app/order.rb"] },
    });
    const { graphDb } = await pool.acquire(c);

    expect(write.ok).toBe(true);
    expect(DAEMON_OP_COMMANDS.replaceFieldAccessesBulk.access).toBe("write");
    expect(DAEMON_OP_COMMANDS.readFieldAccessesBySymbols.access).toBe("read");
    expect(DAEMON_OP_COMMANDS.readFieldAccessesByFiles.access).toBe("read");
    expect((bySymbols as { result: unknown }).result).toEqual([{ relPath: "app/order.rb", ...row }]);
    expect((byFiles as { result: unknown }).result).toEqual(await graphDb.readFieldAccessesByFiles(["app/order.rb"]));
    await pool.closeAll();
  });
});

// bd tea-rags-mcp-vi0wx (spec §6.4): the daemon ops hand excludePaths to the store.
describe("CodegraphDaemonServer.handle — excludePaths on the naming evidence reads", () => {
  it("drops the excluded file's rows from every identifier read", async () => {
    const { server, pool } = makeServer();
    const c = fixturePhysicalCollectionName("code_ident_exclude_v1");
    const doc = (name: string): IdentifierRow => ({
      ownerSymbolId: "A#run",
      kind: "local",
      name,
      line: 2,
      typeName: "Doc",
      typeSource: "binding",
      boundMember: "find",
    });
    await server.handle({
      id: 1,
      op: "replaceIdentifiersBulk",
      params: {
        collection: c,
        entries: [
          { relPath: "a.rb", rows: [doc("doc")] },
          { relPath: "b.rb", rows: [doc("meta")] },
        ],
      },
    });
    await server.handle({
      id: 2,
      op: "upsertSymbols",
      params: {
        collection: c,
        relPath: "b.rb",
        definitions: [{ symbolId: "Meta", fqName: "Meta", shortName: "Meta", relPath: "b.rb", scope: [] }],
      },
    });
    const excludePaths = ["b.rb"];
    const result = async (op: string, params: Record<string, unknown>): Promise<unknown> =>
      ((await server.handle({ id: 3, op, params: { collection: c, ...params } } as never)) as { result: unknown })
        .result;
    const names = (rows: unknown) => (rows as { name: string }[]).map((r) => r.name);

    expect(names(await result("aggregateIdentifiersByType", { types: ["Doc"], excludePaths }))).toEqual(["doc"]);
    expect(await result("countIdentifiers", { types: ["Doc"], excludePaths })).toBe(1);
    expect(
      names(await result("aggregateIdentifiersByCallee", { callees: [{ member: "find" }], excludePaths })),
    ).toEqual(["doc"]);
    expect(names(await result("aggregateIdentifiersByName", { names: ["doc", "meta"], excludePaths }))).toEqual([
      "doc",
    ]);
    expect(names(await result("sampleIdentifierShapes", { limit: 10, excludePaths }))).toEqual(["doc"]);
    expect(names(await result("identifierNameTypes", { names: ["doc", "meta"], excludePaths }))).toEqual(["doc"]);
    expect(await result("existingSymbolShortNames", { names: ["Meta"], excludePaths })).toEqual([]);
    expect(await result("identifierLanguageCounts", { excludePaths })).toEqual([{ language: null, n: 1 }]);
    await pool.closeAll();
  });
});
