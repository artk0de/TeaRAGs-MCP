/**
 * bd tea-rags-mcp-ndr8u — batched edge-write THROUGHPUT canary (bd
 * tea-rags-mcp-f2jsb). Moved out of the per-commit suite: wall clock depends on
 * machine load, so the suite now pins the batching mechanism by prepared-
 * statement count (tests/core/adapters/duckdb/client-batched-edge-writes.test.ts)
 * and the rows/sec number lives here.
 *
 * What it guards: taxdome once wrote 1.58M method edges through one prepared
 * `INSERT OR IGNORE` per row — ~97 rows/sec, hours of WAL writes. The batched
 * path writes 10k edges in 62 statements. Measured wall time is DuckDB inserting
 * rows, not statement round trips:
 *
 *   load (1-min)   10k edges   rows/sec   source
 *   9.6            0.99 s      10.1k      this script, 2026-12-01
 *   normal         2.5–7 s     1.4k–4k    vitest run (per-commit suite)
 *   starved        52 s        ~190       vitest run under CPU starvation
 *
 * Threshold: 10k edges under 15 s (BUDGET_MS) — a return to ~100 rows/sec takes
 * ~100 s. Record `uptime` next to any number: under heavy load the budget is
 * not comparable (.claude/rules/live-validation.md).
 *
 * Runs against the compiled build — `npm run build` first.
 *
 *   node benchmarks/ndr8u-batched-edge-writes-throughput.mjs [--edges 10000] [--budget-ms 15000]
 */
import { mkdtempSync, rmSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";

import { DuckDbGraphClient } from "../build/core/adapters/duckdb/client.js";
import { DATABASE_MIGRATIONS } from "../build/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../build/core/domains/maintenance/migration/database/runner.js";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};

const EDGES = Number(arg("edges", 10_000));
const BUDGET_MS = Number(arg("budget-ms", 15_000));

const dir = mkdtempSync(join(tmpdir(), "ndr8u-edge-bench-"));
const db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
try {
  await db.init();
  await runMigrations(db, DATABASE_MIGRATIONS);

  const methodEdges = Array.from({ length: EDGES }, (_, i) => ({
    sourceSymbolId: `S#m${i}`,
    targetSymbolId: `T#t${i}`,
    targetRelPath: "app/t.rb",
    callExpression: `t${i}()`,
  }));

  const t0 = performance.now();
  await db.upsertFile({ relPath: "app/s.rb", language: "ruby" }, { fileEdges: [], methodEdges });
  const elapsedMs = performance.now() - t0;

  const rows = await db.queryAll("SELECT COUNT(*) AS n FROM cg_symbols_edges_method");
  const landed = Number(rows[0].n);
  const rowsPerSec = Math.round(EDGES / (elapsedMs / 1000));
  const withinBudget = elapsedMs < BUDGET_MS && landed === EDGES;

  console.log(
    JSON.stringify({
      edges: EDGES,
      landed,
      elapsedMs: Math.round(elapsedMs),
      rowsPerSec,
      budgetMs: BUDGET_MS,
      load1m: Number(loadavg()[0].toFixed(2)),
      verdict: withinBudget ? "ok" : "regression",
    }),
  );
  process.exitCode = withinBudget ? 0 : 1;
} finally {
  await db.close();
  rmSync(dir, { recursive: true, force: true });
}
