import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../src/core/adapters/duckdb/client.js";
import { computeAndPersistCyclesAndSignals } from "../../../../src/core/adapters/duckdb/daemon/graph-analysis.js";
import { DATABASE_MIGRATIONS } from "../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../src/core/domains/maintenance/migration/database/runner.js";

// bd tea-rags-mcp-a2ddb — the derived codegraph signals of a symbol move every
// time the graph around it moves, file change or not. `diffSymbolSignals`
// names what moved since the previous run's `refreshSymbolSignalsPrev`; the
// payload healer rewrites exactly those points.
describe("DuckDbGraphClient symbol/file signal drift diff", () => {
  let dir: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-signals-diff-"));
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // `chunk_id` is the diff universe (bd tea-rags-mcp-85xha): only a symbol the
  // deferred chunk pass mapped to a Qdrant point has a point to heal, so the
  // default fixture is a MAPPED symbol and the unmapped case is opted into by
  // passing `null`.
  async function seedSymbol(
    relPath: string,
    symbolId: string,
    chunkId: string | null = `chunk-${symbolId}`,
  ): Promise<void> {
    await db.run("INSERT INTO cg_symbols_files (rel_path, language) VALUES (?, 'typescript')", [relPath]);
    await addSymbolToFile(relPath, symbolId, chunkId);
  }

  /** A second (or third) symbol of a file already seeded. */
  async function addSymbolToFile(relPath: string, symbolId: string, chunkId: string | null): Promise<void> {
    await db.run(
      "INSERT INTO cg_symbols (rel_path, symbol_id, fq_name, short_name, scope_json, chunk_id) VALUES (?, ?, ?, ?, '{}', ?)",
      [relPath, symbolId, symbolId, symbolId, chunkId],
    );
  }

  /** What the deferred chunk pass does when a file finally reaches a point. */
  async function mapSymbolToChunk(relPath: string, symbolId: string, chunkId: string): Promise<void> {
    await db.run("UPDATE cg_symbols SET chunk_id = ? WHERE rel_path = ? AND symbol_id = ?", [
      chunkId,
      relPath,
      symbolId,
    ]);
  }

  /** A walked file with NO symbol rows at all — a barrel, or a script of top-level statements. */
  async function seedFileWithoutSymbols(relPath: string): Promise<void> {
    await db.run("INSERT INTO cg_symbols_files (rel_path, language) VALUES (?, 'typescript')", [relPath]);
  }

  async function addFileEdge(sourcePath: string, targetPath: string): Promise<void> {
    await db.run("INSERT INTO cg_symbols_edges_file (source_rel_path, target_rel_path, import_text) VALUES (?, ?, ?)", [
      sourcePath,
      targetPath,
      `./${targetPath.replace(/\.ts$/, "")}`,
    ]);
  }

  async function addMethodEdge(source: string, sourcePath: string, target: string, targetPath: string): Promise<void> {
    await db.run(
      `INSERT INTO cg_symbols_edges_method
         (source_symbol_id, source_rel_path, target_symbol_id, target_rel_path, call_expression, target_symbol_key, edge_kind, confidence)
       VALUES (?, ?, ?, ?, ?, ?, 'exact', 1.0)`,
      [source, sourcePath, target, targetPath, `${target}()`, target],
    );
  }

  it("reports every symbol on the first diff, then only the ones whose signals moved", async () => {
    await seedSymbol("a.ts", "A");
    await seedSymbol("b.ts", "B");
    await addMethodEdge("A", "a.ts", "B", "b.ts");

    // Empty prev tables ⇒ the first run heals every point once.
    const first = await db.diffSymbolSignals();
    expect(first.symbols.map((s) => s.symbolId).sort()).toEqual(["A", "B"]);

    await db.refreshSymbolSignalsPrev();
    expect(await db.diffSymbolSignals()).toEqual({ symbols: [], files: [] });

    // A second caller of B: B's fanIn moved, A's signals did not.
    await seedSymbol("c.ts", "C");
    await addMethodEdge("C", "c.ts", "B", "b.ts");

    const second = await db.diffSymbolSignals();
    // C is new (absent from prev); B moved. A is unchanged and must stay out.
    expect(second.symbols.map((s) => s.symbolId).sort()).toEqual(["B", "C"]);
    expect(second.symbols.find((s) => s.symbolId === "B")?.relPath).toBe("b.ts");

    await db.refreshSymbolSignalsPrev();
    expect((await db.diffSymbolSignals()).symbols).toEqual([]);
  });

  it("detects a pageRank move with no edge change at all", async () => {
    await seedSymbol("a.ts", "A");
    await db.refreshSymbolSignalsPrev();
    expect((await db.diffSymbolSignals()).symbols).toEqual([]);

    await db.replacePageRanks(new Map([["A", 0.25]]));
    const moved = await db.diffSymbolSignals();
    expect(moved.symbols).toEqual([{ relPath: "a.ts", symbolId: "A" }]);
  });

  it("detects a confidence-only fan move that an edge COUNT would miss", async () => {
    await seedSymbol("a.ts", "A");
    await seedSymbol("b.ts", "B");
    await addMethodEdge("A", "a.ts", "B", "b.ts");
    await db.refreshSymbolSignalsPrev();
    expect((await db.diffSymbolSignals()).symbols).toEqual([]);

    // Same row count, different dispatch confidence — the payload's
    // confidence-weighted fanIn changes, so the point must be healed.
    await db.run("UPDATE cg_symbols_edges_method SET confidence = 0.25 WHERE target_symbol_id = 'B'");
    const moved = await db.diffSymbolSignals();
    expect(moved.symbols.map((s) => s.symbolId).sort()).toEqual(["A", "B"]);
  });

  it("reports file-level fan drift against cg_file_signals_prev", async () => {
    await seedSymbol("hub.ts", "Hub");
    await seedSymbol("leaf.ts", "Leaf");
    await addFileEdge("leaf.ts", "hub.ts");

    const first = await db.diffSymbolSignals();
    expect(first.files.map((f) => f.relPath).sort()).toEqual(["hub.ts", "leaf.ts"]);

    await db.refreshSymbolSignalsPrev();
    expect((await db.diffSymbolSignals()).files).toEqual([]);

    await seedSymbol("other.ts", "Other");
    await addFileEdge("other.ts", "hub.ts");

    const second = await db.diffSymbolSignals();
    // hub.ts gained fanIn, other.ts is new; leaf.ts is untouched.
    expect(second.files.map((f) => f.relPath).sort()).toEqual(["hub.ts", "other.ts"]);
  });

  it("keeps the prev tables in step with the current graph after a refresh", async () => {
    await seedSymbol("a.ts", "A");
    await db.refreshSymbolSignalsPrev();
    await db.run("DELETE FROM cg_symbols WHERE symbol_id = 'A'");
    await db.run("DELETE FROM cg_symbols_files WHERE rel_path = 'a.ts'");
    await db.refreshSymbolSignalsPrev();

    const symbols = await db.queryAll<{ n: number }>("SELECT COUNT(*) AS n FROM cg_symbol_signals_prev");
    const files = await db.queryAll<{ n: number }>("SELECT COUNT(*) AS n FROM cg_file_signals_prev");
    expect(Number(symbols[0]?.n ?? -1)).toBe(0);
    expect(Number(files[0]?.n ?? -1)).toBe(0);
  });

  // bd tea-rags-mcp-85xha — a graph-known symbol the chunk pass never matched
  // to a point has nothing to heal. Naming it costs the healer a bulk graph
  // read and an exact scroll that comes back empty, forever, because its fan
  // keeps moving with the graph around it.
  it("keeps a symbol with no Qdrant point out of the diff until it gains one", async () => {
    await seedSymbol("a.ts", "A");
    await seedSymbol("dark.ts", "Dark", null);
    await addMethodEdge("A", "a.ts", "Dark", "dark.ts");
    await db.refreshSymbolSignalsPrev();
    expect((await db.diffSymbolSignals()).symbols).toEqual([]);

    // The baseline stays WHOLESALE — the filter is the diff's alone.
    const baselined = await db.queryAll<{ n: number }>(
      "SELECT COUNT(*) AS n FROM cg_symbol_signals_prev WHERE symbol_id = 'Dark'",
    );
    expect(Number(baselined[0]?.n ?? -1)).toBe(1);

    // One dispatch-confidence change moves BOTH symbols' fan; only the mapped
    // one has a point to rewrite.
    await db.run("UPDATE cg_symbols_edges_method SET confidence = 0.25 WHERE target_symbol_id = 'Dark'");
    expect((await db.diffSymbolSignals()).symbols.map((s) => s.symbolId)).toEqual(["A"]);

    // The deferred chunk pass gives it a point ⇒ the same drift is healable now.
    await mapSymbolToChunk("dark.ts", "Dark", "chunk-Dark");
    const mapped = await db.diffSymbolSignals();
    expect(mapped.symbols.map((s) => s.symbolId).sort()).toEqual(["A", "Dark"]);
    expect(mapped.symbols.find((s) => s.symbolId === "Dark")?.relPath).toBe("dark.ts");
  });

  it("names a file only once one of its symbols has reached a point", async () => {
    await seedSymbol("mapped.ts", "Mapped");
    await seedSymbol("dark.ts", "Dark", null);
    await addSymbolToFile("dark.ts", "AlsoDark", null);
    await addFileEdge("dark.ts", "mapped.ts");

    // Empty baseline: every file is "absent from prev", and still only the
    // materialized one is named.
    expect((await db.diffSymbolSignals()).files.map((f) => f.relPath)).toEqual(["mapped.ts"]);

    // ONE mapped symbol is enough — the heal rewrites the whole file's points.
    await mapSymbolToChunk("dark.ts", "AlsoDark", "chunk-AlsoDark");
    expect((await db.diffSymbolSignals()).files.map((f) => f.relPath).sort()).toEqual(["dark.ts", "mapped.ts"]);
  });

  // The other side of the same coin: a file with NO symbols has nothing to map,
  // but it does have points and file-level fan — a barrel re-exporting its
  // neighbours, or a script that is all top-level statements.
  it("names a file that has no symbol rows at all — nothing to map is not nothing to heal", async () => {
    await seedSymbol("mapped.ts", "Mapped");
    await seedFileWithoutSymbols("barrel.ts");
    await addFileEdge("barrel.ts", "mapped.ts");

    expect((await db.diffSymbolSignals()).files.map((f) => f.relPath).sort()).toEqual(["barrel.ts", "mapped.ts"]);

    await db.refreshSymbolSignalsPrev();
    expect((await db.diffSymbolSignals()).files).toEqual([]);

    // Its fan moves because a neighbour changed; the file itself never will.
    await addFileEdge("barrel.ts", "other.ts");
    expect((await db.diffSymbolSignals()).files.map((f) => f.relPath)).toEqual(["barrel.ts"]);
  });

  it("still heals every MAPPED symbol exactly once on the first diff", async () => {
    await seedSymbol("a.ts", "A");
    await seedSymbol("b.ts", "B");
    await seedSymbol("dark.ts", "Dark", null);
    await addMethodEdge("A", "a.ts", "B", "b.ts");

    const first = await db.diffSymbolSignals();
    expect(first.symbols.map((s) => s.symbolId).sort()).toEqual(["A", "B"]);
    expect(first.files.map((f) => f.relPath).sort()).toEqual(["a.ts", "b.ts"]);

    await db.refreshSymbolSignalsPrev();
    expect(await db.diffSymbolSignals()).toEqual({ symbols: [], files: [] });
  });

  // bd tea-rags-mcp-g0qzg — PageRank is normalised over the whole graph, so any
  // edge moves every rank a little. A rank counts as moved only once it is more
  // than 1 % away from the value the payload carries.
  describe("pageRank tolerance", () => {
    const movedSymbols = async (): Promise<string[]> =>
      (await db.diffSymbolSignals()).symbols.map((s) => s.symbolId).sort();

    const baselineRank = async (symbolId: string): Promise<number> => {
      const rows = await db.queryAll<{ page_rank: number }>(
        "SELECT page_rank FROM cg_symbol_signals_prev WHERE symbol_id = ?",
        [symbolId],
      );
      return Number(rows[0]?.page_rank);
    };

    /** Rank one declaration of `<symbol>.ts` and nothing else. */
    const rank = async (symbolId: string, value: number): Promise<void> =>
      db.replacePageRanks(new Map([[`${symbolId.toLowerCase()}.ts|${symbolId}`, value]]));

    it("names only the two ends of a new edge although every rank shifted", async () => {
      const callers = 120;
      await seedSymbol("hub.ts", "Hub");
      for (let i = 0; i < callers; i++) {
        await seedSymbol(`s${i}.ts`, `S${i}`);
        await addMethodEdge(`S${i}`, `s${i}.ts`, "Hub", "hub.ts");
      }
      await computeAndPersistCyclesAndSignals(db);
      await db.refreshSymbolSignalsPrev();
      expect(await movedSymbols()).toEqual([]);

      await addMethodEdge("S0", "s0.ts", "S1", "s1.ts");
      await computeAndPersistCyclesAndSignals(db);

      // The premise: the normalisation moved every single rank.
      const shifted = await db.queryAll<{ n: number }>(
        `SELECT COUNT(*) AS n FROM cg_symbols_metrics m
           JOIN cg_symbol_signals_prev p ON p.rel_path = m.rel_path AND p.symbol_id = m.symbol_id
          WHERE abs(m.page_rank - p.page_rank) > 1e-12`,
      );
      expect(Number(shifted[0]?.n)).toBe(callers + 1);

      expect(await movedSymbols()).toEqual(["S0", "S1"]);
    });

    it("accumulates moves below the tolerance and reports them once they add up to more than 1 %", async () => {
      await seedSymbol("a.ts", "A");
      await rank("A", 0.1);
      await db.refreshSymbolSignalsPrev();

      await rank("A", 0.1006);
      expect(await movedSymbols()).toEqual([]);
      await db.refreshSymbolSignalsPrev();
      // The payload still says 0.1, and so must the baseline.
      expect(await baselineRank("A")).toBe(0.1);

      await rank("A", 0.1012);
      expect(await movedSymbols()).toEqual(["A"]);
      await db.refreshSymbolSignalsPrev();
      expect(await baselineRank("A")).toBe(0.1012);
      expect(await movedSymbols()).toEqual([]);
    });

    it("records the current rank of a row that moved by fan alone, because the heal wrote it", async () => {
      await seedSymbol("a.ts", "A");
      await seedSymbol("b.ts", "B");
      await rank("A", 0.1);
      await db.refreshSymbolSignalsPrev();

      await addMethodEdge("A", "a.ts", "B", "b.ts");
      await rank("A", 0.1006);
      expect(await movedSymbols()).toEqual(["A", "B"]);
      await db.refreshSymbolSignalsPrev();
      expect(await baselineRank("A")).toBe(0.1006);
    });

    it("judges tiny ranks relatively, and any rank that leaves or reaches zero as moved", async () => {
      await seedSymbol("a.ts", "A");
      await db.refreshSymbolSignalsPrev();
      expect(await movedSymbols()).toEqual([]);

      await rank("A", 1e-7);
      expect(await movedSymbols()).toEqual(["A"]);
      await db.refreshSymbolSignalsPrev();

      await rank("A", 1.005e-7);
      expect(await movedSymbols()).toEqual([]);
      await rank("A", 0.98e-7);
      expect(await movedSymbols()).toEqual(["A"]);
      await db.replacePageRanks(new Map());
      expect(await movedSymbols()).toEqual(["A"]);
    });

    it("counts why symbols moved and how many rank moves the tolerance held back", async () => {
      for (const id of ["A", "B", "C", "D"]) await seedSymbol(`${id.toLowerCase()}.ts`, id);
      await seedSymbol("dark.ts", "Dark", null);
      const ranks = (entries: Record<string, number>): Map<string, number> =>
        new Map(Object.entries(entries).map(([id, value]) => [`${id.toLowerCase()}.ts|${id}`, value]));
      await db.replacePageRanks(ranks({ A: 0.1, B: 0.1, C: 0.1, D: 0.1, Dark: 0.1 }));
      await db.refreshSymbolSignalsPrev();

      // A and B by fan (B's rank moves too), C by rank only, D held back, E new;
      // Dark has no point, so it is in no count.
      await addMethodEdge("A", "a.ts", "B", "b.ts");
      await seedSymbol("e.ts", "E");
      await db.replacePageRanks(ranks({ A: 0.1, B: 0.2, C: 0.12, D: 0.1005, E: 0.1, Dark: 0.1005 }));

      const drift = await db.diffSymbolSignals();
      expect(drift.symbolTally).toEqual({
        absentFromBaseline: 1,
        movedByFan: 2,
        movedByRankOnly: 1,
        rankHeldBack: 1,
      });
      expect(drift.symbols).toHaveLength(4);
    });

    it("keeps the previous baseline, and so the diff, when the refresh fails halfway", async () => {
      await seedSymbol("a.ts", "A");
      await rank("A", 0.1);
      await db.refreshSymbolSignalsPrev();
      await rank("A", 0.2);

      await db.run("ALTER TABLE cg_file_signals_prev RENAME TO cg_file_signals_away");
      await expect(db.refreshSymbolSignalsPrev()).rejects.toThrow(/cg_file_signals_prev/);
      await db.run("ALTER TABLE cg_file_signals_away RENAME TO cg_file_signals_prev");

      expect(await baselineRank("A")).toBe(0.1);
      expect(await movedSymbols()).toEqual(["A"]);
      await db.refreshSymbolSignalsPrev();
      expect(await movedSymbols()).toEqual([]);
    });
  });
});
