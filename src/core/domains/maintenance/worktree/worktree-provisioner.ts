import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { validatePathSync } from "../../../adapters/filesystem/path-canonicalization.js";
import type { QdrantAliasAccess } from "../../../adapters/qdrant/ports.js";
import type {
  CollectionAlias,
  CollectionFootprintPort,
  ResolvedCollection,
  WorktreeCreateInput,
  WorktreeCreateResult,
  WorktreeRemoveInput,
} from "../../../contracts/index.js";
import {
  childCollectionName,
  collectionAliasOfRegistryEntry,
  resolveCollectionName,
  resolvePhysicalCollection,
  versionedPhysicalCollectionName,
} from "../../../primitives/ids/index.js";
import { WorktreeCollectionExistsError, WorktreeNotFoundError, WorktreeSourceNotFoundError } from "../errors.js";
import type { CollectionEntry, CollectionRegistry } from "../registry/index.js";
import {
  ensureGitWorktree as defaultEnsureGitWorktree,
  removeGitWorktree as defaultRemoveGitWorktree,
} from "./git-worktree.js";

export interface WorktreeProvisionerDeps {
  registry: CollectionRegistry;
  qdrant: QdrantAliasAccess;
  footprint: CollectionFootprintPort;
  dataDir: string;
  /** Injectable for testing — defaults to the real git-worktree implementation. */
  ensureGitWorktree?: (repoRoot: string, name: string, targetPath: string, branch?: string) => boolean;
  /** Injectable for testing — defaults to the real git-worktree implementation. */
  removeGitWorktree?: (repoRoot: string, targetPath: string, force: boolean) => void;
}

/** One sub-collection child of a worktree's source, paired with its clone target. */
interface ChildClone {
  entry: CollectionEntry;
  source: ResolvedCollection;
  target: ResolvedCollection;
}

/**
 * WorktreeProvisioner — the maintenance-domain command service for per-worktree
 * index clones. Owns the two state-mutating operations (clone with rollback /
 * teardown); read queries (list / info) live in the api layer over the registry
 * (CQS). Reached by the CLI exclusively through the `WorktreeOps` facade in
 * `api/internal/ops` — never directly (domain boundary).
 */
export class WorktreeProvisioner {
  private readonly ensureGitWorktree: NonNullable<WorktreeProvisionerDeps["ensureGitWorktree"]>;
  private readonly removeGitWorktree: NonNullable<WorktreeProvisionerDeps["removeGitWorktree"]>;

  constructor(private readonly deps: WorktreeProvisionerDeps) {
    this.ensureGitWorktree = deps.ensureGitWorktree ?? defaultEnsureGitWorktree;
    this.removeGitWorktree = deps.removeGitWorktree ?? defaultRemoveGitWorktree;
  }

