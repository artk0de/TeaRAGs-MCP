/**
 * The doc drift ops through the daemon (bd tea-rags-mcp-ltqx3): the proxy's
 * wire shape, and a stamp + hash write, an acknowledgement and the audit reads
 * as a round trip through `CodegraphDaemonServer.handle`.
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
  DocReferenceFileWrite,
  DocSectionTargetStamp,
} from "../../../../../src/core/contracts/types/codegraph.js";
import { createDatabaseMigrationApplier } from "../../../../../src/core/domains/maintenance/migration/database/index.js";
import { InMemoryGlobalSymbolTable } from "../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

const STAMP: DocSectionTargetStamp = {
  docRelPath: "docs/a.md",
  headingPath: ["Guide"],
  sectionOrdinal: 0,
  sectionTextHash: "t1",
  targetKey: "sym:Foo#bar",
  stampedHash: "old",
};

const WRITE: DocReferenceFileWrite = {
  file: { relPath: "docs/a.md", contentHash: "h1" },
  edges: [],
  broken: [],
  sectionStamps: [STAMP],
};

const FILTER = { pathPattern: "docs/**", excludeGlobs: ["docs/superpowers/plans/**"], limit: 5, offset: 2 };

describe("doc drift ops", () => {
  it("the proxy sends each op with its params", async () => {
    const calls: [string, unknown][] = [];
    const proxy = new DaemonDocReferenceStoreProxy({
      call: async (op: string, params: unknown) => {
        calls.push([op, params]);
        return null;
      },
    } as never);

    await proxy.storedDocSectionStamps(["docs/a.md"]);
    await proxy.storedDocSectionStamps();
    await proxy.replaceDocTargetHashes([{ targetKey: "k", targetHash: "h" }], ["gone"]);
    await proxy.listDocTargetHashes(["k"]);
    await proxy.listDocTargetHashes();
    await proxy.acknowledgeDocSections([{ docRelPath: "docs/a.md", headingPath: ["Guide"], sectionOrdinal: 0 }]);
    await proxy.listDirtyDocSections(FILTER);
    await proxy.listStoredBrokenDocReferences(FILTER);
    await proxy.listUnlinkedDocs(FILTER);

    expect(calls).toEqual([
      ["storedDocSectionStamps", { docRelPaths: ["docs/a.md"] }],
      ["storedDocSectionStamps", {}],
      ["replaceDocTargetHashes", { rows: [{ targetKey: "k", targetHash: "h" }], removedKeys: ["gone"] }],
      ["listDocTargetHashes", { keys: ["k"] }],
      ["listDocTargetHashes", {}],
      [
        "acknowledgeDocSections",
        { sections: [{ docRelPath: "docs/a.md", headingPath: ["Guide"], sectionOrdinal: 0 }] },
      ],
      ["listDirtyDocSections", { filter: FILTER }],
      ["listStoredBrokenDocReferences", { filter: FILTER }],
      ["listUnlinkedDocs", { filter: FILTER }],
    ]);
  });

  it("the daemon stamps, hashes, reports dirty and acknowledges a section of a collection", async () => {
    root = mkdtempSync(join(tmpdir(), "cg-daemon-doc-drift-"));
    const pool = new GraphDbClientPool({
      rootDir: root,
      symbolTableFactory: () => new InMemoryGlobalSymbolTable(),
      applyMigrations: createDatabaseMigrationApplier(),
    });
    const server = new CodegraphDaemonServer(pool);
    const collection = "code_doc_drift_v1";
    const page = { excludeGlobs: [], limit: 10, offset: 0 };

    await server.handle({ id: 1, op: "replaceDocReferenceFiles", params: { collection, writes: [WRITE] } });
    await server.handle({
      id: 2,
      op: "replaceDocTargetHashes",
      params: { collection, rows: [{ targetKey: "sym:Foo#bar", targetHash: "new" }], removedKeys: [] },
    });
    const dirty = await server.handle({ id: 3, op: "listDirtyDocSections", params: { collection, filter: page } });
    const unlinked = await server.handle({ id: 4, op: "listUnlinkedDocs", params: { collection, filter: page } });
    const broken = await server.handle({
      id: 5,
      op: "listStoredBrokenDocReferences",
      params: { collection, filter: page },
    });
    const ack = await server.handle({
      id: 6,
      op: "acknowledgeDocSections",
      params: { collection, sections: [{ docRelPath: "docs/a.md", headingPath: ["Guide"] }] },
    });
    const stamps = await server.handle({ id: 7, op: "storedDocSectionStamps", params: { collection } });
    const hashes = await server.handle({ id: 8, op: "listDocTargetHashes", params: { collection } });

    expect(DAEMON_OP_COMMANDS.replaceDocTargetHashes.access).toBe("write");
    expect(DAEMON_OP_COMMANDS.acknowledgeDocSections.access).toBe("write");
    expect(DAEMON_OP_COMMANDS.storedDocSectionStamps.access).toBe("read");
    expect(DAEMON_OP_COMMANDS.listDocTargetHashes.access).toBe("read");
    expect(DAEMON_OP_COMMANDS.listDirtyDocSections.access).toBe("read");
    expect(DAEMON_OP_COMMANDS.listStoredBrokenDocReferences.access).toBe("read");
    expect(DAEMON_OP_COMMANDS.listUnlinkedDocs.access).toBe("read");
    expect((dirty as { result: unknown }).result).toEqual({
      rows: [
        {
          docRelPath: "docs/a.md",
          headingPath: ["Guide"],
          sectionOrdinal: 0,
          changedTargets: [{ targetKey: "sym:Foo#bar", stampedHash: "old", currentHash: "new" }],
        },
      ],
      total: 1,
    });
    expect((unlinked as { result: unknown }).result).toEqual({ rows: [{ docRelPath: "docs/a.md" }], total: 1 });
    expect((broken as { result: unknown }).result).toEqual({ rows: [], total: 0 });
    expect((ack as { result: unknown }).result).toEqual({ sections: 1, stamps: 1, unknown: [] });
    expect((stamps as { result: unknown }).result).toEqual([{ ...STAMP, stampedHash: "new" }]);
    expect((hashes as { result: unknown }).result).toEqual([{ targetKey: "sym:Foo#bar", targetHash: "new" }]);
    await pool.closeAll();
  });
});
