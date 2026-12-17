/**
 * Cross-layer well-known identifiers.
 *
 * Payload-level constants every layer agrees on. They live in `contracts`
 * because `infra`, `adapters`, the domain modules and `api` all address the
 * same stored points by them — a constant owned by one domain would force the
 * others to import upward or sideways to name a point they legitimately read.
 */

/** Point id of the per-collection indexing-metadata marker. */
export const INDEXING_METADATA_ID = "__indexing_metadata__";

/**
 * Text whose embedding fingerprints the model's WEIGHTS rather than its name.
 * Stored in the marker on first sight and re-embedded on every later guard
 * check: a model republished under the same tag (`:latest`) keeps its name but
 * moves its vectors, and the name comparison alone cannot see that.
 *
 * The value is code-shaped on purpose — this index embeds source, so the canary
 * should sit in the same region of the space as the corpus it guards. Changing
 * it invalidates every stored canary (the guard rewrites mismatched text rather
 * than reporting drift), so treat it as frozen.
 */
export const EMBEDDING_CANARY_TEXT = "tea-rags embedding canary: resolve(callSite) -> SymbolResolutionOutcome";

/**
 * Cosine below which the re-embedded canary counts as a different model.
 *
 * Provisional. The same model served by two ollama endpoints is expected to
 * agree to within floating-point noise, but that has NOT been measured yet —
 * the cross-endpoint check (primary vs `EMBEDDING_FALLBACK_URL`) is the
 * user-gated step of task C4. If the measured cross-endpoint cosine lands below
 * this, lower the constant to that value minus 0.001 and record the measurement
 * here.
 */
export const EMBEDDING_CANARY_MIN_COSINE = 0.999;

/**
 * Default total time (ms) the enrichment completion waits for Qdrant to apply
 * its queued payload writes before deciding a terminal marker
 * (`QDRANT_TUNE_WRITE_BARRIER_BUDGET_MS`, bd tea-rags-mcp-yf4je).
 *
 * Qdrant ends one `wait: true` request after its own ~60 s with a successful
 * `wait_timeout` answer, so the barrier is repeated round by round until
 * `completed`; this budget bounds the rounds. Ten minutes: the slow taxdome
 * recomputes drained past one 60 s round under load 15-100, and a run that
 * spends the whole budget is reported `degraded` (reason `barrier-timeout`)
 * rather than judged from a scan behind an undrained queue.
 */
export const DEFAULT_PAYLOAD_WRITE_BARRIER_BUDGET_MS = 600_000;

/**
 * Suffix of the snapshot-dir entry that holds an unfinished first index's
 * resume checkpoints: `<snapshots>/<alias><suffix>/<physical>/`. Ingest writes
 * and discards it, the footprint purge removes it with the collection, and the
 * footprint census attributes it to `<alias>` — three layers naming one entry.
 */
export const FIRST_INDEX_RESUME_DIR_SUFFIX = ".resume";

/**
 * Suffix of a code collection's Rails migration-scope companion:
 * `<logical><suffix>` is its own aliased Qdrant collection with its own
 * snapshot (bd nplgm). Ingest names it (`migrationCollectionName`), the
 * footprint purge removes it with its owner, and the footprint census counts it
 * as part of a live owner's footprint (bd 2ji26) — three layers naming one
 * collection.
 */
export const MIGRATION_COLLECTION_SUFFIX = "_migrations";
