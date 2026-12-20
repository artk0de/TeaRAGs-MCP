/**
 * An acknowledgement's working-tree hashes reach the store through the daemon
 * (bd tea-rags-mcp-31pvm). Production reads the codegraph through
 * `DaemonGraphDbClient`, so the chain under test is the one `call` runs:
 * `DocDriftQuery` → daemon client → socket → `CodegraphDaemonServer` → store.
 * A link that drops `targetHashOverrides` stamps the INDEX hash, which the next
 * index re-hashes away from — the live failure this pins.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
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
import { CodegraphDaemonServer } from "../../../../../src/core/adapters/duckdb/daemon/server.js";
import { GraphDbClientPool } from "../../../../../src/core/adapters/duckdb/pool.js";
import { DocDriftQuery } from "../../../../../src/core/api/internal/ops/doc-drift-ops.js";
import type { RegistryLookup } from "../../../../../src/core/contracts/types/registry.js";
import { createDatabaseMigrationApplier } from "../../../../../src/core/domains/maintenance/migration/database/index.js";
import { encodeDocTargetKey } from "../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";
import { InMemoryGlobalSymbolTable } from "../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";
import { fileContentHash } from "../../../../../src/core/primitives/ids/index.js";

let root: string | undefined;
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
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

/** A socket that answers every frame with the real daemon server's response. */
async function realDaemonSocket(socketPath: string, server: CodegraphDaemonServer): Promise<void> {
  srv = createServer((sock) => {
    let buf = "";
    sock.on("data", (d) => {
      buf += d.toString("utf8");
      const { frames, rest } = decodeFrames(buf);
      buf = rest;
      for (const f of frames) {
        void server.handle(JSON.parse(f) as DaemonRequest).then((response) => sock.write(encodeFrame(response)));
      }
    });
  });
  srv.unref();
  const listening = srv;
  await new Promise<void>((res) =>
    listening.listen(socketPath, () => {
      res();
    }),
  );
}

const registry: RegistryLookup = { findByName: () => null, findByPath: () => null, list: () => [], get: () => null };

describe("acknowledge_doc_sections through the daemon client (bd tea-rags-mcp-31pvm)", () => {
  it("stamps a file target the tree changed with the tree's content hash", async () => {
    root = mkdtempSync(join(tmpdir(), "cg-daemon-ack-tree-"));
    const pool = new GraphDbClientPool({
      rootDir: root,
      symbolTableFactory: () => new InMemoryGlobalSymbolTable(),
      applyMigrations: createDatabaseMigrationApplier(),
    });
    const server = new CodegraphDaemonServer(pool);
    const collection = "code_ack_tree_v1";
    const key = encodeDocTargetKey({ kind: "file", relPath: "src/factory.ts" });
    await server.handle({
      id: 1,
      op: "replaceDocReferenceFiles",
      params: {
        collection,
        writes: [
          {
            file: { relPath: "docs/a.md", contentHash: "h1" },
            edges: [],
            broken: [],
            sectionStamps: [
              {
                docRelPath: "docs/a.md",
                headingPath: ["Guide"],
                sectionOrdinal: 0,
                sectionTextHash: "t1",
                targetKey: key,
                stampedHash: "old",
              },
            ],
          },
        ],
      },
    });
    await server.handle({
      id: 2,
      op: "replaceDocTargetHashes",
      params: { collection, rows: [{ targetKey: key, targetHash: "index-hash" }], removedKeys: [] },
    });

    const socketPath = join(root, "d.sock");
    await realDaemonSocket(socketPath, server);
    const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName(collection));
    await client.init();
    const treeText = "export const factory = 1;\n// tree edit\n";
    const query = new DocDriftQuery({
      pool: { acquireReader: async () => ({ graphDb: client }), hasDatabase: () => true } as never,
      collectionRegistry: registry,
      readDocTargetTree: async () => ({
        changedPaths: new Set(["src/factory.ts"]),
        deletedPaths: new Set(),
        readFile: async (relPath) => (relPath === "src/factory.ts" ? treeText : undefined),
        definitionsOf: () => [],
      }),
    });

    await query.acknowledgeDocSections({
      collection,
      sections: [{ docRelPath: "docs/a.md", headingPath: ["Guide"], ordinal: 0 }],
    });

    const stamps = (await server.handle({ id: 9, op: "storedDocSectionStamps", params: { collection } })) as {
      result: { stampedHash: string }[];
    };
    expect(stamps.result.map((s) => s.stampedHash)).toEqual([fileContentHash(treeText)]);
    await pool.closeAll();
  });
});
