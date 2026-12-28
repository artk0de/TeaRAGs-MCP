/**
 * Previous-run signal baseline (`cg_symbol_signals_prev` / `cg_file_signals_prev`,
 * migration 023) and the diff against it — bd tea-rags-mcp-a2ddb.
 *
 * Every other derived table here is a wholesale recompute that self-corrects.
 * The Qdrant payload built from those tables is not: it was rewritten only for
 * the files in a run's chunk map, so a file that stopped changing kept the
 * fanIn / fanOut / pageRank it had when it last changed. These two tables are
 * what lets the run tell "moved" from "unchanged" without re-reading every
 * point: the baseline is written at the END of a successful heal, and the next
 * run diffs the fresh graph against it.
 *
 * The two halves are deliberately NOT symmetrical, because the two signals are
 * not: chunk fan is the confidence-weighted `SUM(COALESCE(confidence, 1.0))`
 * that `getChunkSignalsBulk` writes into the payload (bd tea-rags-mcp-s5ato),
 * grouped by `(rel_path, symbol_id)` exactly as that read is (bd
 * tea-rags-mcp-xtdkq); file fan is a plain COUNT over `cg_symbols_edges_file`,
 * keyed by path. Diffing anything but the expression the payload is built from
 * produces a diff that is right about edges and wrong about signals — an edge
 * COUNT, for instance, misses a dispatch-confidence change that moves fanIn
 * from 1 to 0.25, and grouping the fan on the bare symbolId while the payload
 * carries the per-file number leaves every namesake permanently "moved".
 *
 * `page_rank` joins on `(rel_path, symbol_id)` like the fan (bd
 * tea-rags-mcp-4g9ga, migration 028), falling back to a rank 028 carried over
 * with no file (`rel_path = ''`) — the value `getChunkSignalsBulk` writes for
 * such a symbol, so the migration alone names nothing as moved.
 *
 * The baseline's `page_rank` is not "the rank of the previous run" but the rank
 * the diff measures the payload against: a move within
 * `PAGE_RANK_RELATIVE_TOLERANCE` is neither healed nor recorded (bd
 * tea-rags-mcp-g0qzg). The fans carry no such slack.
 *
 * Who drives the refresh, and why `transitiveImpact` / `isHub` sit outside the
 * comparison: `src/core/domains/trajectory/codegraph/CLAUDE.md`.
 */

import type {
  CodegraphGraphAnalyticsStore,
  CodegraphSignalDrift,
  RelPath,
  SymbolId,
  SymbolSignalDriftTally,
} from "../../contracts/types/codegraph.js";
import type { DuckDbGraphSession } from "./graph-session.js";

/**
 * Current per-symbol signals, expressed exactly as
 * `DuckDbMethodEdgeReader#getChunkSignalsBulk` expresses them, projected onto
 * the `(rel_path, symbol_id)` identity of `cg_symbols` — the payload is written
 * per FILE's points, so the diff has to name the file as well as the symbol.
 *
 * `round(…, 2)` mirrors `roundEdgeWeightSum`: the `confidence` column is REAL
 * and SUM accumulates in DOUBLE, so three 1/3-confidence edges land on
 * 1.0000000298… Without the rounding every run would diff against float noise
 * and heal the whole corpus forever.
 *
 * `chunk_id` rides along because the DIFF needs it and the baseline does not:
 * `cur` is already reading `cg_symbols`, so projecting one more column is free,
 * while a second join to test it would not be. The baseline INSERT names its
 * columns explicitly and simply ignores it.
 */
const CURRENT_SYMBOL_SIGNALS = `
  WITH fi AS (
    SELECT target_rel_path AS rel_path, target_symbol_id AS symbol_id,
           round(SUM(COALESCE(confidence, 1.0)), 2) AS fan_in
    FROM cg_symbols_edges_method
    WHERE target_symbol_id IS NOT NULL
    GROUP BY 1, 2
  ), fo AS (
    SELECT source_rel_path AS rel_path, source_symbol_id AS symbol_id,
           round(SUM(COALESCE(confidence, 1.0)), 2) AS fan_out
    FROM cg_symbols_edges_method
    GROUP BY 1, 2
  ), cur AS (
    SELECT s.rel_path,
           s.symbol_id,
           s.chunk_id,
           COALESCE(fi.fan_in, 0)   AS fan_in,
           COALESCE(fo.fan_out, 0)  AS fan_out,
           COALESCE(m.page_rank, ml.page_rank, 0) AS page_rank
    FROM cg_symbols s
    LEFT JOIN fi ON fi.rel_path = s.rel_path AND fi.symbol_id = s.symbol_id
    LEFT JOIN fo ON fo.rel_path = s.rel_path AND fo.symbol_id = s.symbol_id
    LEFT JOIN cg_symbols_metrics m ON m.rel_path = s.rel_path AND m.symbol_id = s.symbol_id
    LEFT JOIN cg_symbols_metrics ml ON ml.rel_path = '' AND ml.symbol_id = s.symbol_id
  )`;

