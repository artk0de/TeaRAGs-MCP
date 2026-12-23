/**
 * The doc reference ops through the daemon, which holds the only connection
 * (bd tea-rags-mcp-kv08a): the proxy's wire shape, and a write + read round
 * trip through `CodegraphDaemonServer.handle`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DAEMON_OP_COMMANDS } from "../../../../../src/core/adapters/duckdb/daemon/op-commands.js";
import { CodegraphDaemonServer } from "../../../../../src/core/adapters/duckdb/daemon/server.js";
import { DaemonDocReferenceStoreProxy } from "../../../../../src/core/adapters/duckdb/daemon/store-proxies/doc-reference-store-proxy.js";
import { GraphDbClientPool } from "../../../../../src/core/adapters/duckdb/pool.js";
import type {
  DocReferenceEdgeRow,
  DocReferenceFileWrite,
  DocReferenceMeta,
} from "../../../../../src/core/contracts/types/codegraph.js";
import { createDatabaseMigrationApplier } from "../../../../../src/core/domains/maintenance/migration/database/index.js";
import { InMemoryGlobalSymbolTable } from "../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

const EDGE: DocReferenceEdgeRow = {
  docRelPath: "docs/a.md",
  sectionStart: 1,
  sectionEnd: 12,
  headingPath: ["Guide", "Usage"],
  kind: "symbol",
  mention: "Foo#bar",
  targetSymbolId: "Foo#bar",
  targetRelPath: "src/foo.ts",
  resolution: "exact",
};

const WRITE: DocReferenceFileWrite = {
  file: { relPath: "docs/a.md", contentHash: "h1" },
  edges: [EDGE],
  broken: [
    {
      docRelPath: "docs/a.md",
      sectionStart: 1,
      sectionEnd: 12,
      headingPath: ["Guide"],
      kind: "link",
      mention: "src/gone.ts",
    },
  ],
};

const META: DocReferenceMeta = { revision: 1, symbolFingerprint: "fp", builtAt: "2026-12-19T00:00:00Z" };

describe("doc reference ops", () => {
  it("the proxy sends each op with its params", async () => {
    const calls: [string, unknown][] = [];
    const proxy = new DaemonDocReferenceStoreProxy({
      call: async (op: string, params: unknown) => {
        calls.push([op, params]);
        return null;
      },
    } as never);

    await proxy.replaceDocReferenceFiles([WRITE]);
    await proxy.deleteDocReferenceFiles(["docs/b.md"]);
    await proxy.storedDocReferenceFiles();
    await proxy.readDocReferenceMeta();
    await proxy.writeDocReferenceMeta(META);
    await proxy.docReferencesToSymbols(["Foo#bar"], 5);
    await proxy.docReferencesToFiles(["src/foo.ts"], 6);
    await proxy.docBrokenReferences({ docRelPaths: ["docs/a.md"], limit: 7 });
    await proxy.docReferenceSummary();
    await proxy.docReferenceEdgesOf({ docRelPaths: ["docs/a.md"], limit: 8 });
    await proxy.docReferencesMentioning(["POOL_SIZE"]);
    await proxy.storedDocResolutionKeys("env");

    expect(calls).toEqual([
      ["replaceDocReferenceFiles", { writes: [WRITE] }],
      ["deleteDocReferenceFiles", { relPaths: ["docs/b.md"] }],
      ["storedDocReferenceFiles", {}],
      ["readDocReferenceMeta", {}],
      ["writeDocReferenceMeta", { meta: META }],
      ["docReferencesToSymbols", { symbolIds: ["Foo#bar"], limit: 5 }],
      ["docReferencesToFiles", { relPaths: ["src/foo.ts"], limit: 6 }],
      ["docBrokenReferences", { docRelPaths: ["docs/a.md"], limit: 7 }],
      ["docReferenceSummary", {}],
      ["docReferenceEdgesOf", { docRelPaths: ["docs/a.md"], limit: 8 }],
      ["docReferencesMentioning", { mentions: ["POOL_SIZE"] }],
      ["storedDocResolutionKeys", { kind: "env" }],
    ]);
  });

  it("the proxy reads an absent meta row back as undefined", async () => {
    const proxy = new DaemonDocReferenceStoreProxy({ call: async () => null } as never);

    expect(await proxy.readDocReferenceMeta()).toBeUndefined();
  });

  it("the daemon writes and reads the doc references of a collection", async () => {
    root = mkdtempSync(join(tmpdir(), "cg-daemon-doc-references-"));
    const pool = new GraphDbClientPool({
      rootDir: root,
      symbolTableFactory: () => new InMemoryGlobalSymbolTable(),
      applyMigrations: createDatabaseMigrationApplier(),
    });
    const server = new CodegraphDaemonServer(pool);
    const c = "code_doc_references_v1";

    const written = await server.handle({
      id: 1,
      op: "replaceDocReferenceFiles",
      params: { collection: c, writes: [WRITE] },
    });
    const meta = await server.handle({ id: 2, op: "writeDocReferenceMeta", params: { collection: c, meta: META } });
    const toSymbols = await server.handle({
      id: 3,
      op: "docReferencesToSymbols",
      params: { collection: c, symbolIds: ["Foo#bar"], limit: 10 },
    });
    const readMeta = await server.handle({ id: 4, op: "readDocReferenceMeta", params: { collection: c } });
    const summary = await server.handle({ id: 5, op: "docReferenceSummary", params: { collection: c } });
    const edgesOf = await server.handle({
      id: 6,
      op: "docReferenceEdgesOf",
      params: { collection: c, docRelPaths: ["docs/a.md"], limit: 10 },
    });

    expect(DAEMON_OP_COMMANDS.replaceDocReferenceFiles.access).toBe("write");
    expect(DAEMON_OP_COMMANDS.deleteDocReferenceFiles.access).toBe("write");
    expect(DAEMON_OP_COMMANDS.writeDocReferenceMeta.access).toBe("write");
    expect(DAEMON_OP_COMMANDS.docReferencesToSymbols.access).toBe("read");
    expect(DAEMON_OP_COMMANDS.docReferenceEdgesOf.access).toBe("read");
    expect(written.ok).toBe(true);
    expect(meta.ok).toBe(true);
    expect((toSymbols as { result: unknown }).result).toEqual({ rows: [EDGE], total: 1 });
    expect((readMeta as { result: unknown }).result).toEqual(META);
    expect((summary as { result: unknown }).result).toEqual({ docFiles: 1, edges: 1, broken: 1, brokenDocFiles: 1 });
    expect((edgesOf as { result: unknown }).result).toEqual({ rows: [EDGE], total: 1 });
    await pool.closeAll();
  });
});
