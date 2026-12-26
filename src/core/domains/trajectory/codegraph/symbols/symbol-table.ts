/**
 * In-memory implementation of the `GlobalSymbolTable` contract.
 *
 * Used by `TSCallResolver` (slice 1 T6) to look up call targets across
 * files, and populated by `CodegraphEnrichmentProvider` (T7) from
 * `FileExtraction.chunks[].symbolId`.
 *
 * Indexing strategy: three coupled maps so both lookups (`lookup` by
 * fully-qualified name, `lookupByShortName`) are O(1), and removal
 * (`removeFile`) is cheap (delete one per-file entry, then remove its
 * definitions from the two reverse indexes).
 *
 * No synchronisation primitives: the codegraph provider buffers
 * extractions in a single async chain (`asExtractionSink().write` ->
 * `finish`), so callers run sequentially on one event-loop turn at a
 * time. Slice 2 may add fine-grained locking if a chunked-flush variant
 * lands.
 */

import type {
  GlobalSymbolTable,
  RelPath,
  SymbolDefinition,
  SymbolDefinitionKind,
  SymbolLookupOptions,
} from "../../../../contracts/types/codegraph.js";

export class InMemoryGlobalSymbolTable implements GlobalSymbolTable {
  /** fqName -> definitions across files (multiple = monkey-patched module). */
  private readonly byFq = new Map<string, SymbolDefinition[]>();
  /** shortName -> definitions across files. */
  private readonly byShort = new Map<string, SymbolDefinition[]>();
  /**
   * relPath -> definitions, for cheap removal on re-upsert.
   *
   * Also the table's FILE MEMBERSHIP set (bd tea-rags-mcp-o7ifx): a file that
   * declares nothing gets an entry holding an empty array rather than none at
   * all, so `hasFile` can answer "in this project" instead of "declares
   * something". `size()` counts the arrays' elements, so those entries add zero to it.
   */
  private readonly byFile = new Map<RelPath, SymbolDefinition[]>();
  /**
   * Running total of the definitions held in `byFile`, so `size()` is O(1).
   * The run-scoped ancestor-linearizer cache stamps every entry with it on
   * every lookup, which made an O(files) sum a per-call cost. `byFile` is
   * mutated in exactly `upsertFile` and `removeFile`; each keeps this in step.
   * Schema columns are not in `byFile`, so they are not counted.
   */
  private definitionCount = 0;
  /**
   * shortName -> SCHEMA-SYNTHESIZED column accessors (bd tea-rags-mcp-8l5fo).
   *
   * A separate index, not a flag inside `byShort`, because the exclusion has to
   * be structural: `lookup`, `size`, `shortNameDefCounts` and the DEFAULT
   * `lookupByShortName` are then byte-identical to a run with no schema, so no
   * global short-name fan-out and no ambiguity aggregate can ever see a column
   * that 300 models "define". Only a caller passing
   * `{ includeSchemaColumns: true }` — the typed-receiver / MRO paths, already
   * narrowed to one class — reaches it.
   *
   * Run-scoped: rebuilt wholesale by `setSchemaColumns` at each pass-1→pass-2
   * barrier, so per-file `upsertFile` / `removeFile` deliberately leave it alone.
   */
  private schemaColumnsByShort = new Map<string, SymbolDefinition[]>();
  /**
   * Ancestor directory -> number of files under it that hold definitions.
   *
   * Refcounted rather than a Set because `removeFile` is a per-file operation
   * on a directory many files share — a Set would delete `netbox/dcim` the
   * first time any file under it went away. Every ancestor prefix of a file
   * gets one count, so a corpus of 1,300 files at depth 5 holds a few thousand
   * entries: bounded by (files x depth), and no filesystem access at any point.
   */
  private readonly dirRefCounts = new Map<string, number>();

  /**
   * Final directory segments -> file refcounts, dashes normalized to
   * underscores. A crate directory is usually named after the crate
   * (`components/script_bindings` holds `script_bindings`), and Rust crate
   * names underscore what their directories dash (`grep-searcher` vs
   * `grep_searcher`), so the query side normalizes and this index stores the
   * normalized segment — one entry per ancestor directory per file, the same
   * bound as {@link dirRefCounts}.
   */
  private readonly dirNameRefCounts = new Map<string, number>();