/**
 * Current per-file signals — the file universe is `cg_symbols_files` (every
 * walked file, including ones with no edges at all), LEFT JOINed against the
 * per-direction edge counts, which is the same shape `getFileMetricsBulk` reads.
 *
 * `transitiveImpact` and `isHub` are deliberately NOT part of the identity: the
 * first is a depth-5 reverse BFS that would have to be recomputed for the whole
 * corpus to diff, and the second is a comparison against a collection-wide p95
 * that moves for every file at once. Both are healed for the files this diff
 * DOES name, and both stay as they were for the rest until the next
 * `--force-enrichments codegraph`.
 */
const CURRENT_FILE_SIGNALS = `
  WITH ffi AS (
    SELECT target_rel_path AS rel_path, COUNT(*) AS fan_in
    FROM cg_symbols_edges_file
    GROUP BY 1
  ), ffo AS (
    SELECT source_rel_path AS rel_path, COUNT(*) AS fan_out
    FROM cg_symbols_edges_file
    GROUP BY 1
  ), cur AS (
    SELECT f.rel_path,
           COALESCE(ffi.fan_in, 0)  AS fan_in,
           COALESCE(ffo.fan_out, 0) AS fan_out
    FROM cg_symbols_files f
    LEFT JOIN ffi ON ffi.rel_path = f.rel_path
    LEFT JOIN ffo ON ffo.rel_path = f.rel_path
  )`;

/**
 * The diff universe is what is MATERIALIZED in Qdrant, not what is in the graph
 * (bd tea-rags-mcp-85xha), and `cg_symbols.chunk_id` is the graph's own record
 * of which symbols reached a point: the deferred chunk pass is its only writer,
 * it REPLACES the column per file it names, and it runs BEFORE the heal in the
 * same completion tail — so at diff time the column is as fresh as the run's
 * chunk map. This clause is the FILE half; the symbol half is `chunk_id` on the
 * row itself, projected by `CURRENT_SYMBOL_SIGNALS`.
 *
 * A file is named when ANY one of its symbols is mapped, because the heal writes
 * the file level onto EVERY point of the file rather than per symbol.
 *
 * Without the predicate the diff is over the whole graph, and the graph is wider
 * than the index: a file the extractor walked but the chunk pass never matched
 * to a point re-enters the diff on every fan change, forever. Measured on
 * taxdome right after a `--force-enrichments codegraph` recompute: 218 such
 * files, 218 exact scrolls, 0 points rewritten, 9.8 s — plus the bulk graph
 * reads `createSignalBuilders` paid for those paths.
 *
 * The disjunct is what keeps the predicate from over-narrowing. `chunk_id` can
 * only speak for files that HAVE symbols; a barrel of `export *`, or a script
 * that is all top-level statements, walks into `cg_symbols_files` with edges and
 * Qdrant points and no symbol row to carry the marker. Excluding those would let
 * their `codegraph.symbols.file.*` block go stale for good — the very defect
 * migration 023 exists to close — so they stay in. What that readmits is the
 * subset of them that have no points either, and there is no marker in the graph
 * that separates the two; they are a bounded residual, not the 218-file case,
 * which is symbol-BEARING files whose symbols are all unmapped.
 */
const FILE_MAY_HAVE_POINTS = `(EXISTS (
         SELECT 1 FROM cg_symbols s
         WHERE s.rel_path = cur.rel_path AND s.chunk_id IS NOT NULL
       )
       -- Kept: a file with no symbol rows (barrel, top-level-only script) has points
       -- and file fan but nothing to map; the point-less ones are a bounded residual.
       OR NOT EXISTS (SELECT 1 FROM cg_symbols s WHERE s.rel_path = cur.rel_path))`;

