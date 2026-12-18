/**
 * `TemporalCochangeBuilder` — rebuilds `cg_temporal_*` at codegraph collection
 * completion (bd tea-rags-mcp-x4rpp).
 *
 * history (discovery matrix, windowed) → scope to the project's LIVE paths
 * (tracked at HEAD, still in the working tree; renames followed) → the burst
 * window W, derived from that history → one bundle per commit, tagged with its
 * author burst → adaptive mass-change cut → association rules counted once per
 * burst, with the storage cap → one wholesale snapshot.
 *
 * Every incremental index finalizes, so the build is gated on the provenance
 * row: same HEAD, same fingerprint (parameters, project subtree, and the working
 * tree's deletions of HEAD paths) and built within a day ⇒ skipped without
 * touching history. Those inputs fix the live path set exactly, so a skipped
 * build never keeps a pair whose endpoint the working tree lost; the day bound
 * exists because the window slides with the clock while HEAD stands still. A moved HEAD reads history through the SAME
 * persisted discovery store the git trajectory's chunk walk fills, with the same
 * window (`chunkMaxAgeMonths`), so on a warm index the log is a snapshot load,
 * not a `git log` — and the two consumers never overwrite each other's snapshot
 * with a different window.
 */

import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { relative, sep } from "node:path";

import { VcsAdapterFactory, type GitAdapterKind } from "../../../../../adapters/vcs/index.js";
import type {
  CodegraphCollectionCompletionContext,
  CodegraphCollectionCompletionHook,
} from "../../../../../contracts/types/codegraph-collection-completion.js";
import type {
  RelPath,
  TemporalCochangeBuildMeta,
  TemporalSymbolCommitBuffer,
} from "../../../../../contracts/types/codegraph.js";
import type { PipelinePhaseLog } from "../../../../../contracts/types/pipeline-phase-log.js";
import { isDebug } from "../../../../../primitives/diagnostics/index.js";
import {
  GitCommitDiscovery,
  GitCommitDiscoveryStore,
  learnTaskIdVocabulary,
  type GitCommitDiscoveryEntry,
} from "../../../git/history/index.js";
import { estimateBurstWindow } from "./burst-window.js";
import { bundleCochangeCommits, compareCodePoints } from "./commit-bundles.js";
import { scopeCochangeHistory } from "./history-scope.js";
import { computeMassChangeCut, MASS_CHANGE_CEILING } from "./mass-change-cut.js";
import { extractCochangeGraph } from "./pair-extractor.js";
import { assessRenameSweepBundles } from "./rename-sweep.js";

/**
 * Pairs seen fewer times are not stored. Two is the definitional minimum of a
 * REPEATED co-change, not a tuned value — the 9szed gate measured the next
 * step up (support ≥ 5) cutting recall from 27.57% to 17.96%.
 */
export const TEMPORAL_COCHANGE_MIN_SUPPORT = 2;

/**
 * Per-file storage cap (spec open question 2). A storage bound, not a
 * judgement: an edge survives when it ranks in the top N of EITHER endpoint, and
 * the report's "strong" cut is adaptive over what is stored.
 */
export const TEMPORAL_COCHANGE_MAX_PARTNERS_PER_FILE = 20;

/**
 * Bump when the extraction semantics change, so every stored graph rebuilds.
 * Once per release: 2 covers both per-bundle commit ids (bd
 * tea-rags-mcp-89k7k.1.14) and per-commit bundles with author-burst dedup (bd
 * tea-rags-mcp-3vg0x) and each bundle's commit-message task ids (bd
 * tea-rags-mcp-09c4m), which ship in the same release. 3: each bundle file
 * carries its commit's +/- line counts (bd tea-rags-mcp-dm61n), and each
 * bundle its commit time (bd tea-rags-mcp-zf9yz), which ship in the same
 * release. 4 (bd tea-rags-mcp-hzm7g): migration 047's `committed_at` landed
 * after builds had already stamped 3, so those snapshots were reused with the
 * column NULL (and any pre-046 one with NULL line counts); 4 rebuilds them.
 * 5 (bd tea-rags-mcp-v2525): each bundle's identifier-rename-sweep verdict
 * (migration 052's `rename_sweep`).
 *
 * Bump on EVERY migration that adds a persisted `cg_temporal_*` field — a
 * reused snapshot never fills it. `algorithm-revision-guard.test.ts` pins the
 * revision to the derived set of those migrations and fails when one is added.
 */
export const COCHANGE_ALGORITHM_REVISION = 5;

