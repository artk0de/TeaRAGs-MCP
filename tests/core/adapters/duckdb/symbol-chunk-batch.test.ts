/**
 * Batched covering-chunk lookup (bd tea-rags-mcp-4qdj0, WP-B): one
 * `findSymbolChunks` read answers every id exactly as N `findSymbolChunk`
 * reads would — exact tier, last-segment tier, the owner-prefix check of
 * bd tea-rags-mcp-ll0s8, and the `ORDER BY symbol_id LIMIT 1` tie-break.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../src/core/adapters/duckdb/client.js";
import { DATABASE_MIGRATIONS } from "../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../src/core/domains/maintenance/migration/database/runner.js";

/** symbolId → chunk id (null = the symbol exists without a covering chunk). */
const FIXTURE: Record<string, Record<string, string | null>> = {
  "app/models/foo.rb": { Foo: null, "Foo#bar": "chunk_foo_bar", Baz: "chunk_baz" },
  "app/models/concerns/account/suspensions.rb": {
    "Account::Suspensions": "chunk_suspensions",
    "Account::Suspensions.suspended": "chunk_scope_suspended",
  },
  "app/models/other.rb": { Other: "chunk_other", "Other#suspended": "chunk_other_suspended" },
  "app/filters/account_filter.rb": { "AccountFilter#status_scope": "chunk_status_scope" },
  "app/controllers/api/admin/sites_controller.rb": {
    "Api::Admin::SitesController#update": "chunk_admin_sites_update",
    "Api::Admin::UsersController#update": "chunk_admin_users_update",
  },
  "app/controllers/api/guest/x_controller.rb": { "Api::Guest::XController#show": "chunk_guest_show" },
  "lib/weird.rb": { "Weird:::odd": "chunk_weird_odd", "Pct%Owner#run": "chunk_pct_run" },
  // One symbol id in two files (bd tea-rags-mcp-7x8lx), the later path inserted first.
  "lib/z_dup.rb": { "Dup#run": "chunk_dup_z" },
  "lib/a_dup.rb": { "Dup#run": "chunk_dup_a" },
};

const PROBES = [
  // exact tier
  "Foo#bar",
  "Baz",
  "Account::Suspensions",
  // symbol present, no covering chunk → tail tier; "Foo" has no namesake → null
  "Foo",
  // bare ids: tie between owners broken by ORDER BY symbol_id
  "suspended",
  "update",
  "bar",
  // DSL host-class / concern reach (owner-prefix at a segment boundary)
  "Account.suspended",
  "Account::Suspensions.suspended",
  // owner-prefix mismatches (ll0s8)
  "Acc.suspended",
  "Api::Guest::Documents::SignatureRequestsController#update",
  "Api::Admin.update",
  "Api.update",
  // LIKE metacharacters are literals
  "statusXscope",
  "status_scope",
  "Pct%Owner.run",
  "PctXOwner.run",
  // a tail carrying a lone ':' and an empty tail
  "Weird:::odd",
  ":odd",
  "Foo#",
  // one symbol id held by two files: exact tier and tail tier
  "Dup#run",
  "run",
  // absent
  "nonexistent_member",
  "Nope#x",
];

describe("DuckDbGraphClient — findSymbolChunks parity with findSymbolChunk", () => {
  let dir: string;
  let client: DuckDbGraphClient;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-chunk-batch-"));
    client = new DuckDbGraphClient({ path: join(dir, "graph.duckdb") });
    await client.init();
    await runMigrations(client, DATABASE_MIGRATIONS);
    for (const [path, symbols] of Object.entries(FIXTURE)) {
      const rel = path;
      await client.upsertSymbols(
        rel,
        Object.keys(symbols).map((symbolId) => ({
          symbolId,
          fqName: symbolId,
          shortName: symbolId.split(/[#.]|::/).pop() ?? symbolId,
          relPath: rel,
          scope: [],
        })),
      );
      const joined = Object.entries(symbols).filter((entry): entry is [string, string] => entry[1] !== null);
      await client.updateSymbolChunkIds(rel, new Map(joined));
    }
  });

  afterAll(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("answers every probe id exactly as the per-id lookup does", async () => {
    const perId = new Map<string, unknown>();
    for (const id of PROBES) perId.set(id, await client.findSymbolChunk(id));

    const batched = await client.findSymbolChunks([...PROBES, "Foo#bar", "suspended"]);

    expect(new Map(batched.map((entry) => [entry.symbolId, entry.location]))).toEqual(perId);
    expect(batched).toHaveLength(PROBES.length);
  });

  it("pins the resolved locations the parity rests on", async () => {
    const byId = new Map(
      (await client.findSymbolChunks(PROBES)).map((entry) => [entry.symbolId, entry.location?.chunkId ?? null]),
    );
    expect(byId.get("Foo#bar")).toBe("chunk_foo_bar");
    expect(byId.get("Baz")).toBe("chunk_baz");
    expect(byId.get("Foo")).toBeNull();
    expect(byId.get("suspended")).toBe("chunk_scope_suspended");
    expect(byId.get("update")).toBe("chunk_admin_sites_update");
    expect(byId.get("Account.suspended")).toBe("chunk_scope_suspended");
    expect(byId.get("Acc.suspended")).toBeNull();
    expect(byId.get("Api::Guest::Documents::SignatureRequestsController#update")).toBeNull();
    expect(byId.get("Api::Admin.update")).toBe("chunk_admin_sites_update");
    expect(byId.get("statusXscope")).toBeNull();
    expect(byId.get("status_scope")).toBe("chunk_status_scope");
    expect(byId.get("Pct%Owner.run")).toBe("chunk_pct_run");
    expect(byId.get("PctXOwner.run")).toBeNull();
    expect(byId.get("nonexistent_member")).toBeNull();
  });

  it("picks the first file by rel_path when one symbol id has several chunk rows", async () => {
    const perId = await client.findSymbolChunk("Dup#run");
    const byTail = await client.findSymbolChunk("run");
    const batched = new Map(
      (await client.findSymbolChunks(["Dup#run", "run"])).map((entry) => [entry.symbolId, entry.location]),
    );

    const first = { relPath: "lib/a_dup.rb", chunkId: "chunk_dup_a" };
    expect(perId).toEqual(first);
    expect(byTail).toEqual(first);
    expect(batched.get("Dup#run")).toEqual(first);
    expect(batched.get("run")).toEqual(first);
  });

  it("answers an empty id list without a read", async () => {
    expect(await client.findSymbolChunks([])).toEqual([]);
  });
});