/**
 * How far a rank may be from the baseline, as a share of the baseline, before it
 * counts as moved. PageRank is normalised over the whole graph, so one new edge
 * moves every rank a little: compared exactly, 357 new edges named 78,715 points
 * on taxdome. The rank only feeds rerank weights and percentile labels, where a
 * 1 % error is far below the spread between symbols.
 *
 * What the payload can be off by, given `refreshSymbolSignalsPrev` keeps the
 * baseline of a rank it did not record:
 * - a point the heal wrote carries the baseline itself: at most 1 %;
 * - a point the RUN wrote (`skipRelPaths`, or a chunk it owed) carries a fresher
 *   rank than the kept baseline. Both that rank and the current one lie within
 *   1 % of the same baseline, so they differ by at most 2 % of it, 2.02 % of the
 *   payload value. Rewriting the point again does not widen that: the baseline
 *   stays the common reference.
 */
const PAGE_RANK_RELATIVE_TOLERANCE = 0.01;

/**
 * Absolute floor under the relative tolerance: DOUBLE noise, never a real move.
 * It decides the case the relative rule cannot, a baseline of zero, where every
 * rank above it is a move. Real ranks do not get near it: the smallest one is
 * about 0.15 / N, and 1 % of that is still 1.5e-10 in a graph of ten million
 * symbols.
 */
const PAGE_RANK_NOISE_FLOOR = "1e-12";

/**
 * Current symbol signals with the verdict against the baseline, one row per
 * symbol. The diff, its tally and the baseline refresh all read THIS, because
 * they must agree: a row the diff names and the refresh keeps is healed on every
 * run, and a row the refresh records but the diff did not name goes stale unseen.
 *
 * On a row that `is_absent` from the baseline the two `_moved` columns are NULL.
 */
const JUDGED_SYMBOL_SIGNALS = `${CURRENT_SYMBOL_SIGNALS}, judged AS (
    SELECT cur.*,
           p.page_rank AS prev_page_rank,
           p.symbol_id IS NULL AS is_absent,
           (cur.fan_in <> p.fan_in OR cur.fan_out <> p.fan_out) AS fan_moved,
           abs(cur.page_rank - p.page_rank)
             > greatest(${PAGE_RANK_RELATIVE_TOLERANCE} * p.page_rank, ${PAGE_RANK_NOISE_FLOOR}) AS rank_moved
    FROM cur
    LEFT JOIN cg_symbol_signals_prev p ON p.rel_path = cur.rel_path AND p.symbol_id = cur.symbol_id
  )`;

/** A `judged` row whose current signals differ from the baseline by enough to heal. */
const SYMBOL_MOVED = "(is_absent OR fan_moved OR rank_moved)";

export class DuckDbSignalDriftStore implements Pick<
  CodegraphGraphAnalyticsStore,
  "diffSymbolSignals" | "refreshSymbolSignalsPrev"