/** The git trajectory's `chunkTimeoutMs` default. */
const DEFAULT_GIT_TIMEOUT_MS = 120_000;

const DAY_SECONDS = 86_400;
/** The discovery window formula (`GitCommitDiscovery#buildMatrix`): months of 30 days. */
const MONTH_SECONDS = 30 * DAY_SECONDS;

/**
 * One repository's history as the builder reads it. Paths are REPO-relative.
 *
 * A path is LIVE when `trackedPaths` has it and `worktreeDeletions` does not:
 * tracked at HEAD and still in the working tree. Only live paths are stored —
 * never a path merely because a file of that name exists on disk (an ignored
 * build artifact reusing a once-committed path is not the file history named).
 */
export interface TemporalCochangeHistory {
  repoRoot: string;
  head: string;
  /**
   * HEAD paths the working tree lost (deleted, unstaged from the index, or
   * renamed away). Read on EVERY run: with HEAD it is the whole of what the
   * stored graph's path set depends on, so it keys the skip.
   */
  worktreeDeletions: readonly string[];
  /** Every path HEAD's tree tracks. Only read when a rebuild is due. */
  trackedPaths: () => Promise<readonly string[]>;
  /** Discovery rows, newest → oldest, inside the window. Only read when a rebuild is due. */
  entries: () => Promise<readonly GitCommitDiscoveryEntry[]>;
  /**
   * The repository's remote URLs — whether `#N` names an issue (bd
   * tea-rags-mcp-8rcox). Absent = no remote known. Only read when a rebuild is due.
   */
  remoteUrls?: () => Promise<readonly string[]>;
  /**
   * The named commits' `-U0` patch text, each headed by a NUL and its SHA
   * (`VcsGitAdapter#readCommitDiffText`). Absent = no rename-sweep verdicts.
   */
  commitDiffText?: (shas: readonly string[]) => Promise<string>;
}

/** Opens a project's history; the default reads git through the discovery matrix. */
export interface TemporalCochangeHistorySource {
  open: (projectRoot: string) => Promise<TemporalCochangeHistory>;
}

export interface TemporalCochangeBuilderOptions {
  /** History window in months — the git trajectory's `chunkMaxAgeMonths`. */
  windowMonths: number;
  /** `GIT_ADAPTER` for the default git history source; default `"git"` (the CLI). */
  vcsAdapter?: GitAdapterKind;
  /** Inactivity timeout for the default source's `git log`; the git trajectory's `chunkTimeoutMs`. */
  gitTimeoutMs?: number;
  /** Overrides the git history source (tests, offline harnesses). */
  historySource?: TemporalCochangeHistorySource;
  /** Clock in ms; default `Date.now`. */
  now?: () => number;
}

export type TemporalCochangeBuildOutcome =
  | { status: "fresh"; meta: TemporalCochangeBuildMeta }
  | { status: "built"; meta: TemporalCochangeBuildMeta; fileCount: number; edgeCount: number };

/** Reads git history through the discovery matrix and its persisted store. */
export class GitTemporalCochangeHistorySource implements TemporalCochangeHistorySource {
  constructor(private readonly options: { vcsAdapter: GitAdapterKind; windowMonths: number; timeoutMs: number }) {}

  async open(projectRoot: string): Promise<TemporalCochangeHistory> {
    const repoRoot = VcsAdapterFactory.resolveRepoRoot(projectRoot);
    const adapter = await VcsAdapterFactory.create(this.options.vcsAdapter, repoRoot);
    const head = await adapter.getHead();
    return {
      repoRoot,
      head,
      worktreeDeletions: await adapter.listWorktreeDeletions(this.options.timeoutMs),
      trackedPaths: async () => adapter.listTreePaths(head, this.options.timeoutMs),
      entries: async () =>
        new GitCommitDiscovery(adapter, {
          maxAgeMonths: this.options.windowMonths,
          timeoutMs: this.options.timeoutMs,
          store: new GitCommitDiscoveryStore(),
        }).allEntries(),
      remoteUrls: async () => adapter.readRemoteUrls(this.options.timeoutMs),
      commitDiffText: async (shas) => adapter.readCommitDiffText(shas, this.options.timeoutMs),
    };
  }
}

export class TemporalCochangeBuilder implements CodegraphCollectionCompletionHook {
  readonly name = "temporal-cochange";
  private readonly historySource: TemporalCochangeHistorySource;
  private readonly now: () => number;

