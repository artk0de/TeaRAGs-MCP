/**
 * Durable batched `cg_symbols` node-write chain (bd tea-rags-mcp-6vfrj / G2,
 * originally Task 2 of the cross-pass eager-flush work).
 *
 * Hoists the durable node write out of the post-embedding finalize tail:
 *
 *   - Both entry points — `acceptExtraction` (cross-pass main-thread tee) and
 *     the extraction sink's `write` (incremental worker) — call {@link
 *     SymbolNodeFlushQueue.buffer}, which appends one file's
 *     `BulkSymbolUpsertEntry` to the per-collection buffer and chains a flush
 *     once the buffer reaches the cadence. Fire-and-chain, NOT awaited in the
 *     hot path.
 *   - Each chain link ends in a `.catch` that LATCHES the first failure and
 *     RESOLVES the link, so the fire-and-chain tail never rejects unhandled
 *     (Node >=22 terminates the process on an unhandled rejection — there is no
 *     `unhandledRejection` handler in this codebase).
 *   - {@link SymbolNodeFlushQueue.flushRemainder} final-flushes the remainder,
 *     awaits the whole chain, and rethrows the latched error — aborting the run
 *     cleanly without the unhandled-rejection crash window. Its two halves,
 *     {@link SymbolNodeFlushQueue.dispatchRemainder} and
 *     {@link SymbolNodeFlushQueue.settle}, are separately callable so the
 *     incremental finalize can dispatch the drain, run pass-2 against it, and
 *     settle afterwards (bd pass1-fanout).
 *
 * Order-independent: `upsertSymbolsBulk` is last-wins per relPath, so the
 * accept-order eager flush yields the same `cg_symbols` the sorted drain would.
 * The chain is single-valued (not per-collection), matching the run-global maps
 * — the provider processes one collection per instance at a time.
 */

import type {
  BulkSymbolUpsertEntry,
  EnvVariableReadFact,
  EnvVariableReadReplaceEntry,
  FieldAccessReplaceEntry,
  FieldAccessRow,
  GraphDbClient,
  IdentifierReplaceEntry,
  IdentifierRow,
  SymbolDefinition,
  TypeDeclarationReplaceEntry,
  TypeDeclarationRow,
} from "../../../../contracts/types/codegraph.js";
import type { PhysicalCollectionName } from "../../../../contracts/types/collection-identity.js";
import type { PipelinePhaseLog } from "../../../../contracts/types/pipeline-phase-log.js";
import { isDebug } from "../../../../primitives/diagnostics/index.js";

/**
 * Resolve the graph client for a collection. The queue never learns about pool
 * vs direct routing — the provider passes its own store resolver in.
 */
export type GraphDbResolver = (physicalCollectionName?: PhysicalCollectionName) => Promise<{ graphDb: GraphDbClient }>;

/**
 * One buffered file: its symbol defs and, when the caller built them, its
 * `cg_identifiers` rows (bd tea-rags-mcp-4p3sb.9), `cg_type_declarations`
 * rows (bd tea-rags-mcp-vi0wx), `cg_symbols_edges_field` rows (bd
 * tea-rags-mcp-zy6hx) and `cg_env_variable_reads` rows (bd
 * tea-rags-mcp-rgogz). `undefined` means "this caller does not write them" and
 * leaves the file's rows alone; `[]` means "the file declares nothing" and
 * clears them.
 */
interface SymbolNodeFlushEntry extends BulkSymbolUpsertEntry {
  identifiers?: IdentifierRow[];
  typeDeclarations?: TypeDeclarationRow[];
  fieldAccesses?: FieldAccessRow[];
  envVariableReads?: readonly EnvVariableReadFact[];
}

export class SymbolNodeFlushQueue {
  private readonly pending = new Map<string, SymbolNodeFlushEntry[]>();
  private readonly flushedFiles = new Map<string, Set<string>>();
  private chain: Promise<void> = Promise.resolve();
  /**
   * First eager-flush error, latched. Rethrown by {@link flushRemainder} after
   * it awaits the chain, so a mid-embedding flush failure still aborts the run
   * cleanly at the drain. Reset alongside the buffer.
   */
  private latchedError: Error | undefined = undefined;

