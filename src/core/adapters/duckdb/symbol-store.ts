/**
 * Persistence for `cg_symbols` — the disk-backed copy of the in-memory
 * `GlobalSymbolTable` that lets a cold start or a partial reindex hydrate
 * without re-walking every file.
 *
 * Writes make a file's symbols EQUAL the walk's output, expressed as a row diff
 * inside one transaction (so a partial failure leaves either the full new set or
 * the previous one), and `chunk_id` is the one column written separately: it is
 * not part of a definition, it is backfilled once chunking has produced ids. The
 * row codec itself lives in `cg-symbols-row.ts`, shared with the hydration
 * SELECT.
 */

import type {
  BulkSymbolUpsertEntry,
  PersistedSymbolLineRanges,
  RelPath,
  SymbolChunkIdJoinEntry,
  SymbolChunkLocation,
  SymbolChunkLocationEntry,
  SymbolDefinition,
  SymbolId,
  SymbolVisibilityRow,
} from "../../contracts/types/codegraph.js";
import { lastNameSegment, qualifiedOwnerOf } from "../../primitives/ids/index.js";
import {
  CG_SYMBOLS_DEF_COLUMNS,
  CG_SYMBOLS_KEY_COLUMNS,
  CG_SYMBOLS_VALUE_COLUMNS,
  fromCgSymbolsRow,
  toCgSymbolsRow,
  type CgSymbolsRow,
} from "./cg-symbols-row.js";
import type { DuckDbGraphSession } from "./graph-session.js";
import { escapeLikeLiteral } from "./sql-binding.js";

/**
 * Paths per `IN (…)` list of {@link DuckDbSymbolStore.getSymbolLineRangesBulk}.
 * The same bound the session's batched writers use: DuckDB plans a long literal
 * list as one wide filter, and the caller's own batch (2 000 on the heal path)
 * would otherwise become a single 2 000-parameter statement.
 */
const SYMBOL_LINE_RANGE_READ_CHUNK = 200;

/** Probes per tier-2 scan of {@link DuckDbSymbolStore.findSymbolChunks} (9 parameters each). */
const SYMBOL_CHUNK_PROBE_CHUNK = 200;

/** The per-id tail predicate of the batched tier 2, against each probe row's own patterns. */
const TAIL_MATCH = `( c.symbol_id LIKE p.tail_dot ESCAPE '\\'
                     OR c.symbol_id LIKE p.tail_hash ESCAPE '\\'
                     OR c.symbol_id LIKE p.tail_colons ESCAPE '\\' )`;

/**
 * The method-edge columns naming its target, in {@link CG_SYMBOLS_KEY_COLUMNS}
 * order — so a deleted `cg_symbols` key matches the edges pointing at it.
 */
const METHOD_EDGE_TARGET_COLUMNS = ["target_rel_path", "target_symbol_id"] as const;

export class DuckDbSymbolStore {
  constructor(private readonly session: DuckDbGraphSession) {}

  async upsertSymbols(relPath: RelPath, definitions: SymbolDefinition[]): Promise<void> {
    // One file is the degenerate batch. Routing it through the bulk path keeps a
    // single write SHAPE for cg_symbols: two shapes on one table means the
    // chunk_id contract (below) holds on one of them and silently not the other.
    return this.upsertSymbolsBulk([{ relPath, definitions }]);
  }