  constructor(
    private readonly options: TemporalCochangeBuilderOptions,
    /** bd tea-rags-mcp-3gz4f — drained and flushed at every completion. */
    private readonly symbolCommits?: TemporalSymbolCommitBuffer,
    /** bd tea-rags-mcp-msbg7 — where the timing record goes; absent ⇒ stderr. */
    private readonly phaseLog?: PipelinePhaseLog,
  ) {
    this.historySource =
      options.historySource ??
      new GitTemporalCochangeHistorySource({
        vcsAdapter: options.vcsAdapter ?? "git",
        windowMonths: options.windowMonths,
        timeoutMs: options.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
      });
    this.now = options.now ?? Date.now;
  }

  async onCollectionComplete({
    projectRoot,
    graphDb,
  }: CodegraphCollectionCompletionContext): Promise<TemporalCochangeBuildOutcome> {
    const t0 = this.now();
    const history = await this.historySource.open(projectRoot);
    const projectPrefix = projectPrefixOf(history.repoRoot, projectRoot);
    const fingerprint = this.fingerprint(projectPrefix, history.worktreeDeletions);
    const nowSeconds = Math.floor(t0 / 1000);
    const previous = await graphDb.readTemporalCochangeMeta();
    const t1 = this.now();
    if (
      previous?.head === history.head &&
      previous.fingerprint === fingerprint &&
      nowSeconds - previous.builtAt < DAY_SECONDS
    ) {
      // Content edits at the same HEAD land here: no live-set read, only the
      // re-walked files' rows are replaced (bd tea-rags-mcp-3gz4f).
      await this.flushSymbolCommits(graphDb);
      this.emitTiming({ status: "fresh", totalMs: t1 - t0, skipCheckMs: t1 - t0 });
      return { status: "fresh", meta: previous };
    }

    const live = new Set(await history.trackedPaths());
    for (const deleted of history.worktreeDeletions) live.delete(deleted);
    const entries = await history.entries();
    const commits = scopeCochangeHistory(entries, {
      projectPrefix,
      fileExists: (relPath: RelPath) => live.has(`${projectPrefix}${relPath}`),
    });
    // Ticket keys are learned ONCE per build over the whole window, unscoped:
    // a key is the repository's convention, not one subtree's.
    const taskIdVocabulary = learnTaskIdVocabulary(
      entries.map((entry) => entry.commit.body),
      (await history.remoteUrls?.().catch(() => [])) ?? [],
    );
    const t2 = this.now();
    const burstWindow = estimateBurstWindow(commits);
    const bundles = bundleCochangeCommits(commits, burstWindow.minutes, taskIdVocabulary);
    const maxFilesPerBundle = computeMassChangeCut(bundles.map((b) => b.files.length));
    const graph = extractCochangeGraph(bundles, {
      minSupport: TEMPORAL_COCHANGE_MIN_SUPPORT,
      maxPartnersPerFile: TEMPORAL_COCHANGE_MAX_PARTNERS_PER_FILE,
      maxFilesPerBundle,
    });
    const t3 = this.now();
    const bundleRenameSweeps = history.commitDiffText
      ? await assessRenameSweepBundles(
          graph.admittedBundleCommits.map((shas, index) => ({
            shas,
            fileLines: graph.admittedBundleFileLines[index],
          })),
          history.commitDiffText,
        )
      : undefined;
    // Only an assessment reads the clock again, so a history without diff text times exactly as before.
    const t4 = bundleRenameSweeps ? this.now() : t3;
    const meta: TemporalCochangeBuildMeta = {
      head: history.head,
      fingerprint,
      builtAt: nowSeconds,
      windowSince: nowSeconds - this.options.windowMonths * MONTH_SECONDS,
      commitCount: commits.length,
      bundleCount: bundles.length,
      admittedBundleCount: graph.admittedBundleCount,
      admittedBurstCount: graph.admittedBurstCount,
      maxFilesPerBundle,
      minSupport: TEMPORAL_COCHANGE_MIN_SUPPORT,
      maxPartnersPerFile: TEMPORAL_COCHANGE_MAX_PARTNERS_PER_FILE,
      burstWindowMinutes: burstWindow.minutes,
      burstWindowMethod: burstWindow.method,
    };
    await graphDb.replaceTemporalCochange({
      meta,
      files: graph.files,
      edges: graph.edges,
      bundles: graph.admittedBundles,
      bundleCommits: graph.admittedBundleCommits,
      bundleBursts: graph.admittedBundleBursts,
      bundleTaskIds: graph.admittedBundleTaskIds,
      bundleFileLines: graph.admittedBundleFileLines,
      bundleTimestamps: graph.admittedBundleTimestamps,
      ...(bundleRenameSweeps ? { bundleRenameSweeps } : {}),
    });
    await this.flushSymbolCommits(graphDb, live, projectPrefix);
    const t5 = this.now();
    this.emitTiming({
      status: "built",
      totalMs: t5 - t0,
      skipCheckMs: t1 - t0,
      historyMs: t2 - t1,
      extractMs: t3 - t2,
      ...(bundleRenameSweeps
        ? { renameSweepMs: t4 - t3, renameSweepCount: bundleRenameSweeps.filter(Boolean).length }
        : {}),
      writeMs: t5 - t4,
      commitCount: commits.length,
      bundleCount: bundles.length,
      admittedBundleCount: graph.admittedBundleCount,
      admittedBurstCount: graph.admittedBurstCount,
      burstWindowMinutes: burstWindow.minutes,
      burstWindowMethod: burstWindow.method,
      maxFilesPerBundle,
      fileCount: graph.files.length,
      edgeCount: graph.edges.length,
    });
    return { status: "built", meta, fileCount: graph.files.length, edgeCount: graph.edges.length };
  }