  constructor(
    private readonly resolveStore: GraphDbResolver,
    private readonly flushFiles: number,
    /**
     * bd tea-rags-mcp-msbg7 — where the flush record goes; `undefined` ⇒ stderr.
     * A reader, not the log: the provider builds this queue in a field
     * initializer, before its `deps` parameter property is assigned.
     */
    private readonly phaseLogOf: () => PipelinePhaseLog | undefined = () => undefined,
  ) {}

  /**
   * Buffer one file's durable symbol defs — the single seam BOTH entry points
   * share. Appends to the per-collection buffer and enqueues a flush at the
   * cadence. Order-independent: `upsertSymbolsBulk` is last-wins per relPath.
   * `identifiers` rides the same entry into `replaceIdentifiersBulk`, and
   * `typeDeclarations` into `replaceTypeDeclarationsBulk`, `fieldAccesses` into
   * `replaceFieldAccessesBulk` and `envVariableReads` into
   * `replaceEnvVariableReadsBulk`, also last-wins per relPath.
   */
  buffer(
    relPath: BulkSymbolUpsertEntry["relPath"],
    defs: SymbolDefinition[],
    key: string,
    physicalCollectionName?: PhysicalCollectionName,
    identifiers?: IdentifierRow[],
    typeDeclarations?: TypeDeclarationRow[],
    fieldAccesses?: FieldAccessRow[],
    envVariableReads?: readonly EnvVariableReadFact[],
  ): void {
    const buf = this.pending.get(key) ?? [];
    buf.push({
      relPath,
      definitions: defs,
      ...(identifiers === undefined ? {} : { identifiers }),
      ...(typeDeclarations === undefined ? {} : { typeDeclarations }),
      ...(fieldAccesses === undefined ? {} : { fieldAccesses }),
      ...(envVariableReads === undefined ? {} : { envVariableReads }),
    });
    this.pending.set(key, buf);
    if (buf.length >= this.flushFiles) this.chainFlush(buf.splice(0, buf.length), key, physicalCollectionName);
  }

  /**
   * Fire-and-chain flush of whatever is buffered for this collection, WITHOUT
   * awaiting. Used per streamed batch so each batch's `cg_symbols` land durably
   * during embedding overlap: the cadence threshold alone would defer a
   * sub-threshold changeset (the common incremental case) to the finalize
   * remainder, losing the overlap the former per-file `upsertSymbols` had.
   */
  flushPending(key: string, physicalCollectionName?: PhysicalCollectionName): void {
    const batch = this.pending.get(key)?.splice(0) ?? [];
    if (batch.length > 0) this.chainFlush(batch, key, physicalCollectionName);
  }

  /**
   * Flush the per-collection remainder, await the whole flush chain, and rethrow
   * any latched eager-flush error. Every chain link resolves (errors latch
   * rather than reject the tail), so this await never trips an unhandled
   * rejection. Used wherever the drain has nothing to overlap with — the
   * cross-pass `endExtractionRun`, whose remainder sits on a DIFFERENT instance
   * from the one that runs pass-2, and the input-spill drain.
   */
  async flushRemainder(key: string, physicalCollectionName?: PhysicalCollectionName): Promise<void> {
    this.dispatchRemainder(key, physicalCollectionName);
    await this.settle();
  }

  /**
   * Hand the per-collection remainder to the chain WITHOUT waiting for it — the
   * two halves of {@link flushRemainder}, split so a caller with real work to do
   * meanwhile can do it (bd pass1-fanout).
   *
   * The chain still admits one write at a time, so a caller that dispatches here
   * and then issues its own writes to the same session never queues more than a
   * single pending node write ahead of them.
   */
  dispatchRemainder(key: string, physicalCollectionName?: PhysicalCollectionName): void {
    const remainder = this.pending.get(key)?.splice(0) ?? [];
    if (remainder.length > 0) this.chainFlush(remainder, key, physicalCollectionName);
  }

  /**
   * Await the whole flush chain and rethrow the latched error. Keyless on
   * purpose: the chain is single-valued (see the class docblock), so a settle is
   * a settle regardless of which collection dispatched into it.
   *
   * Idempotent and re-callable — the latch is not consumed, so a caller may
   * settle on the success path and again in a `finally` without the second call
   * inventing a second failure.
   */
  async settle(): Promise<void> {
    await this.chain;
    if (this.latchedError) throw this.latchedError;
  }