  /**
   * Make `cg_symbols` equal the walk's output for every file the batch names,
   * in one transaction. Equivalent to calling
   * `upsertSymbols(relPath, definitions)` once per entry, in order — so a later
   * entry for the same relPath fully REPLACES an earlier one (last-wins per
   * relPath). Empty `entries` is a no-op; an entry with empty `definitions`
   * clears its file.
   */
  async upsertSymbolsBulk(entries: BulkSymbolUpsertEntry[]): Promise<void> {
    if (entries.length === 0) return;
    // A batch may legitimately carry TWO entries for the SAME relPath. The
    // contract is "== calling upsertSymbols(relPath, defs) once per entry, in
    // order", and a per-file upsert REPLACES that file's rows — so a later entry
    // for a file supersedes an earlier one rather than unioning with it.
    // Collapse by relPath keeping LAST-wins BEFORE touching the DB, so the diff
    // reconciles each distinct relPath against its final entry's definitions
    // only. Distinct relPaths never share a PK, so cross-file rows never
    // interfere.
    const lastByRelPath = new Map<RelPath, SymbolDefinition[]>();
    for (const { relPath, definitions } of entries) {
      lastByRelPath.set(relPath, definitions);
    }
    const rows: unknown[][] = [];
    for (const definitions of lastByRelPath.values()) {
      for (const def of definitions) rows.push(toCgSymbolsRow(def));
    }
    return this.session.transaction(async () => {
      // A DIFF, not a DELETE+re-INSERT of the same keys (bd tea-rags-mcp-tslvq).
      // Two reasons, and the first is a crash:
      //
      //  - DuckDB's commit path is not exception-safe for a transaction whose
      //    delete set and insert set share a key; a failed commit re-appends the
      //    deleted rows onto keys the same transaction inserted and abort()s the
      //    process from native code. `applyScopedRowDiff`'s docblock carries the
      //    mechanism and the nine daemon deaths it caused on 2026-08-17.
      //  - A recompute re-walks files whose symbols did not move, and the INSERT
      //    floor is ~16k rows/s, so it re-wrote rows it already had. The diff
      //    leaves them physically untouched. Warm drain of
      //    `scripts/spikes/node-drain-profile.ts`, 4 000 files / 100k rows, at
      //    the live cadence of 256: 21 612ms set-based DELETE against 3 345ms.
      //
      // Duplicate symbolIds within one file stay FIRST-wins — the walker can
      // legitimately emit one twice (TS get/set accessor pairs, overload
      // signatures), and the PK is identity, not occurrence count.
      //
      // `chunk_id` is outside both the key and the value columns, so an
      // unchanged row keeps the join the deferred chunk pass wrote. Retiring a
      // stale join is that pass's own job — see `updateSymbolChunkIdsBulk`.
      const removed = await this.session.applyScopedRowDiff(
        "cg_symbols",
        "rel_path",
        [...lastByRelPath.keys()],
        CG_SYMBOLS_KEY_COLUMNS,
        CG_SYMBOLS_VALUE_COLUMNS,
        rows,
      );
      // A symbol that left a still-present file takes its INCOMING method edges
      // with it (epic tea-rags-mcp-4p3sb). Edges are reconciled per SOURCE file,
      // so a caller in an unchanged file is never re-walked and would keep
      // pointing at the dead `(rel_path, symbol_id)` — served by `get_callees`
      // and fed to PageRank as a vertex. `removeFile` applies the same rule to a
      // deleted file. Only rows this diff deleted are followed, so an edge whose
      // target never had a symbol row is not touched.
      await this.session.deleteByKeyBatched("cg_symbols_edges_method", METHOD_EDGE_TARGET_COLUMNS, removed);
    });
  }

  async removeSymbolsForFile(relPath: RelPath): Promise<void> {
    // Single DELETE is atomic by itself, but still routed through the
    // write queue so it can't interleave with an in-flight BEGIN/COMMIT
    // on the shared connection.
    return this.session.serialize(async () => this.session.run("DELETE FROM cg_symbols WHERE rel_path = ?", [relPath]));
  }

  async listAllSymbols(): Promise<SymbolDefinition[]> {
    const rows = await this.session.queryAll<CgSymbolsRow>(
      `SELECT ${CG_SYMBOLS_DEF_COLUMNS.join(", ")} FROM cg_symbols`,
    );
    return rows.map(fromCgSymbolsRow);
  }

  /**
   * REPLACE one file's symbol → covering-chunk join. Naming the file is what
   * retires the joins of its symbols the fresh map no longer covers — see
   * {@link updateSymbolChunkIdsBulk}, whose contract this is the one-file case
   * of.
   */
  async updateSymbolChunkIds(relPath: RelPath, chunkIds: ReadonlyMap<SymbolId, string>): Promise<void> {
    return this.updateSymbolChunkIdsBulk([{ relPath, chunkIds }]);
  }