  async create(input: WorktreeCreateInput): Promise<WorktreeCreateResult> {
    const { registry, qdrant, footprint } = this.deps;

    const sourceEntry = input.from ? registry.findByName(input.from) : registry.findByPath(process.cwd());
    if (!sourceEntry) throw new WorktreeSourceNotFoundError(input.from ?? "cwd");

    // The clone's path is written into the registry and read back BY PATH by
    // every collection resolver, and `findByPath` is an exact compare against
    // realpath'd entries — so the spelling recorded here has to be canonical
    // (bd tea-rags-mcp-dxa9w). The worktree directory does not exist yet, so
    // canonicalize as far as the filesystem can answer: through the PARENT,
    // which does. That is what catches a symlinked ancestor (macOS `/var` →
    // `/private/var`), the case a bare `resolve` leaves as a spelling no reader
    // ever resolves to.
    const requestedPath = resolve(input.path ?? input.name);
    const worktreePath = join(validatePathSync(dirname(requestedPath)), basename(requestedPath));

    // "Already provisioned" is asked TWICE, because the two questions are
    // different and each catches what the other cannot.
    //
    // By PATH: a relocated entry's collection is not what its path hashes to,
    // so `get(hash)` alone would clone a second index on top of a live one.
    const occupant = registry.findByPath(worktreePath);
    if (occupant) throw new WorktreeCollectionExistsError(occupant.collectionName);

    const targetAliasCollectionName = resolveCollectionName(worktreePath);

    // By NAME: the mirror case — an entry whose collectionName IS this hash but
    // whose path has moved away reads as a FREE directory, yet the clone would
    // land on its collection. The saga's tail is what makes that unrecoverable:
    // `record` overwrites the live project's entry, `setName` takes its alias,
    // and `setWorktreeProvenance` stamps it a clone — and `worktreeOf` is the
    // only thing standing between `worktree remove` and a real project.
    if (registry.get(targetAliasCollectionName)) throw new WorktreeCollectionExistsError(targetAliasCollectionName);

    const sourcePhysicalCollectionName = await qdrant.aliases.resolveActive(sourceEntry.collectionName);

    const source: ResolvedCollection = {
      logicalName: sourceEntry.collectionName,
      physicalName: sourcePhysicalCollectionName,
      path: sourceEntry.path,
      embeddingModel: sourceEntry.embeddingModel,
      embeddingDimensions: sourceEntry.embeddingDimensions,
      qdrantUrl: sourceEntry.qdrantUrl,
      codegraphEnabled: sourceEntry.codegraphEnabled ?? false,
    };

    const target: ResolvedCollection = {
      ...source,
      logicalName: targetAliasCollectionName,
      // A clone is a brand-new collection: its first generation.
      physicalName: versionedPhysicalCollectionName(targetAliasCollectionName, 1),
      path: worktreePath,
    };

    // The source's sub-collection children clone with it. Their targets are
    // checked and their sources resolved BEFORE any side effect, like the
    // parent's above.
    const childClones = await this.planChildClones(sourceEntry, source, target, targetAliasCollectionName);

    // C1: track whether we actually created a new git worktree (vs attached).
    const gitCreated = input.createGit
      ? this.ensureGitWorktree(sourceEntry.path, input.name, worktreePath, input.branch)
      : false;

    // All-or-nothing over the parent AND every child: every footprint clones
    // before the first `registry.record`. Each clone saga rolls back its own
    // artifacts when it throws; the clones that already finished are removed
    // here, newest first, the parent last.
    const cloned: ResolvedCollection[] = [];
    try {
      // C2 lives in the saga: each artifact joins the rollback BEFORE its clone.
      await footprint.clone(source, target);
      cloned.push(target);
      for (const child of childClones) {
        await footprint.clone(child.source, child.target);
        cloned.push(child.target);
      }
    } catch (err) {
      for (const done of cloned.reverse()) {
        await footprint.remove(source, done).catch(() => undefined);
      }
      // C1: roll back the git worktree if we created it.
      if (gitCreated) {
        try {
          this.removeGitWorktree(sourceEntry.path, worktreePath, true);
        } catch {
          /* best-effort */
        }
      }
      throw err;
    }

    const alias = `${sourceEntry.name ?? sourceEntry.collectionName}-worktree-${input.name}`;

    registry.record({
      collectionName: targetAliasCollectionName,
      path: worktreePath,
      embeddingModel: source.embeddingModel,
      embeddingDimensions: source.embeddingDimensions,
      qdrantUrl: source.qdrantUrl,
      // The clone fronts the same Qdrant backend as its source, so inherit the
      // embedded flag — keeps a worktree reindex on the daemon marker, not the
      // source's frozen ephemeral port. Mirrors qdrantUrl propagation above.
      qdrantEmbedded: sourceEntry.qdrantEmbedded,
      // The clone indexes the same code against the same embedding backend, so
      // it inherits the endpoints its source was indexed against (mirrors
      // qdrantUrl / qdrantEmbedded above). Dropping them sent a worktree
      // reindex to the built-in default instead: on a remote-Ollama setup that
      // host is dead, so the run burned its recovery budget and died before
      // enrichment — the clone's graph then stayed exactly as stale as it was
      // cloned, with no repair pass and no recovery ever reached.
      ...(sourceEntry.embeddingBaseUrl !== undefined ? { embeddingBaseUrl: sourceEntry.embeddingBaseUrl } : {}),
      ...(sourceEntry.embeddingFallbackUrl !== undefined
        ? { embeddingFallbackUrl: sourceEntry.embeddingFallbackUrl }
        : {}),
      codegraphEnabled: source.codegraphEnabled,
      // The env snapshot travels with the clone — a worktree reindex in a
      // fresh shell re-applies the source project's index-time env set
      // registry-first (mirrors qdrantEmbedded / codegraphEnabled above).
      // Legacy sources carry it in the deprecated `tuning` field.
      ...(sourceEntry.env !== undefined || sourceEntry.tuning !== undefined
        ? { env: sourceEntry.env ?? sourceEntry.tuning }
        : {}),
      indexedAt: sourceEntry.indexedAt,
      teaRagsVersion: sourceEntry.teaRagsVersion,
      chunksCount: sourceEntry.chunksCount,
      // The run stamps describe the points, and the clone's points ARE the
      // source's at the source's `indexedCommit`, dirty content included — so
      // the source's git block (dirty paths and all) is the truth about the
      // clone, as it is for a seeded index after its first run (bd
      // tea-rags-mcp-wusnw). Without them a fresh clone reported
      // `routingChanged` against an identical config, the working-tree
      // overlay degraded on "no indexedCommit stamp" and commit drift stayed
      // silent until the first reindex. A fresh clone has no prior entry, so
      // `record()` stickiness does not apply; the next run overwrites them.
      ...runStampsOf(sourceEntry),
    });
    registry.setName(targetAliasCollectionName, alias);
    registry.setWorktreeProvenance(targetAliasCollectionName, sourceEntry.collectionName, input.name);
    // The clone's points ARE the source's — `cloneCollectionFootprint` copied
    // them — so the source's corpus-wide language stamp describes the clone as
    // exactly as it describes the source. It cannot ride along in `record()`:
    // that stickiness preserves an EXISTING entry's stamp (bd
    // tea-rags-mcp-frwka), and a fresh clone has no prior entry. Without this
    // the clone reads as version 1 for every language, and the drift monitor
    // tells the user to `--force` a full rebuild of data that is already
    // current — which is the one thing cloning exists to avoid.
    if (sourceEntry.languageVersions) {
      registry.stampLanguageVersions(targetAliasCollectionName, sourceEntry.languageVersions);
    }
    // Same for the per-provider algorithm stamp (bd tea-rags-mcp-xi2r9): the
    // clone's enrichment payload was computed by the source's algorithms.
    if (sourceEntry.trajectoryVersions) {
      registry.stampTrajectoryVersions(targetAliasCollectionName, sourceEntry.trajectoryVersions);
    }
    for (const childClone of childClones) this.recordChildClone(childClone, targetAliasCollectionName, worktreePath);

    return {
      collectionName: targetAliasCollectionName,
      alias,
      sourceProject: sourceEntry.name ?? sourceEntry.collectionName,
      worktreePath,
    };
  }