> {
  constructor(private readonly session: DuckDbGraphSession) {}

  /**
   * Symbols and files whose derived signals differ from the baseline the last
   * successful heal recorded, RESTRICTED to the ones that have a Qdrant point to
   * rewrite (see `FILE_MAY_HAVE_POINTS`). A row absent from the baseline
   * counts as moved — which is what makes the first run after migration 023 heal
   * every materialized point once, with no extraction and no embeddings. Fans are
   * compared exactly, the rank with `PAGE_RANK_RELATIVE_TOLERANCE`.
   *
   * Rows that vanished from the graph are NOT reported: their Qdrant points went
   * with the file, and `refreshSymbolSignalsPrev` replaces the baseline wholesale
   * so they never accumulate.
   */
  async diffSymbolSignals(): Promise<CodegraphSignalDrift> {
    const symbols = await this.session.queryAll<{ rel_path: RelPath; symbol_id: SymbolId }>(
      `${JUDGED_SYMBOL_SIGNALS}
       SELECT rel_path, symbol_id FROM judged
       WHERE chunk_id IS NOT NULL AND ${SYMBOL_MOVED}`,
    );
    const symbolTally = await this.tallySymbolDrift();
    const files = await this.session.queryAll<{ rel_path: RelPath }>(
      `${CURRENT_FILE_SIGNALS}
       SELECT cur.rel_path
       FROM cur
       LEFT JOIN cg_file_signals_prev p ON p.rel_path = cur.rel_path
       WHERE ${FILE_MAY_HAVE_POINTS}
         AND (p.rel_path IS NULL
           OR cur.fan_in <> p.fan_in
           OR cur.fan_out <> p.fan_out)`,
    );
    return {
      symbols: symbols.map((r) => ({ relPath: r.rel_path, symbolId: r.symbol_id })),
      files: files.map((r) => ({ relPath: r.rel_path })),
      ...(symbolTally ? { symbolTally } : {}),
    };
  }

  /**
   * Why the materialized symbols moved, and how many rank moves the tolerance
   * held back; undefined when there was neither. Counted here, over the diff's
   * own verdict, because the held-back rows are not in the diff and there can be
   * as many of them as the collection has symbols.
   */
  private async tallySymbolDrift(): Promise<SymbolSignalDriftTally | undefined> {
    const [row] = await this.session.queryAll<Record<"absent" | "by_fan" | "by_rank" | "held_back", number | bigint>>(
      `${JUDGED_SYMBOL_SIGNALS}
       SELECT count(*) FILTER (WHERE is_absent) AS absent,
              count(*) FILTER (WHERE fan_moved) AS by_fan,
              count(*) FILTER (WHERE rank_moved AND NOT fan_moved) AS by_rank,
              count(*) FILTER (WHERE NOT fan_moved AND NOT rank_moved
                AND abs(page_rank - prev_page_rank) > ${PAGE_RANK_NOISE_FLOOR}) AS held_back
       FROM judged
       WHERE chunk_id IS NOT NULL`,
    );
    const tally: SymbolSignalDriftTally = {
      absentFromBaseline: Number(row?.absent ?? 0),
      movedByFan: Number(row?.by_fan ?? 0),
      movedByRankOnly: Number(row?.by_rank ?? 0),
      rankHeldBack: Number(row?.held_back ?? 0),
    };
    return Object.values(tally).some((count) => count > 0) ? tally : undefined;
  }

  /**
   * Record the baseline for the next run: the current signals of every row that
   * moved, and for a row that did not its PREVIOUS `page_rank`. Such a rank was
   * not written to the payload, so adopting it would let any number of moves
   * below the tolerance add up unseen; kept, they are all measured from the same
   * value until the sum exceeds it.
   *
   * Called by the
   * coordinator AFTER a successful heal, never by the finalizer: refreshing it
   * before the payload is rewritten would erase the diff a failed heal has to
   * retry, and the drift would then be invisible until the file changed again.
   *
   * Both tables are replaced inside ONE transaction. A half-refreshed baseline
   * is worse than a stale one — the symbol half would read "healed" while the
   * file half still asks to be.
   *
   * WHOLESALE on purpose, while `diffSymbolSignals` is filtered to what has a
   * point: the baseline records the unmapped rows too, so a file that LATER
   * gains points is compared against real values rather than re-entering as
   * "absent from baseline". Nothing is lost by that — the run that gives a file
   * its points is the run that CHUNKED it, so the applier has already rewritten
   * its payload and the heal receives it in `skipRelPaths`; every move AFTER
   * that is diffed normally. Filtering here instead would make the baseline
   * forget those rows and heal them once for nothing.
   */
  async refreshSymbolSignalsPrev(): Promise<void> {
    // Recreated, not `DELETE`d: a keyed table keeps every deleted generation in
    // the file (bd tea-rags-mcp-dvzdm — 1.78M stored rows for 107k live on
    // taxdome). `recreateEmptyTable` carries the reason and the DDL it keeps.
    return this.session.transaction(async () => {
      // The new rows are computed FROM the old ones, so they are set aside before
      // the table they are read from is dropped.
      await this.session.exec(
        `CREATE OR REPLACE TEMP TABLE cg_symbol_signals_next AS
         ${JUDGED_SYMBOL_SIGNALS}
         SELECT rel_path, symbol_id, fan_in, fan_out,
                CASE WHEN ${SYMBOL_MOVED} THEN page_rank ELSE prev_page_rank END AS page_rank
         FROM judged`,
      );
      await this.session.recreateEmptyTable("cg_symbol_signals_prev");
      await this.session.run(
        `INSERT INTO cg_symbol_signals_prev (rel_path, symbol_id, fan_in, fan_out, page_rank)
         SELECT rel_path, symbol_id, fan_in, fan_out, page_rank FROM cg_symbol_signals_next`,
      );
      await this.session.exec("DROP TABLE cg_symbol_signals_next");
      await this.session.recreateEmptyTable("cg_file_signals_prev");
      await this.session.run(
        `${CURRENT_FILE_SIGNALS}
         INSERT INTO cg_file_signals_prev (rel_path, fan_in, fan_out)
         SELECT rel_path, fan_in, fan_out FROM cur`,
      );
    });
  }
}