  /**
   * Whole-pass form of {@link updateSymbolChunkIds}. The deferred chunk pass
   * resolves the join for every file at once, so it writes it at once: one
   * transaction of chunked set-based statements instead of one transaction —
   * and, behind the daemon, one socket round-trip — per file
   * (bd tea-rags-mcp-6aytq).
   *
   * REPLACE, not merge, per file the call NAMES (bd tea-rags-mcp-tslvq): every
   * named file's chunk_id is cleared first, then the collected mapping applied.
   * That guarantee used to come from the writer above — `upsertSymbols` deleted
   * and re-inserted a file's rows, so a re-walked symbol always arrived with
   * chunk_id NULL and this pass only ever filled values in. `upsertSymbolsBulk`
   * is a row diff now and leaves an unchanged row alone, chunk_id included, so
   * the guarantee moves here, to the pass that owns the column and is the only
   * one that knows the fresh mapping. A symbol whose covering chunk moved out
   * from under it between runs still ends NULL rather than pointing at a chunk
   * that no longer contains it.
   *
   * Both halves are set-based and share the transaction, so no reader observes
   * the intermediate all-NULL state. Naming a file with an EMPTY map is
   * therefore meaningful: it says "re-derived, nothing covers it".
   *
   * A file the entries never name is untouched — an incremental pass re-derives
   * only the chunks it re-chunked, and every other file's join is still valid.
   *
   * Duplicate (relPath, symbolId) pairs are collapsed LAST-WINS here, in a map
   * keyed per file, rather than left to the statement: DuckDB does not define
   * which of two colliding VALUES rows an `UPDATE … FROM` applies. Collapsing
   * reproduces what sequential per-file calls did.
   */
  async updateSymbolChunkIdsBulk(entries: readonly SymbolChunkIdJoinEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const lastByFile = new Map<RelPath, Map<SymbolId, string>>();
    for (const { relPath, chunkIds } of entries) {
      let perFile = lastByFile.get(relPath);
      if (perFile === undefined) {
        perFile = new Map<SymbolId, string>();
        lastByFile.set(relPath, perFile);
      }
      for (const [symbolId, chunkId] of chunkIds) perFile.set(symbolId, chunkId);
    }
    const rows: [string, string, string][] = [];
    for (const [relPath, perFile] of lastByFile) {
      for (const [symbolId, chunkId] of perFile) rows.push([relPath, symbolId, chunkId]);
    }
    return this.session.transaction(async () => {
      // Clear EVERY named file before applying ANY row: the clear is scoped by
      // rel_path and the apply is keyed by (rel_path, symbol_id), so the two
      // must not interleave per chunk — a mapping row in an early chunk would
      // otherwise be wiped by a clear in a later one.
      await this.session.clearColumnByScopeValuesBatched("cg_symbols", "chunk_id", "rel_path", [...lastByFile.keys()]);
      await this.session.updateFromRows("cg_symbols", ["rel_path", "symbol_id"], ["chunk_id"], rows);
    });
  }

  /**
   * Each requested file's symbol ranges as `cg_symbols` holds them (bd
   * tea-rags-mcp-9i2ow): every RANGED row, plus the count of rows whose range is
   * NULL — written before migration 024. Those rows are counted, not dropped:
   * "rows the chunk-owner rule cannot place" and "no rows" settle differently
   * (bd tea-rags-mcp-39xca.2). A path with no row at all is absent.
   */
  async getSymbolLineRangesBulk(relPaths: readonly RelPath[]): Promise<Map<RelPath, PersistedSymbolLineRanges>> {
    const out = new Map<RelPath, PersistedSymbolLineRanges>();
    for (let i = 0; i < relPaths.length; i += SYMBOL_LINE_RANGE_READ_CHUNK) {
      const chunk = relPaths.slice(i, i + SYMBOL_LINE_RANGE_READ_CHUNK);
      const rows = await this.session.queryAll<{
        rel_path: string;
        symbol_id: string;
        start_line: number | null;
        end_line: number | null;
      }>(
        `SELECT rel_path, symbol_id, start_line, end_line FROM cg_symbols
           WHERE rel_path IN (${chunk.map(() => "?").join(", ")})`,
        [...chunk],
      );
      for (const row of rows) {
        let file = out.get(row.rel_path);
        if (file === undefined) {
          file = { ranges: [], rowsWithoutRanges: 0 };
          out.set(row.rel_path, file);
        }
        if (row.start_line === null || row.end_line === null) {
          file.rowsWithoutRanges++;
          continue;
        }
        file.ranges.push({ symbolId: row.symbol_id, startLine: Number(row.start_line), endLine: Number(row.end_line) });
      }
    }
    return out;
  }