  /**
   * Reset the flush state at a run-reset seam. With a `key`, drops that
   * collection's buffer + flushed-set entry; without one, clears both maps (full
   * release). Always resets the chain to a resolved promise so a rejected chain
   * from an aborted run never leaks into the next run's `await`.
   */
  reset(key?: string): void {
    if (key === undefined) {
      this.pending.clear();
      this.flushedFiles.clear();
    } else {
      this.pending.delete(key);
      this.flushedFiles.delete(key);
    }
    this.chain = Promise.resolve();
    this.latchedError = undefined;
  }

  /**
   * Append a batched flush to the chain, terminating the link in a `.catch` that
   * LATCHES the first error and RESOLVES the link. Keeping every link resolved is
   * load-bearing: a bare rejected tail would be unhandled during the
   * accept→drain window and, on Node >=22 with no `unhandledRejection` handler,
   * terminate the indexer process.
   */
  private chainFlush(
    batch: SymbolNodeFlushEntry[],
    key: string,
    physicalCollectionName?: PhysicalCollectionName,
  ): void {
    this.chain = this.chain
      .then(async () => this.flushBatch(batch, key, physicalCollectionName))
      .catch((e: unknown) => {
        this.latchedError ??= e instanceof Error ? e : new Error(String(e));
      });
  }

  /**
   * One durable batched node write: `graphDb.upsertSymbolsBulk(batch)` (one
   * transaction, a row diff scoped by rel_path, last-wins per relPath), then the
   * batch's identifier rows through `replaceIdentifiersBulk` for every file
   * buffered WITH identifiers — an empty list included, so a file that lost its
   * declarations is cleared — then the type-declaration rows through
   * `replaceTypeDeclarationsBulk`, the field-access rows through
   * `replaceFieldAccessesBulk` and the env variable reads through
   * `replaceEnvVariableReadsBulk` under the same rule. Records the flushed
   * relPaths per collection (once-per-file invariant + honest cumulative count)
   * and emits a DEBUG-gated flush log.
   */
  private async flushBatch(
    batch: SymbolNodeFlushEntry[],
    key: string,
    physicalCollectionName?: PhysicalCollectionName,
  ): Promise<void> {
    if (batch.length === 0) return;
    const { graphDb } = await this.resolveStore(physicalCollectionName);
    await graphDb.upsertSymbolsBulk(batch.map(({ relPath, definitions }) => ({ relPath, definitions })));
    const identifierEntries: IdentifierReplaceEntry[] = [];
    for (const e of batch) {
      if (e.identifiers !== undefined) identifierEntries.push({ relPath: e.relPath, rows: e.identifiers });
    }
    if (identifierEntries.length > 0) await graphDb.replaceIdentifiersBulk(identifierEntries);
    const typeDeclarationEntries: TypeDeclarationReplaceEntry[] = [];
    for (const e of batch) {
      if (e.typeDeclarations !== undefined) {
        typeDeclarationEntries.push({ relPath: e.relPath, rows: e.typeDeclarations });
      }
    }
    if (typeDeclarationEntries.length > 0) await graphDb.replaceTypeDeclarationsBulk(typeDeclarationEntries);
    const fieldAccessEntries: FieldAccessReplaceEntry[] = [];
    for (const e of batch) {
      if (e.fieldAccesses !== undefined) fieldAccessEntries.push({ relPath: e.relPath, rows: e.fieldAccesses });
    }
    if (fieldAccessEntries.length > 0) await graphDb.replaceFieldAccessesBulk(fieldAccessEntries);
    const envVariableReadEntries: EnvVariableReadReplaceEntry[] = [];
    for (const e of batch) {
      if (e.envVariableReads !== undefined) {
        envVariableReadEntries.push({ relPath: e.relPath, rows: e.envVariableReads });
      }
    }
    if (envVariableReadEntries.length > 0) await graphDb.replaceEnvVariableReadsBulk(envVariableReadEntries);
    const flushed = this.flushedFiles.get(key) ?? new Set<string>();
    for (const e of batch) flushed.add(e.relPath);
    this.flushedFiles.set(key, flushed);
    if (isDebug()) {
      const record = { batch: batch.length, cumulative: flushed.size };
      const phaseLog = this.phaseLogOf();
      if (phaseLog) phaseLog.phase("CODEGRAPH_NODES_FLUSH", record);
      else console.error("[GitEnrich] PHASE: CODEGRAPH_NODES_FLUSH", record);
    }
  }
}