  upsertFile(relPath: RelPath, definitions: SymbolDefinition[]): void {
    this.removeFile(relPath);
    // An empty list still RECORDS the file. Returning early here is what made
    // an empty `__init__.py` — netbox has 70, plus 39 that only re-export —
    // read as a directory the project does not own (bd tea-rags-mcp-o7ifx).
    // The two loops below are no-ops for it, so nothing else changes.
    this.byFile.set(relPath, definitions.slice());
    this.definitionCount += definitions.length;
    for (const dir of ancestorDirs(relPath)) {
      this.dirRefCounts.set(dir, (this.dirRefCounts.get(dir) ?? 0) + 1);
      const segment = dirSegmentName(dir);
      this.dirNameRefCounts.set(segment, (this.dirNameRefCounts.get(segment) ?? 0) + 1);
    }
    for (const def of definitions) {
      pushTo(this.byFq, def.fqName, def);
      pushTo(this.byShort, def.shortName, def);
    }
  }

  removeFile(relPath: RelPath): void {
    const existing = this.byFile.get(relPath);
    if (!existing) return;
    this.byFile.delete(relPath);
    this.definitionCount -= existing.length;
    for (const dir of ancestorDirs(relPath)) {
      const next = (this.dirRefCounts.get(dir) ?? 0) - 1;
      if (next <= 0) this.dirRefCounts.delete(dir);
      else this.dirRefCounts.set(dir, next);
      const segment = dirSegmentName(dir);
      const nextSegment = (this.dirNameRefCounts.get(segment) ?? 0) - 1;
      if (nextSegment <= 0) this.dirNameRefCounts.delete(segment);
      else this.dirNameRefCounts.set(segment, nextSegment);
    }
    for (const def of existing) {
      removeFrom(this.byFq, def.fqName, def);
      removeFrom(this.byShort, def.shortName, def);
    }
  }

  hasFile(relPath: RelPath): boolean {
    return this.byFile.has(relPath);
  }

  hasDirNamed(dirName: string): boolean {
    return this.dirNameRefCounts.has(dirName.replace(/-/g, "_"));
  }

  /**
   * Every file the table holds, insertion-ordered because `Map` is. Callers
   * that need a deterministic answer must impose their own order — the
   * insertion order is walk order, and walk order is not stable across runs.
   */
  listFiles(): Iterable<RelPath> {
    return this.byFile.keys();
  }

  hasDefinitionsIn(relPath: RelPath): boolean {
    return (this.byFile.get(relPath)?.length ?? 0) > 0;
  }

  hasFilesUnder(dirRelPath: string): boolean {
    const normalized = dirRelPath.endsWith("/") ? dirRelPath.slice(0, -1) : dirRelPath;
    if (normalized === "") return this.byFile.size > 0;
    return this.dirRefCounts.has(normalized);
  }

  lookup(fqName: string, options?: Pick<SymbolLookupOptions, "kinds">): SymbolDefinition[] {
    return ofKinds(this.byFq.get(fqName), options?.kinds);
  }

  lookupByShortName(name: string, options?: SymbolLookupOptions): SymbolDefinition[] {
    const declared = ofKinds(this.byShort.get(name), options?.kinds);
    if (options?.includeSchemaColumns !== true) return declared;
    // Declared definitions stay FIRST: a real `def name` shadows the AR-generated
    // attribute method in Ruby, and callers that pick a single candidate rely on
    // the declared-before-synthesized order.
    const columns = this.schemaColumnsByShort.get(name);
    return columns === undefined ? declared : [...declared, ...ofKinds(columns, options.kinds)];
  }

  setSchemaColumns(definitions: SymbolDefinition[]): void {
    const next = new Map<string, SymbolDefinition[]>();
    for (const def of definitions) pushTo(next, def.shortName, def);
    this.schemaColumnsByShort = next;
  }

  size(): number {
    return this.definitionCount;
  }