  /**
   * Declared visibility per definition of the requested ids (bd
   * tea-rags-mcp-sqqkz). NULL stays `null` — the consumer omits it, it never
   * reads as public. Same IN-list bound as {@link getSymbolLineRangesBulk}.
   */
  async getSymbolVisibilities(symbolIds: readonly SymbolId[]): Promise<SymbolVisibilityRow[]> {
    const unique = [...new Set(symbolIds)];
    const out: SymbolVisibilityRow[] = [];
    for (let i = 0; i < unique.length; i += SYMBOL_LINE_RANGE_READ_CHUNK) {
      const chunk = unique.slice(i, i + SYMBOL_LINE_RANGE_READ_CHUNK);
      const rows = await this.session.queryAll<{ rel_path: string; symbol_id: string; visibility: string | null }>(
        `SELECT rel_path, symbol_id, visibility FROM cg_symbols
           WHERE symbol_id IN (${chunk.map(() => "?").join(", ")})`,
        [...chunk],
      );
      for (const row of rows) {
        out.push({
          relPath: row.rel_path,
          symbolId: row.symbol_id,
          visibility: (row.visibility as SymbolVisibilityRow["visibility"]) ?? null,
        });
      }
    }
    return out;
  }

  /** Suggestions for an id the graph does not hold (N6): ids defined under `shortName`. */
  async lookupSymbolIdsByShortName(shortName: string, limit: number): Promise<SymbolId[]> {
    const rows = await this.session.queryAll<{ symbol_id: string }>(
      `SELECT DISTINCT symbol_id FROM cg_symbols WHERE short_name = ? ORDER BY symbol_id LIMIT ?`,
      [shortName, limit],
    );
    return rows.map((row) => row.symbol_id);
  }

  /** A container's direct members (bd tea-rags-mcp-znzv3) — see `CodegraphSymbolFileStore#getContainerMemberSymbolIds`. */
  async getContainerMemberSymbolIds(containerSymbolId: SymbolId, limit: number): Promise<SymbolId[]> {
    const rows = await this.session.queryAll<{ symbol_id: string }>(
      `SELECT DISTINCT m.symbol_id FROM cg_symbols m
        WHERE (starts_with(m.symbol_id, ? || '#') OR starts_with(m.symbol_id, ? || '.'))
          AND NOT regexp_matches(substr(m.symbol_id, length(?) + 2), '#|\\.|::')
          AND EXISTS (SELECT 1 FROM cg_symbols c WHERE c.symbol_id = ?
                        AND (c.symbol_kind IS NULL OR c.symbol_kind IN ('class', 'module', 'interface', 'enum')))
        ORDER BY m.symbol_id LIMIT ?`,
      [containerSymbolId, containerSymbolId, containerSymbolId, containerSymbolId, limit],
    );
    return rows.map((row) => row.symbol_id);
  }

