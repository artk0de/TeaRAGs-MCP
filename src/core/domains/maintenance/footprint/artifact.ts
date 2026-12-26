import type { ResolvedCollection } from "../../../contracts/types/footprint.js";

// The resolved-collection vocabulary lives on the contracts footprint seam —
// footprint consumers name it from there; re-exported here for the domain's own surface.
export type { ResolvedCollection } from "../../../contracts/types/footprint.js";

export type ArtifactId =
  | "qdrant"
  | "codegraph"
  | "snapshot"
  | "stats"
  | "quarantine"
  | "skipped-files"
  | "indexing-lock"
  | "residual-verdicts"
  | "recipe-misses";

/**
 * Which half of {@link ResolvedCollection} an artifact keys on — the choice the
 * footprint navigator calls "fixed and deliberate", stated as a declaration
 * instead of a convention.
 *
 * - `physical` — addressed by the versioned `_vN` name, so the artifact exists
 *   once PER GENERATION (Qdrant points, the codegraph DuckDB file).
 * - `logical` — addressed by the stable alias, so exactly one exists for the
 *   whole collection and it survives a version bump (snapshot, stats,
 *   quarantine).
 *
 * A full-footprint purge has to sweep every generation of the `physical` ones
 * while tearing the `logical` ones down once; without this field the caller
 * would have to re-encode the split by artifact id, which is precisely how the
 * shadow-DuckDB defect (bd 6goqa) diverged in the first place.
 */
export type ArtifactAddressing = "physical" | "logical";

export interface FootprintContext {
  source: ResolvedCollection;
  target: ResolvedCollection;
  /**
   * Payload merged onto the TARGET's indexing marker point by the Qdrant clone,
   * after the recover and BEFORE the alias makes the target addressable by its
   * logical name (bd tea-rags-mcp-k8gac). The first-index worktree seed passes
   * the debt its collection will owe (`worktreeSeedPending`), so no instant
   * exists at which a run can see the clone without it. Rolled back with the
   * collection like everything else the Qdrant artifact wrote. Omitted → the
   * clone carries the source's marker unchanged (`WorktreeProvisioner#create`).
   */
  targetIndexingMarkerPatch?: Readonly<Record<string, unknown>>;
  /**
   * Snapshot-dir entry names the caller already listed for the TARGET's logical
   * name. A batch sweep passes them so a file-pattern teardown does not rescan a
   * directory of ~10^5 entries once per collection; omitted → the artifact lists.
   */
  knownStoreEntries?: readonly string[];
}

export interface CollectionArtifact {
  readonly id: ArtifactId;
  /** Whether this artifact keys on `physicalName` (per generation) or `logicalName` (per alias). */
  readonly addressing: ArtifactAddressing;
  clone: (ctx: FootprintContext) => Promise<void>;
  /**
   * Best-effort teardown of the TARGET artifact (used for create-saga rollback
   * and worktree removal). The orchestrator wraps each call, so an implementation
   * MAY throw; the caller treats a throw as a non-fatal skip. Multi-step removes
   * should still attempt every step internally (swallow per-step) so a single
   * failed step does not abandon the rest of that artifact's cleanup.
   */
  remove: (ctx: FootprintContext) => Promise<void>;
}
