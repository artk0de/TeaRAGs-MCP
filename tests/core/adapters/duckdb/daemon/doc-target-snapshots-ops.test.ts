/**
 * The doc target snapshot ops ride the daemon (bd tea-rags-mcp-bwilt.2, spec
 * §6). Production reads the codegraph through `DaemonGraphDbClient`, so each op
 * is exercised over the chain `call` runs: daemon client → socket →
 * `CodegraphDaemonServer` → real DuckDB store. A link that drops a param (the
 * 31pvm failure) shows up as a missing snapshot or a wrong stamp here.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { fixturePhysicalCollectionName } from "../../../__helpers__/collection-identity.js";
import { DaemonGraphDbClient } from "../../../../../src/core/adapters/duckdb/daemon/client.js";
import {
  assessDaemonCapability,
  REQUIRED_DAEMON_OPS,
} from "../../../../../src/core/adapters/duckdb/daemon/connection-lifecycle.js";
import {
  decodeFrames,
  encodeFrame,
  type DaemonOp,
  type DaemonRequest,
} from "../../../../../src/core/adapters/duckdb/daemon/protocol.js";
import { CodegraphDaemonServer } from "../../../../../src/core/adapters/duckdb/daemon/server.js";
import { GraphDbClientPool } from "../../../../../src/core/adapters/duckdb/pool.js";
import { createDatabaseMigrationApplier } from "../../../../../src/core/domains/maintenance/migration/database/index.js";
import { encodeDocTargetKey } from "../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";
import { InMemoryGlobalSymbolTable } from "../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

const NEW_OPS = [
  "writeDocTargetSnapshots",
  "readDocTargetSnapshots",
  "listDocTargetSnapshotHashes",
  "deleteUncitedDocTargets",
  "acknowledgeDocSectionsWithSnapshots",
] as const;

let root: string | undefined;
let srv: Server | undefined;
let pool: GraphDbClientPool | undefined;
let openClient: DaemonGraphDbClient | undefined;
afterEach(async () => {
  await openClient?.close();
  openClient = undefined;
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
  await pool?.closeAll();
  pool = undefined;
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

const collection = "code_doc_snapshots_v1";
const NUL = String.fromCharCode(0);
const fileKey = encodeDocTargetKey({ kind: "file", relPath: "src/factory.ts" });

/** A daemon over a real DuckDB, one doc section stamped on `fileKey`, and a client on its socket. */
async function connectedClient(): Promise<{ server: CodegraphDaemonServer; client: DaemonGraphDbClient }> {
  root = mkdtempSync(join(tmpdir(), "cg-daemon-doc-snapshots-"));
  pool = new GraphDbClientPool({
    rootDir: root,
    symbolTableFactory: () => new InMemoryGlobalSymbolTable(),
    applyMigrations: createDatabaseMigrationApplier(),
  });
  const server = new CodegraphDaemonServer(pool);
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
              targetKey: fileKey,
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
    params: { collection, rows: [{ targetKey: fileKey, targetHash: "index-hash" }], removedKeys: [] },
  });
  const socketPath = join(root, "d.sock");
  await realDaemonSocket(socketPath, server);
  const client = new DaemonGraphDbClient(socketPath, fixturePhysicalCollectionName(collection));
  await client.init();
  openClient = client;
  return { server, client };
}

describe("doc target snapshot ops through the daemon client (bd tea-rags-mcp-bwilt.2)", () => {
  it("writeDocTargetSnapshots + readDocTargetSnapshots carry NUL-separated lines across the wire", async () => {
    const { client } = await connectedClient();
    const lines = [`m${NUL}Foo#bar${NUL}bar(x: 'a'): void`, `r${NUL}1${NUL}é \\ "q"`];

    await client.writeDocTargetSnapshots([{ hash: "h-surface", lines }]);
    await client.writeDocTargetSnapshots([{ hash: "h-surface", lines: ["ignored"] }]);

    expect(await client.readDocTargetSnapshots(["h-surface", "unknown"])).toEqual([{ hash: "h-surface", lines }]);
    expect(await client.readDocTargetSnapshots([])).toEqual([]);
  });

  it("listDocTargetSnapshotHashes answers every stored hash", async () => {
    const { client } = await connectedClient();
    expect(await client.listDocTargetSnapshotHashes()).toEqual([]);

    await client.writeDocTargetSnapshots([
      { hash: "hb", lines: ["b"] },
      { hash: "ha", lines: ["a"] },
    ]);

    expect(await client.listDocTargetSnapshotHashes()).toEqual(["ha", "hb"]);
  });

  it("deleteUncitedDocTargets answers its counts and keeps what a stamp cites", async () => {
    const { client } = await connectedClient();
    await client.replaceDocTargetHashes([{ targetKey: "file\u0000src/uncited.ts", targetHash: "gone" }], []);
    await client.writeDocTargetSnapshots([
      { hash: "index-hash", lines: ["kept by the target hash"] },
      { hash: "orphan", lines: ["nobody"] },
    ]);

    expect(await client.deleteUncitedDocTargets()).toEqual({ targetHashes: 1, snapshots: 1 });
    expect(await client.deleteUncitedDocTargets()).toEqual({ targetHashes: 0, snapshots: 0 });
    expect((await client.listDocTargetHashes()).map((row) => row.targetKey)).toEqual([fileKey]);
    expect(await client.listDocTargetSnapshotHashes()).toEqual(["index-hash"]);
  });

  it("acknowledgeDocSectionsWithSnapshots forwards sections, overrides and snapshots", async () => {
    const { server, client } = await connectedClient();

    const outcome = await client.acknowledgeDocSectionsWithSnapshots(
      [{ docRelPath: "docs/a.md", headingPath: ["Guide"], sectionOrdinal: 0 }],
      [{ targetKey: fileKey, targetHash: "tree-hash" }],
      [{ hash: "tree-hash", lines: ["tree line"] }],
    );

    expect(outcome).toEqual({ sections: 1, stamps: 1, unknown: [] });
    const stamps = (await server.handle({ id: 9, op: "storedDocSectionStamps", params: { collection } })) as {
      result: { stampedHash: string }[];
    };
    expect(stamps.result.map((s) => s.stampedHash)).toEqual(["tree-hash"]);
    expect(await client.readDocTargetSnapshots(["tree-hash"])).toEqual([{ hash: "tree-hash", lines: ["tree line"] }]);
  });

  it("acknowledgeDocSections keeps answering through the transactional ack, writing no snapshot", async () => {
    const { client } = await connectedClient();

    const outcome = await client.acknowledgeDocSections([{ docRelPath: "docs/a.md", headingPath: ["Guide"] }]);

    expect(outcome).toEqual({ sections: 1, stamps: 1, unknown: [] });
    expect((await client.storedDocSectionStamps()).map((s) => s.stampedHash)).toEqual(["index-hash"]);
    expect(await client.listDocTargetSnapshotHashes()).toEqual([]);
  });
});

describe("doc target snapshot ops in the capability handshake (bd tea-rags-mcp-bwilt.2)", () => {
  it("every new op is required: an older daemon cannot silently lack one", () => {
    for (const op of NEW_OPS) expect(REQUIRED_DAEMON_OPS, op).toContain(op);
  });

  it.each(NEW_OPS)("a daemon advertising every op but %s is reported incapable for it", (missing) => {
    const supportedOps = REQUIRED_DAEMON_OPS.filter((op: DaemonOp) => op !== missing);

    const verdict = assessDaemonCapability({ buildFingerprint: "fp", supportedOps }, "fp");

    expect(verdict.missingRequiredOps).toEqual([missing]);
  });
});