  async findSymbolChunk(symbolId: SymbolId): Promise<SymbolChunkLocation | null> {
    // Tier 1 — exact symbol_id match (the canonical fast path, indexed). One id
    // can live in several files; the key is (rel_path, symbol_id), so rel_path
    // is a total tie-break and every read picks the same file (bd tea-rags-mcp-7x8lx).
    const exact = await this.session.queryAll<{ rel_path: string; chunk_id: string | null }>(
      "SELECT rel_path, chunk_id FROM cg_symbols WHERE symbol_id = ? AND chunk_id IS NOT NULL ORDER BY rel_path LIMIT 1",
      [symbolId],
    );
    if (exact.length > 0) return { relPath: exact[0].rel_path, chunkId: exact[0].chunk_id as string };

    // Tier 2 — last-name-segment fallback. Rails DSL-defined symbols
    // (`scope`/`has_many`/`delegate`) are minted in cg_symbols under their
    // concern/module FQN (e.g. `Account::Suspensions.suspended`), but the
    // covering body chunk's payload symbolId is the parent module — so the
    // Qdrant scroll AND the exact tier above both miss a bare ("suspended") or
    // host-class ("Account.suspended") query. Resolve by the query's trailing
    // name segment so the symbol's already-joined chunk (and its edges) surface
    // via the symbol-API. Mirrors the bare-name last-segment match the Qdrant
    // SymbolSearchStrategy applies for `def` methods. See bd tea-rags-mcp-mtlhd.
    //
    // A qualified query keeps its owner: the candidate must start with that
    // owner at a segment boundary (`Account.suspended` reaches
    // `Account::Suspensions.suspended`, `Acc.suspended` does not). The tail
    // alone would answer a nonexistent `Guest::FooController#update` with any
    // other class's `#update`, silently. See bd tea-rags-mcp-ll0s8.
    const tail = lastNameSegment(symbolId);
    if (tail.length === 0) return null;
    const likeTail = escapeLikeLiteral(tail);
    // The SQL rendering of `isUnderOwner` (primitives/ids): owner `::`, `.` or `#`.
    const owner = qualifiedOwnerOf(symbolId);
    const tailMatch = `( symbol_id LIKE ? ESCAPE '\\'
              OR symbol_id LIKE ? ESCAPE '\\'
              OR symbol_id LIKE ? ESCAPE '\\' )`;
    const tailParams = [`%.${likeTail}`, `%#${likeTail}`, `%::${likeTail}`];
    let candidateMatch: string;
    let candidateParams: string[];
    if (owner.length === 0) {
      candidateMatch = `( symbol_id = ? OR ${tailMatch} )`;
      candidateParams = [tail, ...tailParams];
    } else {
      const likeOwner = escapeLikeLiteral(owner);
      candidateMatch = `( symbol_id LIKE ? ESCAPE '\\'
              OR symbol_id LIKE ? ESCAPE '\\'
              OR symbol_id LIKE ? ESCAPE '\\' )
           AND ${tailMatch}`;
      candidateParams = [`${likeOwner}::%`, `${likeOwner}.%`, `${likeOwner}#%`, ...tailParams];
    }
    const bySegment = await this.session.queryAll<{ rel_path: string; chunk_id: string | null }>(
      `SELECT rel_path, chunk_id FROM cg_symbols
         WHERE chunk_id IS NOT NULL
           AND ${candidateMatch}
         ORDER BY symbol_id, rel_path
         LIMIT 1`,
      candidateParams,
    );
    if (bySegment.length === 0) return null;
    return { relPath: bySegment[0].rel_path, chunkId: bySegment[0].chunk_id as string };
  }