  async remove(input: WorktreeRemoveInput): Promise<{ removed: boolean }> {
    const { registry, qdrant, footprint } = this.deps;

    const entry = registry.findWorktree(input.name);
    if (!entry) throw new WorktreeNotFoundError(input.name);

    const sourcePhysicalCollectionName = await qdrant.aliases
      .resolveActive(entry.worktreeOf as string)
      .catch(() => resolvePhysicalCollection(entry.worktreeOf as string, []));

    // Resolve source repo root for git worktree removal.
    const sourceEntry = registry.get(entry.worktreeOf as string);
    const sourceRepoRoot = sourceEntry?.path;

    const source: ResolvedCollection = {
      logicalName: entry.worktreeOf as string,
      physicalName: sourcePhysicalCollectionName,
      path: sourceRepoRoot ?? "",
      embeddingModel: entry.embeddingModel,
      embeddingDimensions: entry.embeddingDimensions,
      qdrantUrl: entry.qdrantUrl,
      codegraphEnabled: entry.codegraphEnabled ?? false,
    };

    const targetPhysicalCollectionName = await qdrant.aliases
      .resolveActive(entry.collectionName)
      .catch(() => versionedPhysicalCollectionName(collectionAliasOfRegistryEntry(entry), 1));

    const target: ResolvedCollection = {
      ...source,
      logicalName: entry.collectionName,
      physicalName: targetPhysicalCollectionName,
      path: entry.path,
    };

    // Children first, footprint then entry, so the parent is never removed
    // while a child still points at it. A child whose footprint is already gone
    // falls back to `_v1` and its `remove` is a no-op.
    for (const child of registry.childrenOf(entry.collectionName)) {
      const childPhysicalCollectionName = await qdrant.aliases
        .resolveActive(child.collectionName)
        .catch(() => versionedPhysicalCollectionName(collectionAliasOfRegistryEntry(child), 1));
      await footprint.remove(source, {
        ...target,
        logicalName: child.collectionName,
        physicalName: childPhysicalCollectionName,
      });
      registry.remove(child.collectionName);
    }

    await footprint.remove(source, target);

    registry.remove(entry.collectionName);

    if (!input.keepGit && sourceRepoRoot && entry.path) {
      try {
        this.removeGitWorktree(sourceRepoRoot, entry.path, input.force);
      } catch (error) {
        // A tree already gone from disk had nothing left for git to remove —
        // the cleanup hook's sweep runs exactly then, after `git worktree
        // remove`, and git's "is not a working tree" would fail a teardown
        // that just succeeded. A tree still on disk is a real failure.
        if (existsSync(entry.path)) throw error;
      }
    }

    return { removed: true };
  }

