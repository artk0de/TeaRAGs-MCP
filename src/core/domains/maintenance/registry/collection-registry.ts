import { unwatchFile, watch, watchFile, type Stats } from "node:fs";
import { join } from "node:path";

import type { LanguageCodeVersions } from "../../../contracts/types/language.js";
import {
  embeddingThroughputOptimumKey,
  type AutoUpdateRunRecord,
  type CollectionEntry,
  type EmbeddingProducerStarvation,
  type EmbeddingThroughputOptimum,
  type EmbeddingThroughputOptimumWrite,
  type ProjectGroupLookup,
  type RecordEntryInput,
  type RegistryAutoUpdateConfig,
  type RegistryFileV1,
} from "../../../contracts/types/registry.js";
import { isChildEntry } from "./child-entry.js";
import {
  formatRegistryCodegraphKeptOff,
  migrateRegistryCodegraphDefault,
  type CodegraphDataProbe,
  type RegistryCodegraphKeptOff,
} from "./codegraph-default-migration.js";
import { PROJECT_NAME_RE } from "./constants.js";
import { liftEmbeddingThroughputOptima, type EmbeddingThroughputOptimaSection } from "./embedding-throughput-optima.js";
import {
  formatRegistryEnvPinDrops,
  isRegistryEnvPinMigrationDue,
  migrateRegistryEnvPins,
  type RegistryEnvCodeDefaultsProvider,
  type RegistryEnvPinDrop,
} from "./env-pin-migration.js";
import { RegistryConcurrencyError, RegistryNameConflictError, RegistryWriteError } from "./errors.js";
import { readProjectGroupsSection, type ProjectGroupsSection, type ProjectGroupWrite } from "./project-groups.js";
import { flushWithCAS, loadRegistryFile, migrateRegistryFileWithCAS, REGISTRY_FILE_NAME } from "./registry-file.js";

/** The slice of `fs.FSWatcher` the registry's data-directory watch uses. */
export interface RegistryDirWatchHandle {
  on: (event: "error", listener: (error: NodeJS.ErrnoException) => void) => unknown;
  close: () => void;
}

/** Starts a directory watch; `filename` is the changed entry's name, or null when the platform omits it. */
export type RegistryDirWatch = (dir: string, listener: (filename: string | null) => void) => RegistryDirWatchHandle;

/** Stat-polling period once the directory watch is unavailable (EMFILE, ENOSPC, sandbox denial). */
const REGISTRY_POLL_INTERVAL_MS = 2_000;

const defaultRegistryDirWatch: RegistryDirWatch = (dir, listener) =>
  watch(dir, { persistent: false }, (_eventType, filename) => {
    listener(filename === null ? null : String(filename));
  });

function snapshotEntries(map: ReadonlyMap<string, CollectionEntry>): Map<string, CollectionEntry> {
  const snapshot = new Map<string, CollectionEntry>();
  for (const [k, v] of map) snapshot.set(k, structuredClone(v));
  return snapshot;
}

/** The declared sub-collection fields `record()` keeps when the caller omits them (bd tea-rags-mcp-fl2q.2). */
const STICKY_CHILD_FIELDS = ["parent", "childName", "scope", "description", "collectionType"] as const;

function stickyChildFields(entry: RecordEntryInput, existing: CollectionEntry | undefined): Partial<CollectionEntry> {
  if (existing === undefined) return {};
  const kept: Partial<CollectionEntry> = {};
  for (const field of STICKY_CHILD_FIELDS) {
    if (entry[field] === undefined && existing[field] !== undefined) Object.assign(kept, { [field]: existing[field] });
  }
  return kept;
}