  /**
   * {@link findSymbolChunk} for many ids (bd tea-rags-mcp-4qdj0). The per-id
   * tier 2 is three leading-`%` LIKE scans over every `cg_symbols` row — a
   * find_symbol batch paid one per miss, serialised on the daemon. Here tier 1
   * is one `IN` read and tier 2 ONE scan: each row's trailing name run (after
   * its last `#`, `.` or `:`) hash-joins the probes' tails, and the per-id
   * LIKE predicates — the owner prefix of bd tea-rags-mcp-ll0s8 included —
   * run on that join with each probe's own patterns, ranked by symbol_id then
   * rel_path as the per-id `ORDER BY symbol_id, rel_path LIMIT 1` ranks.
   *
   * The join key is a superset of the LIKE matches only for a tail without
   * `:` (`lastNameSegment` never leaves `#` or `.`); such a tail, rare, takes
   * the per-id read.
   */
  async findSymbolChunks(symbolIds: readonly SymbolId[]): Promise<SymbolChunkLocationEntry[]> {
    const unique = [...new Set(symbolIds)];
    const found = new Map<SymbolId, SymbolChunkLocation | null>();
    for (let i = 0; i < unique.length; i += SYMBOL_LINE_RANGE_READ_CHUNK) {
      const chunk = unique.slice(i, i + SYMBOL_LINE_RANGE_READ_CHUNK);
      const exact = await this.session.queryAll<{ symbol_id: string; rel_path: string; chunk_id: string }>(
        `SELECT symbol_id, rel_path, chunk_id FROM cg_symbols
           WHERE chunk_id IS NOT NULL AND symbol_id IN (${chunk.map(() => "?").join(", ")})
           ORDER BY symbol_id, rel_path`,
        [...chunk],
      );
      for (const row of exact) {
        if (!found.has(row.symbol_id)) found.set(row.symbol_id, { relPath: row.rel_path, chunkId: row.chunk_id });
      }
    }

    const probes: SymbolId[] = [];
    for (const symbolId of unique) {
      if (found.has(symbolId)) continue;
      const tail = lastNameSegment(symbolId);
      if (tail.length === 0) found.set(symbolId, null);
      else if (tail.includes(":")) found.set(symbolId, await this.findSymbolChunk(symbolId));
      else probes.push(symbolId);
    }
    for (let i = 0; i < probes.length; i += SYMBOL_CHUNK_PROBE_CHUNK) {
      const chunk = probes.slice(i, i + SYMBOL_CHUNK_PROBE_CHUNK);
      const rows = await this.session.queryAll<{ probe_id: string; rel_path: string; chunk_id: string }>(
        `WITH probe(probe_id, tail, owner, tail_dot, tail_hash, tail_colons, owner_colons, owner_dot, owner_hash) AS (
           VALUES ${chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}
         ),
         candidate AS (
           SELECT symbol_id, rel_path, chunk_id, regexp_extract(symbol_id, '[^#.:]*$') AS tail
             FROM cg_symbols
             WHERE chunk_id IS NOT NULL
         ),
         ranked AS (
           SELECT p.probe_id, c.rel_path, c.chunk_id,
                  row_number() OVER (PARTITION BY p.probe_id ORDER BY c.symbol_id, c.rel_path) AS rank
             FROM candidate c
             JOIN probe p ON c.tail = p.tail
             WHERE ( p.owner = '' AND ( c.symbol_id = p.tail OR ${TAIL_MATCH} ) )
                OR ( p.owner <> ''
                     AND ( c.symbol_id LIKE p.owner_colons ESCAPE '\\'
                           OR c.symbol_id LIKE p.owner_dot ESCAPE '\\'
                           OR c.symbol_id LIKE p.owner_hash ESCAPE '\\' )
                     AND ${TAIL_MATCH} )
         )
         SELECT probe_id, rel_path, chunk_id FROM ranked WHERE rank = 1`,
        chunk.flatMap((symbolId) => tailProbeParams(symbolId)),
      );
      for (const row of rows) found.set(row.probe_id, { relPath: row.rel_path, chunkId: row.chunk_id });
    }
    return unique.map((symbolId) => ({ symbolId, location: found.get(symbolId) ?? null }));
  }
}

/**
 * One probe row of the batched tier 2: the tail, the owner, the three tail
 * LIKE patterns and the three owner-prefix patterns `findSymbolChunk` binds
 * for the same id (an unowned id binds no owner pattern — never matched).
 */
function tailProbeParams(symbolId: SymbolId): string[] {
  const tail = lastNameSegment(symbolId);
  const likeTail = escapeLikeLiteral(tail);
  const owner = qualifiedOwnerOf(symbolId);
  const likeOwner = escapeLikeLiteral(owner);
  const ownerPatterns = owner.length === 0 ? ["", "", ""] : [`${likeOwner}::%`, `${likeOwner}.%`, `${likeOwner}#%`];
  return [symbolId, tail, owner, `%.${likeTail}`, `%#${likeTail}`, `%::${likeTail}`, ...ownerPatterns];
}