  /**
   * Counted under the caller's kinds (bd tea-rags-mcp-jqvbn) — see the
   * contract. A name none of whose definitions is of those kinds is left out,
   * rather than counted as zero, so the distribution's population is the set of
   * names a call of that language can resolve to.
   */
  shortNameDefCounts(kinds?: ReadonlySet<SymbolDefinitionKind>): ReadonlyMap<string, number> {
    const counts = new Map<string, number>();
    for (const [name, defs] of this.byShort) {
      let n = 0;
      for (const def of defs) if (isOfKinds(def, kinds)) n++;
      if (n > 0) counts.set(name, n);
    }
    return counts;
  }

  /**
   * Bulk-load definitions, typically from `GraphDbClient.listAllSymbols`
   * on cold start. Groups by `relPath` and calls `upsertFile` once per
   * file so the existing identity-chain invariants in `byFq`/`byShort`
   * are preserved. Definitions for a file already in memory get
   * overwritten (this is the same semantics as `upsertFile` which
   * removes existing entries first).
   */
  hydrate(definitions: SymbolDefinition[]): void {
    if (definitions.length === 0) return;
    const grouped = new Map<RelPath, SymbolDefinition[]>();
    for (const def of definitions) {
      const arr = grouped.get(def.relPath);
      if (arr) arr.push(def);
      else grouped.set(def.relPath, [def]);
    }
    for (const [relPath, defs] of grouped) {
      this.upsertFile(relPath, defs);
    }
  }

  /**
   * Register files the graph knows about that carry no definition, typically
   * `cg_symbols_files.rel_path` on cold start (bd tea-rags-mcp-o7ifx).
   *
   * `hydrate` reads the SYMBOL store, so it can only rebuild files that own at
   * least one row there; an incremental run would otherwise start with every
   * empty package marker missing and re-derive them only for the files it
   * happens to re-walk. A path already in the table keeps its definitions —
   * this never clears one.
   */
  hydrateFiles(relPaths: readonly RelPath[]): void {
    for (const relPath of relPaths) {
      if (this.byFile.has(relPath)) continue;
      this.upsertFile(relPath, []);
    }
  }
}

/**
 * Does `def` answer a lookup restricted to `kinds`? No restriction answers
 * every definition; a definition with no recorded kind (a row written before
 * migration 035, an untagged chunk) answers every restriction, so it keeps
 * resolving exactly as it did before kinds existed.
 */
function isOfKinds(def: SymbolDefinition, kinds: ReadonlySet<SymbolDefinitionKind> | undefined): boolean {
  return kinds === undefined || def.symbolKind === undefined || kinds.has(def.symbolKind);
}

/**
 * A copy of `defs` narrowed to {@link isOfKinds} — the copy the lookups have
 * always returned, so a caller mutating its answer never reaches the index.
 */
function ofKinds(
  defs: readonly SymbolDefinition[] | undefined,
  kinds: ReadonlySet<SymbolDefinitionKind> | undefined,
): SymbolDefinition[] {
  if (defs === undefined) return [];
  if (kinds === undefined) return defs.slice();
  return defs.filter((def) => isOfKinds(def, kinds));
}

/** Every ancestor directory of a repo-relative path, shallowest first. */
function ancestorDirs(relPath: RelPath): string[] {
  const segments = relPath.split("/");
  const dirs: string[] = [];
  for (let i = 1; i < segments.length; i++) dirs.push(segments.slice(0, i).join("/"));
  return dirs;
}

/** The final segment of a directory path, dashes normalized to underscores. */
function dirSegmentName(dir: string): string {
  const last = dir.split("/").at(-1) ?? dir;
  return last.replace(/-/g, "_");
}

function pushTo(map: Map<string, SymbolDefinition[]>, key: string, def: SymbolDefinition): void {
  const arr = map.get(key);
  if (arr) arr.push(def);
  else map.set(key, [def]);
}

function removeFrom(map: Map<string, SymbolDefinition[]>, key: string, def: SymbolDefinition): void {
  const arr = map.get(key);
  if (!arr) return;
  // Identity-first match (same object) falls back to a structural match on
  // (relPath, symbolId) — sufficient because upsertFile carries the source
  // file's definitions over to both reverse indexes by reference, and
  // removeFile walks that same identity chain.
  const filtered = arr.filter((d) => d !== def && !(d.relPath === def.relPath && d.symbolId === def.symbolId));
  if (filtered.length === 0) map.delete(key);
  else map.set(key, filtered);
}