export interface CollectionRegistryOptions {
  /**
   * The current code defaults of the registry env snapshot, injected by the
   * composition root (bootstrap owns config parsing). When given, the first load
   * runs the one-time env-pin migration if the file on disk predates it
   * (`migrateRegistryEnvPins`, bd tea-rags-mcp-h4l6k). Without it the registry
   * loads the file as-is and leaves the migration to the next instance that has
   * it — never marking it done.
   */
  envCodeDefaults?: RegistryEnvCodeDefaultsProvider;
  /**
   * Evidence for the one-time codegraph-default migration
   * (`migrateRegistryCodegraphDefault`): whether a collection holds codegraph
   * data. It runs only after the env-pin migration, so it needs
   * `envCodeDefaults` too; without the probe the step is left to the next open.
   */
  codegraphDataProbe?: CodegraphDataProbe;
  /** Test seam for the data-directory watch `startWatching` opens; defaults to `fs.watch`. */
  registryDirWatch?: RegistryDirWatch;
  /** Polling period of the fallback `startWatching` degrades to; defaults to 2 s. */
  registryPollIntervalMs?: number;
}

export class CollectionRegistry implements ProjectGroupLookup {
  private cache: Map<string, CollectionEntry> | null = null;
  /**
   * The entries exactly as this instance last synced them with disk — at load
   * and after every successful flush. The flush diffs `cache` against it so it
   * writes back only the fields THIS instance changed, leaving everything
   * another process wrote in the meantime alone. Null whenever `cache` is.
   */
  private loadedSnapshot: Map<string, CollectionEntry> | null = null;
  /**
   * The registry-level embedding throughput optima section as last synced
   * with disk, legacy per-entry records already lifted into it (bd
   * tea-rags-mcp-auoxk). Null whenever `cache` is.
   */
  private throughputOptima: EmbeddingThroughputOptimaSection | null = null;
  /** The registry-level project groups section as last synced with disk (bd tea-rags-mcp-a9b3). Null whenever `cache` is. */
  private projectGroups: ProjectGroupsSection | null = null;
  private readonly tombstones = new Set<string>();
  private watcher: RegistryDirWatchHandle | null = null;
  private pollListener: ((curr: Stats, prev: Stats) => void) | null = null;
  private stopHandle: (() => void) | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly options: CollectionRegistryOptions = {},
  ) {}

  private ensureLoaded(): Map<string, CollectionEntry> {
    if (this.cache !== null) return this.cache;
    try {
      const file = this.loadMigrated();
      const map = new Map<string, CollectionEntry>();
      if (file !== null) {
        for (const [k, v] of Object.entries(file.collections)) map.set(k, v);
      }
      this.cache = map;
      this.loadedSnapshot = snapshotEntries(map);
      this.throughputOptima = liftEmbeddingThroughputOptima(file?.embeddingThroughputOptima, file?.collections ?? {});
      this.projectGroups = readProjectGroupsSection(file?.groups);
      return map;
    } catch (err) {
      process.stderr.write(`[tea-rags] registry corrupt, starting empty: ${(err as Error).message}\n`);
      this.cache = new Map();
      this.loadedSnapshot = new Map();
      this.throughputOptima = {};
      this.projectGroups = {};
      return this.cache;
    }
  }

  /**
   * Load the registry file, first running the one-time env-pin migration on it
   * when defaults were injected and the file predates it. A migration that
   * cannot be written (contention, I/O) is reported and skipped: the file loads
   * unmigrated and the next open retries.
   */
  private loadMigrated(): RegistryFileV1 | null {
    const provider = this.options.envCodeDefaults;
    if (provider === undefined) return loadRegistryFile(this.dataDir);
    try {
      const { file, applied } = migrateRegistryFileWithCAS(this.dataDir, (disk) =>
        this.migrateDataRevisions(disk, provider),
      );
      if (applied !== null) {
        process.stderr.write(formatRegistryEnvPinDrops(applied.droppedPins));
        process.stderr.write(formatRegistryCodegraphKeptOff(applied.codegraphKeptOff));
      }
      return file;
    } catch (err) {
      if (!(err instanceof RegistryConcurrencyError) && !(err instanceof RegistryWriteError)) throw err;
      process.stderr.write(`[tea-rags] registry env migration deferred: ${err.message}\n`);
      return loadRegistryFile(this.dataDir);
    }
  }

  /**
   * Every due data migration, in revision order: each step runs only on the
   * revision the previous one leaves, so a step whose input is missing stops
   * the chain instead of being skipped past. Null when nothing ran.
   */
  private migrateDataRevisions(
    disk: RegistryFileV1,
    envCodeDefaults: RegistryEnvCodeDefaultsProvider,
  ): { file: RegistryFileV1; droppedPins: RegistryEnvPinDrop[]; codegraphKeptOff: RegistryCodegraphKeptOff[] } | null {
    let file = disk;
    let droppedPins: RegistryEnvPinDrop[] = [];
    let codegraphKeptOff: RegistryCodegraphKeptOff[] = [];
    if (isRegistryEnvPinMigrationDue(file)) {
      const pins = migrateRegistryEnvPins(file, envCodeDefaults());
      if (pins !== null) ({ file, droppedPins } = pins);
    }
    const probe = this.options.codegraphDataProbe;
    const codegraph = probe ? migrateRegistryCodegraphDefault(file, this.dataDir, probe) : null;
    if (codegraph !== null) ({ file, keptOff: codegraphKeptOff } = codegraph);
    return file === disk ? null : { file, droppedPins, codegraphKeptOff };
  }

  private flush(
    optimumWrites: readonly EmbeddingThroughputOptimumWrite[] = [],
    groupWrites: readonly ProjectGroupWrite[] = [],
  ): void {
    const map = this.ensureLoaded();
    const written = flushWithCAS(
      this.dataDir,
      map,
      this.tombstones,
      this.loadedSnapshot ?? undefined,
      optimumWrites,
      groupWrites,
    );
    this.throughputOptima = { ...written.embeddingThroughputOptima };
    this.projectGroups = readProjectGroupsSection(written.groups);
    // Adopt what actually landed for the entries we hold: fields disk won stay
    // won, so the NEXT flush does not re-report them as our local change. The
    // adopted entries are collected first and applied after the iteration ends,
    // so nothing is written to `map` while it is being walked.
    const adopted = new Map<string, CollectionEntry>();
    for (const [k, entry] of map) adopted.set(k, written.collections[k] ?? entry);
    const snapshot = new Map<string, CollectionEntry>();
    for (const [k, entry] of adopted) {
      map.set(k, entry);
      snapshot.set(k, structuredClone(entry));
    }
    this.loadedSnapshot = snapshot;
  }

  record(entry: RecordEntryInput): void {
    if (typeof entry.collectionName !== "string" || entry.collectionName.trim().length === 0) {
      throw new Error(`Invalid collectionName: ${JSON.stringify(entry.collectionName)}`);
    }
    if (typeof entry.embeddingDimensions !== "number" || entry.embeddingDimensions < 0) {
      throw new Error(`Invalid embeddingDimensions: ${entry.embeddingDimensions}`);
    }
    if (typeof entry.chunksCount !== "number" || entry.chunksCount < 0) {
      throw new Error(`Invalid chunksCount: ${entry.chunksCount}`);
    }
    const map = this.ensureLoaded();
    const existing = map.get(entry.collectionName);
    // The legacy per-entry optima are neither carried nor accepted: optima live
    // in the registry-level section (bd tea-rags-mcp-auoxk), and this flush
    // lifts the dropped field into it before the rewritten entry lands
    // (`mergeRegistryDelta`), so the drop loses nothing.
    const { embeddingThroughputOptima: _legacyOptima, ...input } = entry as RecordEntryInput &
      Pick<CollectionEntry, "embeddingThroughputOptima">;
    map.set(entry.collectionName, {
      ...input,
      name: existing?.name ?? null,
      // autoUpdate is sticky like name — pipeline reruns must not wipe
      // CLI-set policy (managed via setAutoUpdate / recordAutoUpdateRun).
      ...(existing?.autoUpdate !== undefined ? { autoUpdate: existing.autoUpdate } : {}),
      // languageVersions is sticky for a sharper reason than the two above: the
      // stamp claims a language layer was rebuilt CORPUS-WIDE, and only the run
      // that rebuilt it may advance it (stampLanguageVersions). Every run calls
      // record(), incremental ones included, so letting record() carry the
      // stamp would have auto-update silently clearing the reindex hint
      // (bd tea-rags-mcp-frwka).
      ...(existing?.languageVersions !== undefined ? { languageVersions: existing.languageVersions } : {}),
      // Same claim, per enrichment provider: only a run that rebuilt the
      // provider for every point may advance it (stampTrajectoryVersions).
      ...(existing?.trajectoryVersions !== undefined ? { trajectoryVersions: existing.trajectoryVersions } : {}),
      // Operator pins are written only by an env edit (set-env / unset-env),
      // which passes the whole list; a pipeline run never does, and must not
      // erase the record that lets a pinned tuned key replay (bd tea-rags-mcp-y1ynz).
      ...(entry.operatorPinnedEnvKeys === undefined && existing?.operatorPinnedEnvKeys !== undefined
        ? { operatorPinnedEnvKeys: existing.operatorPinnedEnvKeys }
        : {}),
      // Worktree provenance is written once, at clone time
      // (setWorktreeProvenance), and the pipeline never passes it — yet the
      // prescribed lifecycle indexes the clone right after `worktree create`.
      // Dropping it here hid every indexed clone from `worktree list` (the
      // teardown backstop's sweep) and made `worktree remove` refuse it
      // (bd tea-rags-mcp-ghk1f). Only an entry that already carries it keeps
      // it, so a re-record never turns an ordinary project into a clone.
      ...(entry.worktreeOf === undefined && existing?.worktreeOf !== undefined
        ? { worktreeOf: existing.worktreeOf, worktreeName: existing.worktreeName }
        : {}),
      // A sub-collection's declaration (bd tea-rags-mcp-fl2q.2) is written by
      // the run that registers the child; a re-record that omits a declared
      // field keeps it, one that passes it replaces it. `routingFingerprint`
      // and `filesCount` are run stamps and are overwritten like `chunksCount`.
      ...stickyChildFields(entry, existing),
    });
    // Re-registering a previously-removed collection clears its tombstone.
    this.tombstones.delete(entry.collectionName);
    this.flush();
  }

  get(collectionName: string): CollectionEntry | null {
    return this.ensureLoaded().get(collectionName) ?? null;
  }

  /**
   * The stored embedding throughput optimum for this embedding identity —
   * endpoint + model + provider (bd tea-rags-mcp-7ju66, y1ynz) — from the ONE
   * registry-level section every project shares (bd tea-rags-mcp-auoxk): how
   * fast a configuration embeds at a given batch shape is a fact about the
   * configuration, not about the project that measured it. A runtime hint only
   * — the caller clamps it to its configured bounds and keeps re-probing.
   */
  readEmbeddingThroughputOptimum(
    endpointUrl: string,
    model: string,
    provider?: string,
  ): EmbeddingThroughputOptimum | undefined {
    this.ensureLoaded();
    return this.throughputOptima?.[embeddingThroughputOptimumKey(endpointUrl, model, provider)];
  }

  /**
   * Persist a run's settled optima into the registry-level section (bd
   * tea-rags-mcp-auoxk). Per key, under the cross-process CAS: each write is
   * reconciled against the record on disk at commit time
   * (`applyEmbeddingThroughputOptimumWrites`), so two processes writing at once
   * — two projects indexing in parallel, MCP and CLI — lose nothing, and a
   * worse run never overwrites a better point another process landed meanwhile.
   */
  recordEmbeddingThroughputOptima(writes: readonly EmbeddingThroughputOptimumWrite[]): void {
    if (writes.length === 0) return;
    this.ensureLoaded();
    this.flush(writes);
  }

  /** The last run's producer-starvation verdict for `collectionName` (bd tea-rags-mcp-y1ynz). */
  /** Member aliases of a project group, or null when no such group (bd tea-rags-mcp-a9b3). */
  groupMembers(name: string): readonly string[] | null {
    this.ensureLoaded();
    const groups = this.projectGroups ?? {};
    return Object.hasOwn(groups, name) ? groups[name] : null;
  }

  /** Every project group name, sorted. */
  groupNames(): string[] {
    this.ensureLoaded();
    return Object.keys(this.projectGroups ?? {}).sort();
  }

  /**
   * Create or overwrite a project group. Written per group under the
   * cross-process CAS (`applyProjectGroupWrites` against the section on disk
   * at commit), so a concurrent writer's group survives. Members are not
   * validated here — the ops layer owns what a valid member is.
   */
  setGroup(name: string, members: readonly string[]): void {
    this.ensureLoaded();
    this.flush([], [{ name, members }]);
  }

  /** Drop a project group; false when it does not exist. Never touches entries. */
  removeGroup(name: string): boolean {
    if (this.groupMembers(name) === null) return false;
    this.flush([], [{ name, members: null }]);
    return true;
  }

  readEmbeddingProducerStarvation(collectionName: string): EmbeddingProducerStarvation | undefined {
    return this.get(collectionName)?.embeddingProducerStarvation;
  }

  findByName(name: string): CollectionEntry | null {
    const map = this.ensureLoaded();
    for (const entry of map.values()) {
      if (entry.name === name) return entry;
    }
    return null;
  }

  /**
   * Find a registry entry whose stored `path` exactly matches the input.
   * Used to honor alias-rename semantics: after `register_project` moves an
   * alias to a new path, the same physical Qdrant collection (and its
   * snapshot / codegraph DB, all keyed by `collectionName`) keeps serving
   * the project under the new path. Path-derived hash callers consult this
   * first so the move stays transparent.
   *
   * Path comparison is exact string equality — callers are expected to pass
   * an already-resolved absolute path (matching what `record()` stored).
   *
   * Sub-collection children share their parent's `path` and are skipped
   * (`isChildEntry`): a path addresses the parent, whatever the insertion order.
   */
  findByPath(path: string): CollectionEntry | null {
    if (!path) return null;
    const map = this.ensureLoaded();
    for (const entry of map.values()) {
      if (entry.path === path && !isChildEntry(entry)) return entry;
    }
    return null;
  }

  /** The sub-collection children of a parent (its logical collection name), sorted by `childName`. */
  childrenOf(parentCollectionName: string): CollectionEntry[] {
    const children = [...this.ensureLoaded().values()].filter((entry) => entry.parent === parentCollectionName);
    // Code-unit order, not locale order: the catalog must list the same way on every host.
    return children.sort((a, b) => {
      const left = a.childName ?? "";
      const right = b.childName ?? "";
      return left < right ? -1 : left > right ? 1 : 0;
    });
  }

  /** One sub-collection child of a parent, by its declared name. */
  findChild(parentCollectionName: string, childName: string): CollectionEntry | undefined {
    for (const entry of this.ensureLoaded().values()) {
      if (entry.parent === parentCollectionName && entry.childName === childName) return entry;
    }
    return undefined;
  }

  /**
   * Atomically update the `path` field of an existing entry, preserving
   * every other field (collectionName, name, chunksCount, indexedAt, ...).
   * This is the persistence side of alias-rename: the project's identity
   * (collectionName, snapshot file, codegraph DB) stays untouched; only the
   * filesystem location it points at changes. No-op when the entry is
   * missing — callers should consult `get()` first if they want to fail
   * loud on a missing collection.
   */
  updatePath(collectionName: string, path: string): void {
    const map = this.ensureLoaded();
    const entry = map.get(collectionName);
    if (!entry) return;
    if (entry.path === path) return;
    map.set(collectionName, { ...entry, path });
    this.flush();
  }

  list(): CollectionEntry[] {
    return [...this.ensureLoaded().values()];
  }

  setName(collectionName: string, name: string | null): void {
    const map = this.ensureLoaded();
    const entry = map.get(collectionName);
    if (!entry) {
      throw new Error(`Collection '${collectionName}' not in registry`);
    }
    if (name !== null) {
      if (!PROJECT_NAME_RE.test(name)) {
        throw new Error(`Name '${name}' does not match ${PROJECT_NAME_RE.source}`);
      }
      for (const other of map.values()) {
        if (other.name === name && other.collectionName !== collectionName) {
          throw new RegistryNameConflictError(name, other.collectionName);
        }
      }
    }
    map.set(collectionName, { ...entry, name });
    this.flush();
  }

  /**
   * Set or clear the auto-update policy for a collection. `null` removes the
   * block entirely (disable-and-forget). Throws on unknown collection —
   * callers resolve the alias first and want a loud failure on typos.
   */
  setAutoUpdate(collectionName: string, config: RegistryAutoUpdateConfig | null): void {
    const map = this.ensureLoaded();
    const entry = map.get(collectionName);
    if (!entry) {
      throw new Error(`Collection '${collectionName}' not in registry`);
    }
    if (config === null) {
      const { autoUpdate: _dropped, ...rest } = entry;
      map.set(collectionName, rest);
    } else {
      map.set(collectionName, { ...entry, autoUpdate: config });
    }
    this.flush();
  }

  /**
   * Merge the outcome of one auto-update run into the entry's autoUpdate
   * block. No-op when the entry or block is missing — the project may have
   * been unregistered (or auto-update disabled) while the detached updater
   * ran; the updater must not fail on that race.
   */
  recordAutoUpdateRun(collectionName: string, lastRun: AutoUpdateRunRecord): void {
    const map = this.ensureLoaded();
    const entry = map.get(collectionName);
    if (!entry?.autoUpdate) return;
    map.set(collectionName, { ...entry, autoUpdate: { ...entry.autoUpdate, lastRun } });
    this.flush();
  }

  remove(collectionName: string): boolean {
    const map = this.ensureLoaded();
    const had = map.delete(collectionName);
    if (had) {
      this.tombstones.add(collectionName);
      this.flush();
    }
    return had;
  }

  listWorktrees(): CollectionEntry[] {
    return [...this.ensureLoaded().values()].filter((e) => typeof e.worktreeOf === "string");
  }

  findWorktree(name: string): CollectionEntry | null {
    const map = this.ensureLoaded();
    for (const entry of map.values()) {
      if (entry.worktreeOf !== undefined && entry.worktreeName === name) return entry;
    }
    return null;
  }

  /**
   * Advance the per-language code-version stamp (bd tea-rags-mcp-frwka).
   *
   * Merges per language AND per axis: a codegraph enrichment recompute passes
   * only `walker` / `codegraphSchema`, and the `grammar` / `chunking` values
   * from the last full reindex must survive it — a recompute leaves point ids
   * where they are, so claiming the chunk set was rebuilt would be false.
   *
   * Silently no-ops for an unregistered collection. The caller is a finished
   * indexing run; failing it after the data landed would report the whole run
   * as failed over a bookkeeping write.
   */
  stampLanguageVersions(collectionName: string, stamp: Record<string, Partial<LanguageCodeVersions>>): void {
    const map = this.ensureLoaded();
    const entry = map.get(collectionName);
    if (!entry) return;
    const merged: Record<string, Partial<LanguageCodeVersions>> = { ...entry.languageVersions };
    for (const [language, versions] of Object.entries(stamp)) {
      merged[language] = { ...merged[language], ...versions };
    }
    map.set(collectionName, { ...entry, languageVersions: merged });
    this.flush();
  }

  /**
   * Record the algorithm version of each enrichment provider a finished run
   * rebuilt for every point (bd tea-rags-mcp-xi2r9). Merges per provider: a git
   * recompute leaves another provider's stamp where it was. Silently no-ops for
   * an unregistered collection, as `stampLanguageVersions` does.
   */
  stampTrajectoryVersions(collectionName: string, stamp: Record<string, number>): void {
    const map = this.ensureLoaded();
    const entry = map.get(collectionName);
    if (!entry) return;
    map.set(collectionName, { ...entry, trajectoryVersions: { ...entry.trajectoryVersions, ...stamp } });
    this.flush();
  }

  /**
   * Record that this collection's enrichment layer includes the codegraph
   * trajectory (bd tea-rags-mcp-5m8g3).
   *
   * `resolveProjectEnv` replays the dedicated `codegraphEnabled` field into
   * `CODEGRAPH_ENABLED`, and an entry written before the field existed carries
   * no value — it composes without the codegraph tools at call time even
   * though its index holds a full graph. A full pipeline run stamps the field
   * through `recordRegistryEntry`; the enrichment recompute rebuilds the same
   * graph without ever reaching that path, so it stamps here. Only a run that
   * actually rebuilt the layer may claim it — the same rule as
   * {@link stampLanguageVersions} — and an entry set to `false` explicitly is
   * overridden by that run, exactly as any set-env decision yields to the
   * ambient env of the run that follows it.
   *
   * Silently no-ops for an unregistered collection. The caller is a finished
   * run; failing it after the data landed would report the whole run as
   * failed over a bookkeeping write.
   */
  stampCodegraphEnabled(collectionName: string): void {
    const map = this.ensureLoaded();
    const entry = map.get(collectionName);
    if (!entry) return;
    map.set(collectionName, { ...entry, codegraphEnabled: true });
    this.flush();
  }

  setWorktreeProvenance(collectionName: string, worktreeOf: string, worktreeName: string): void {
    const map = this.ensureLoaded();
    const entry = map.get(collectionName);
    if (!entry) throw new Error(`Cannot set worktree provenance: ${collectionName} not registered`);
    map.set(collectionName, { ...entry, worktreeOf, worktreeName });
    this.flush();
  }

  /**
   * Subscribe to registry.json mtime changes and invalidate the in-process
   * cache on every event so the next read sees fresh data written by a
   * concurrent CLI or pipeline run. Returns a stop handle that closes the
   * watcher. Idempotent — repeated calls return the same handle. Audit #2.
   *
   * A directory watch that cannot start (missing dir, EMFILE, ENOSPC, a
   * sandbox denying it) or that later emits an `error` event degrades to
   * stat-polling `registry.json` — logged once, never thrown: an unhandled
   * FSWatcher `error` event kills the process (bd tea-rags-mcp-mqxfd).
   */
  startWatching(): () => void {
    if (this.stopHandle !== null) return this.stopHandle;
    // Watch the data directory, not the file itself. macOS kqueue (and
    // similar platforms) binds file-level watchers to inodes; our atomic
    // rename in saveRegistryFile replaces the inode on every write, so a
    // file-level watcher detaches after the first rename. A directory
    // watcher survives the rename cycle and lets us filter by filename.
    // Audit #2 regression fix.
    const watchDir = this.options.registryDirWatch ?? defaultRegistryDirWatch;
    try {
      const handle = watchDir(this.dataDir, (filename) => {
        if (filename === REGISTRY_FILE_NAME || filename === null) this.invalidateCache();
      });
      handle.on("error", (err) => {
        if (this.watcher === handle) this.degradeToPolling(err);
      });
      this.watcher = handle;
    } catch (err) {
      this.degradeToPolling(err as NodeJS.ErrnoException);
    }
    this.stopHandle = () => {
      if (this.watcher !== null) {
        this.watcher.close();
        this.watcher = null;
      }
      if (this.pollListener !== null) {
        unwatchFile(join(this.dataDir, REGISTRY_FILE_NAME), this.pollListener);
        this.pollListener = null;
      }
      this.stopHandle = null;
    };
    return this.stopHandle;
  }

  private invalidateCache(): void {
    this.cache = null;
    this.loadedSnapshot = null;
    this.throughputOptima = null;
    this.projectGroups = null;
  }

  /**
   * Replaces a failed directory watch with stat-polling of `registry.json`.
   * `fs.watchFile` holds no file descriptor, so it survives the exhaustion
   * that broke the watch. A missing data directory is the expected case and
   * is not logged; any other cause is, once.
   */
  private degradeToPolling(err: NodeJS.ErrnoException): void {
    if (this.watcher !== null) {
      const failed = this.watcher;
      this.watcher = null;
      try {
        failed.close();
      } catch {
        // already torn down by the failure
      }
    }
    if (this.pollListener !== null) return;
    const interval = this.options.registryPollIntervalMs ?? REGISTRY_POLL_INTERVAL_MS;
    if (err.code !== "ENOENT") {
      process.stderr.write(
        `[tea-rags] registry watch unavailable (${err.code ?? err.message}), polling ${REGISTRY_FILE_NAME} every ${interval} ms\n`,
      );
    }
    const listener = (curr: Stats, prev: Stats): void => {
      if (curr.mtimeMs !== prev.mtimeMs || curr.ino !== prev.ino) this.invalidateCache();
    };
    try {
      watchFile(join(this.dataDir, REGISTRY_FILE_NAME), { persistent: false, interval }, listener);
      this.pollListener = listener;
    } catch (pollError) {
      process.stderr.write(
        `[tea-rags] registry polling unavailable: ${(pollError as Error).message}; external registry edits are merged at the next flush\n`,
      );
    }
  }
}