  /** One single-line `[GitEnrich] PHASE:` record per hook invocation, the l1ot.3 measurement surface. */
  private emitTiming(fields: Record<string, unknown>): void {
    if (!isDebug()) return;
    if (this.phaseLog) this.phaseLog.phase("TEMPORAL_COCHANGE", fields);
    else console.error(`[GitEnrich] PHASE: TEMPORAL_COCHANGE ${JSON.stringify(fields)}`);
  }

  /**
   * Drains the run-scoped symbol-commit buffer into `cg_temporal_symbol_commits`
   * (bd tea-rags-mcp-3gz4f) — replace per file the git walk absorbed, so a
   * re-walked file's stale rows go with its diff. Only a build read the live
   * path set: on it, stored rows whose path left the project subtree are
   * pruned; on the fresh path the buffer carries the full delta (nothing left
   * the subtree when HEAD and the deletions fingerprint both stood still).
   * No buffer — a hook built without the composition wiring, or a test — is a
   * no-op, never an error: the hook is best-effort by contract.
   */
  private async flushSymbolCommits(
    graphDb: CodegraphCollectionCompletionContext["graphDb"],
    live?: ReadonlySet<string>,
    projectPrefix = "",
  ): Promise<void> {
    if (!this.symbolCommits) return;
    const files = this.symbolCommits.drainFiles();
    await graphDb.replaceTemporalSymbolCommits(files);
    if (!live) return;
    const stored = await graphDb.storedTemporalSymbolCommitFilePaths();
    const gone = stored.filter((relPath) => !live.has(`${projectPrefix}${relPath}`));
    if (gone.length > 0) await graphDb.deleteTemporalSymbolCommitFiles(gone);
  }

  /**
   * Every input besides HEAD and the clock that shapes the stored graph — a
   * change to any one rebuilds it. The build parameters, the project's subtree,
   * and the working tree's deletions of HEAD paths: HEAD fixes the tracked set,
   * but a file deleted (or restored) without a commit changes which paths are
   * live, and a clone seeded from a sibling's DB carries the sibling's row.
   */
  private fingerprint(projectPrefix: string, worktreeDeletions: readonly string[]): string {
    return createHash("sha256")
      .update(
        JSON.stringify({
          revision: COCHANGE_ALGORITHM_REVISION,
          windowMonths: this.options.windowMonths,
          minSupport: TEMPORAL_COCHANGE_MIN_SUPPORT,
          maxPartnersPerFile: TEMPORAL_COCHANGE_MAX_PARTNERS_PER_FILE,
          massChangeCeiling: MASS_CHANGE_CEILING,
          projectPrefix,
          worktreeDeletions: [...worktreeDeletions].sort(compareCodePoints),
        }),
      )
      .digest("hex")
      .slice(0, 16);
  }
}

/**
 * `projectRoot` relative to `repoRoot` as a POSIX prefix with a trailing `/`,
 * `""` when they coincide. Both sides are realpath'd so a symlinked checkout
 * (macOS `/var` → `/private/var`) still lines up.
 */
function projectPrefixOf(repoRoot: string, projectRoot: string): string {
  const rel = relative(realpathOr(repoRoot), realpathOr(projectRoot));
  if (rel === "" || rel.startsWith("..")) return "";
  return `${rel.split(sep).join("/")}/`;
}

function realpathOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}
