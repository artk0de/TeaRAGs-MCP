/**
 * `cg_env_variable_reads` / `cg_env_sample_names` persistence (bd
 * tea-rags-mcp-rgogz): the per-file replace, the whole-table replace of the
 * sample names, the removed-file cascade, and the coverage read that tells a
 * graph built before env reads were collected from a project that reads none.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DuckDbGraphClient } from "../../../../src/core/adapters/duckdb/client.js";
import { DuckDbGraphSession } from "../../../../src/core/adapters/duckdb/graph-session.js";
import type { EnvVariableReadFact } from "../../../../src/core/contracts/types/codegraph.js";
import { DATABASE_MIGRATIONS } from "../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../src/core/domains/maintenance/migration/database/runner.js";

function envRead(name: string, extra: Partial<EnvVariableReadFact> = {}): EnvVariableReadFact {
  return { name, isAlias: false, line: 1, expression: `process.env.${name}`, ...extra };
}

describe("DuckDbEnvVariableStore", () => {
  let dir: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-env-variable-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Every statement the session runs against an env table from here on. */
  function recordEnvStatements(): string[] {
    const statements: string[] = [];
    const { run } = DuckDbGraphSession.prototype;
    vi.spyOn(DuckDbGraphSession.prototype, "run").mockImplementation(async function (
      this: DuckDbGraphSession,
      sql: string,
      params: unknown[] = [],
    ) {
      if (sql.includes("cg_env_")) statements.push(sql);
      return run.call(this, sql, params);
    });
    return statements;
  }

  describe("env variable reads", () => {
    it("round-trips every column and lists by name, file, line", async () => {
      const aliased = envRead("OLD_URL", {
        isAlias: true,
        line: 7,
        symbolId: "Config#url",
        expression: 'env("URL", "OLD_URL") ?? "x"',
      });
      await db.replaceEnvVariableReadsBulk([
        { relPath: "b.ts", rows: [envRead("URL", { line: 10 }), envRead("URL", { line: 9 }), aliased] },
        { relPath: "a.ts", rows: [envRead("URL", { line: 30 })] },
      ]);

      expect(await db.listEnvVariableReads()).toEqual([
        { relPath: "b.ts", ...aliased },
        { relPath: "a.ts", ...envRead("URL", { line: 30 }) },
        { relPath: "b.ts", ...envRead("URL", { line: 9 }) },
        { relPath: "b.ts", ...envRead("URL", { line: 10 }) },
      ]);
    });

    it("replaces a file's rows, clears a file with none, and leaves an unnamed file alone", async () => {
      await db.replaceEnvVariableReadsBulk([
        { relPath: "a.ts", rows: [envRead("OLD_KEY")] },
        { relPath: "b.ts", rows: [envRead("GONE_KEY")] },
        { relPath: "c.ts", rows: [envRead("KEPT_KEY")] },
      ]);
      await db.replaceEnvVariableReadsBulk([
        { relPath: "a.ts", rows: [envRead("NEW_KEY")] },
        { relPath: "b.ts", rows: [] },
      ]);

      expect((await db.listEnvVariableReads()).map((r) => [r.relPath, r.name])).toEqual([
        ["c.ts", "KEPT_KEY"],
        ["a.ts", "NEW_KEY"],
      ]);
    });

    it("writes nothing for a file whose reads did not move", async () => {
      const entries = [
        { relPath: "a.ts", rows: [envRead("API_KEY", { symbolId: "A#m" }), envRead("API_URL")] },
        { relPath: "b.ts", rows: [] },
      ];
      await db.replaceEnvVariableReadsBulk(entries);
      const statements = recordEnvStatements();

      await db.replaceEnvVariableReadsBulk(entries);

      expect(statements).toEqual([]);
    });

    it("is a no-op for empty entries", async () => {
      await db.replaceEnvVariableReadsBulk([]);
      expect(await db.listEnvVariableReads()).toEqual([]);
    });
  });

  describe("env sample names", () => {
    it("makes the table equal the rows, once per file and name, ordered by name then file", async () => {
      await db.replaceEnvSampleNames([{ relPath: ".env.old", name: "GONE" }]);
      await db.replaceEnvSampleNames([
        { relPath: "b/.env.example", name: "PORT" },
        { relPath: "a/.env.example", name: "PORT" },
        { relPath: "a/.env.example", name: "PORT" },
        { relPath: "b/.env.example", name: "HOST" },
      ]);

      expect(await db.listEnvSampleNames()).toEqual([
        { relPath: "b/.env.example", name: "HOST" },
        { relPath: "a/.env.example", name: "PORT" },
        { relPath: "b/.env.example", name: "PORT" },
      ]);
    });

    it("writes nothing when the names did not move, and an empty list clears the table", async () => {
      await db.replaceEnvSampleNames([
        { relPath: ".env.example", name: "PORT" },
        { relPath: ".env.example", name: "HOST" },
      ]);
      const statements = recordEnvStatements();

      await db.replaceEnvSampleNames([
        { relPath: ".env.example", name: "HOST" },
        { relPath: ".env.example", name: "PORT" },
      ]);
      expect(statements).toEqual([]);

      await db.replaceEnvSampleNames([]);
      expect(await db.listEnvSampleNames()).toEqual([]);
    });
  });

  it("drops a removed file from every env table, singly and in a batch", async () => {
    const paths = ["a.ts", "b.ts", "c.ts"];
    await db.replaceEnvVariableReadsBulk(paths.map((relPath) => ({ relPath, rows: [envRead("API_KEY")] })));
    await db.replaceEnvSampleNames(paths.map((relPath) => ({ relPath, name: "API_KEY" })));

    await db.removeFile("a.ts");
    await db.removeFiles(["b.ts"]);

    expect((await db.listEnvVariableReads()).map((r) => r.relPath)).toEqual(["c.ts"]);
    expect((await db.listEnvSampleNames()).map((r) => r.relPath)).toEqual(["c.ts"]);
    expect(await db.queryAll("SELECT rel_path FROM cg_env_variable_read_files")).toEqual([{ rel_path: "c.ts" }]);
  });

  describe("coverage", () => {
    const track = async (relPath: string): Promise<void> =>
      db.upsertFile({ relPath, language: "typescript" }, { fileEdges: [], methodEdges: [] });

    it("counts a file whose env reads were never collected as uncovered", async () => {
      await track("a.ts");
      await track("b.ts");
      expect(await db.getEnvVariableReadCoverage()).toEqual({ trackedFiles: 2, coveredFiles: 0 });
    });

    it("covers a file walked with no reads, and stays partial until every tracked file is walked", async () => {
      await track("a.ts");
      await track("b.ts");
      await db.replaceEnvVariableReadsBulk([{ relPath: "a.ts", rows: [] }]);
      expect(await db.getEnvVariableReadCoverage()).toEqual({ trackedFiles: 2, coveredFiles: 1 });

      await db.replaceEnvVariableReadsBulk([{ relPath: "b.ts", rows: [envRead("API_KEY")] }]);
      expect(await db.getEnvVariableReadCoverage()).toEqual({ trackedFiles: 2, coveredFiles: 2 });
    });

    it("ignores a walked file the graph does not track", async () => {
      await track("a.ts");
      await db.replaceEnvVariableReadsBulk([{ relPath: "untracked.ts", rows: [] }]);
      expect(await db.getEnvVariableReadCoverage()).toEqual({ trackedFiles: 1, coveredFiles: 0 });
    });

    it("tracks nothing on an empty graph", async () => {
      expect(await db.getEnvVariableReadCoverage()).toEqual({ trackedFiles: 0, coveredFiles: 0 });
    });
  });
});