  /**
   * The clone pair of every sub-collection child of the source: source = the
   * child's own resolved collection, target = the same-named child of the new
   * parent on its first generation. Throws before any side effect when a
   * target name is already taken.
   */
  private async planChildClones(
    sourceEntry: CollectionEntry,
    source: ResolvedCollection,
    target: ResolvedCollection,
    targetAliasCollectionName: CollectionAlias,
  ): Promise<ChildClone[]> {
    const { registry, qdrant } = this.deps;
    const plans: ChildClone[] = [];
    for (const child of registry.childrenOf(sourceEntry.collectionName)) {
      const childName = child.childName as string;
      const targetChildCollectionName = childCollectionName(targetAliasCollectionName, childName);
      if (registry.get(targetChildCollectionName)) {
        throw new WorktreeCollectionExistsError(targetChildCollectionName);
      }
      plans.push({
        entry: child,
        source: {
          ...source,
          logicalName: child.collectionName,
          physicalName: await qdrant.aliases.resolveActive(child.collectionName),
          embeddingModel: child.embeddingModel,
          embeddingDimensions: child.embeddingDimensions,
          qdrantUrl: child.qdrantUrl,
          codegraphEnabled: child.codegraphEnabled ?? false,
        },
        target: {
          ...target,
          logicalName: targetChildCollectionName,
          physicalName: versionedPhysicalCollectionName(targetChildCollectionName, 1),
        },
      });
    }
    return plans;
  }

  /**
   * Register one cloned child under the new parent: same declaration, no name
   * and no `worktreeOf` — the parent is the worktree unit, so `listWorktrees`
   * keeps one row per worktree.
   */
  private recordChildClone(childClone: ChildClone, parentCollectionName: string, worktreePath: string): void {
    const { registry } = this.deps;
    const { entry } = childClone;
    registry.record({
      collectionName: childClone.target.logicalName,
      path: worktreePath,
      embeddingModel: entry.embeddingModel,
      embeddingDimensions: entry.embeddingDimensions,
      qdrantUrl: entry.qdrantUrl,
      qdrantEmbedded: entry.qdrantEmbedded,
      ...(entry.embeddingBaseUrl !== undefined ? { embeddingBaseUrl: entry.embeddingBaseUrl } : {}),
      ...(entry.embeddingFallbackUrl !== undefined ? { embeddingFallbackUrl: entry.embeddingFallbackUrl } : {}),
      codegraphEnabled: childClone.target.codegraphEnabled,
      ...(entry.env !== undefined ? { env: entry.env } : {}),
      indexedAt: entry.indexedAt,
      teaRagsVersion: entry.teaRagsVersion,
      chunksCount: entry.chunksCount,
      parent: parentCollectionName,
      childName: entry.childName,
      scope: entry.scope,
      description: entry.description,
      collectionType: entry.collectionType,
      // Its source child's run stamps, for the same reason as the parent's.
      ...runStampsOf(entry),
    });
    if (entry.languageVersions) registry.stampLanguageVersions(childClone.target.logicalName, entry.languageVersions);
    if (entry.trajectoryVersions) {
      registry.stampTrajectoryVersions(childClone.target.logicalName, entry.trajectoryVersions);
    }
  }
}

/**
 * The run stamps of a source entry a clone of its points inherits: the routing
 * fingerprint, the routed file count and the git state the points represent.
 * Each is carried only when the source has it.
 */
function runStampsOf(entry: CollectionEntry): Pick<CollectionEntry, "routingFingerprint" | "filesCount" | "git"> {
  return {
    ...(entry.routingFingerprint !== undefined ? { routingFingerprint: entry.routingFingerprint } : {}),
    ...(entry.filesCount !== undefined ? { filesCount: entry.filesCount } : {}),
    ...(entry.git !== undefined ? { git: structuredClone(entry.git) } : {}),
  };
}
