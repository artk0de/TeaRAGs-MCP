/**
 * The doc-reference sub-graph's collection-completion hook (bd
 * tea-rags-mcp-kv08a): markdown doc sections → the code they reference, kept
 * in the `cg_doc_*` tables.
 *
 * Incremental by self-diff. The stored side is `cg_doc_files` (one content
 * hash per processed doc); the current side is the run's content-hash map.
 * A doc is re-extracted when its hash moved. Every doc is re-extracted when the
 * meta row is missing or carries another `DOC_REFERENCE_REVISION`. The
 * fingerprint covers exactly the symbol fields a stored row was resolved from
 * and the set of files a link may target (bd tea-rags-mcp-onfsj), so a code
 * edit that moves no symbol rebuilds nothing. When it moves, only the docs one
 * of whose stored resolution keys (`resolution-keys.ts`, bd tea-rags-mcp-2ni6t)
 * now answers a different digest re-extract: the keys are the lookups the
 * doc's extraction made, recorded from the resolver, so every other doc would
 * resolve to the rows it already holds.
 *
 * A stored doc missing from the map (and from the children's list) is deleted
 * only when the map is known to name every file: the run covered the whole
 * corpus, or the caller says the map is the whole project tree
 * (`fileContentHashesComplete` — an incremental reindex's working-tree scan).
 * A partial map — a recompute's selected scope — does not prove a file is
 * gone. Without a map the hook processes nothing and keeps what is stored.
 *
 * Docs sub-collections (bd tea-rags-mcp-u7z8h) join the doc set: a docs-type
 * child usually runs with codegraph off, so the caller that knows the project's
 * children lists their files (`subCollectionDocFiles`) and this hook hashes
 * their markdown from disk. Their rows live in this (the parent's) DB. Every
 * listed file is a link target and part of the fingerprint like the parent's
 * own files (bd tea-rags-mcp-ymf05), so a doc linking a child's doc gets its
 * edge, and removing that doc re-extracts the docs linking it; a project
 * without such a child builds exactly as before. A listed file that cannot be
 * read is skipped and keeps its stored row.
 *
 * Doc drift (bd tea-rags-mcp-ltqx3): every completion first brings the
 * cited targets' hashes up to date (`target-body-hash.ts` — only files whose
 * content moved are rehashed), then each re-extracted doc's write carries its
 * full stamp set (`section-stamps.ts` — unchanged section text keeps its
 * stamps, so a re-extraction never clears drift). A section with no stored
 * stamp takes its first stamp from git history (`historical-baseline.ts`), so
 * drift that predates its first build still shows.
 *
 * Snapshots and GC (bd tea-rags-mcp-bwilt.2, spec §3–4): the lines behind
 * every directory and surface hash are written when the snapshot table lacks
 * them — on a complete map that includes unmoved hashes, so an older index
 * gains them without a force — always before the hashes, which go before the
 * stamps. Uncited targets are collected last, on a complete map only, on the
 * built and the fresh path alike; a run that throws never reaches it.
 *
 * Env variables (bd tea-rags-mcp-rgogz): a documented name is judged against
 * the stored reads and, once per completion, the tracked text
 * (`env-variable-inventory.ts`). Neither is part of the symbol fingerprint, so
 * every completion replays the stored `env` keys on their own and re-extracts
 * the docs whose verdict moved. The lookup precedes extraction, so a doc about
 * to re-extract offers every env-shaped word of its text.
 *
 * Reads the symbol graph, writes only its own tables. Best-effort like every
 * completion hook: a throw reaches the provider's hook runner, which logs it.
 */
import { createHash } from "node:crypto";

import type {
  CodegraphCollectionCompletionContext,
  CodegraphCollectionCompletionHook,
} from "../../../../contracts/types/codegraph-collection-completion.js";
import type {
  DocReferenceEdgeRow,
  DocReferenceFileWrite,
  DocSectionTargetStamp,
  DocTargetSnapshot,
  UncitedDocTargetDeletion,
} from "../../../../contracts/types/codegraph-storage.js";
import type { SymbolDefinition } from "../../../../contracts/types/codegraph.js";
import type { DocHistory, DocHistoryOpener } from "../../../../contracts/types/doc-history.js";
import type { DocSection, DocSectionSplitter } from "../../../../contracts/types/doc-section-splitter.js";
import type { LinguistGeneratedFiles } from "../../../../contracts/types/linguist-generated-files.js";
import type { PipelinePhaseLog } from "../../../../contracts/types/pipeline-phase-log.js";
import type { TrackedEnvNames } from "../../../../contracts/types/tracked-env-names.js";
import { isDebug } from "../../../../primitives/diagnostics/index.js";
import { fileContentHash } from "../../../../primitives/ids/index.js";
import { envSampleNamesOf } from "./env-sample-names.js";
import { judgeEnvVariableNames, readEnvVariableInventory, type EnvVariableVerdicts } from "./env-variable-inventory.js";
import { envShapedWords } from "./env-variable-mentions.js";
import { DocHistoricalBaseline, type DocHistoryBaselineStatus } from "./historical-baseline.js";
import { createDocReferenceResolver, type DocReferenceResolver } from "./mention-resolution.js";
import { everTrackedPaths } from "./path-mention.js";
import { DocResolutionKeyRecorder, envVerdictDigest, resolutionKeyDigest } from "./resolution-keys.js";
import {
  DOC_REFERENCE_REVISION,
  extractSectionReferences,
  PRIVATE_MEMBER_SURFACE_REVISION,
} from "./section-references.js";
import { DocSectionStamper, type DocStampInput } from "./section-stamper.js";
import { DOC_FILE, DocTargetHashes, isDocDriftFileTarget } from "./target-body-hash.js";
import { decodeDocTargetKey } from "./target-key.js";
import { collectUncitedDocTargets } from "./uncited-doc-targets.js";

/** Doc files per `replaceDocReferenceFiles` transaction. */
const DEFAULT_WRITE_BATCH_SIZE = 200;

export interface DocReferenceBuilderDeps {
  /** Markdown → heading sections (bootstrap, over the production markdown chunker). */
  splitter: DocSectionSplitter;
  /** One project file's text, `undefined` when it cannot be read (bootstrap, over the filesystem). */
  readProjectFile: (projectRoot: string, relPath: string) => string | undefined;
  /**
   * Whether a project path (file or directory) exists on disk (bootstrap, over
   * the filesystem) — a link to a tracked but unindexed path is not broken.
   * Absent → every path outside the indexed file set is broken.
   */
  pathExists?: (projectRoot: string, relPath: string) => boolean;
  /**
   * The project's git history (bootstrap, over the git CLI) — a new section's
   * first stamp comes from it (bd tea-rags-mcp-ltqx3, spec decision 5).
   * Absent → new sections are stamped from the current code.
   */
  history?: DocHistoryOpener;
  /**
   * The committed text of linguist-generated files (bootstrap, over the git
   * CLI): the target hashes read such a file at HEAD, as the tree view does
   * (bd tea-rags-mcp-yvicp). Absent, or a failed attribute read → the run's
   * hashes and the working copy, as before.
   */
  generatedFiles?: LinguistGeneratedFiles;
  /**
   * What tracked files say of env names (bootstrap, over the git CLI; bd
   * tea-rags-mcp-rgogz). Absent, or a call that fails → no env name is broken
   * and the stored sample names stand.
   */
  trackedEnvNames?: TrackedEnvNames;
  now?: () => number;
  writeBatchSize?: number;
  /** bd tea-rags-mcp-msbg7 — where the timing record goes; absent ⇒ stderr. */
  phaseLog?: PipelinePhaseLog;
}

/** One stored `env` resolution key, decoded. */
interface StoredEnvKey {
  docRelPath: string;
  name: string;
  answerDigest: string;
}

export type DocReferenceBuildOutcome =
  | { status: "skipped"; reason: "noContentHashes" }
  | { status: "fresh"; docsScanned: number }
  | {
      status: "built";
      fullRebuild: boolean;
      docsScanned: number;
      docsRebuilt: number;
      docsDeleted: number;
      edges: number;
      broken: number;
      /** Present when a new section needed a first stamp: from git, or `unavailable` (stamped from the current code). */
      historyBaseline?: Exclude<DocHistoryBaselineStatus, "unused">;
    };

export class DocReferenceBuilder implements CodegraphCollectionCompletionHook {
  readonly name = "doc-references";
  private readonly now: () => number;
  private readonly writeBatchSize: number;

  constructor(private readonly deps: DocReferenceBuilderDeps) {
    this.now = deps.now ?? Date.now;
    this.writeBatchSize = deps.writeBatchSize ?? DEFAULT_WRITE_BATCH_SIZE;
  }

  async onCollectionComplete({
    projectRoot,
    graphDb,
    fileContentHashes,
    runCoversCorpus,
    fileContentHashesComplete,
    subCollectionDocFiles,
  }: CodegraphCollectionCompletionContext): Promise<DocReferenceBuildOutcome> {
    const t0 = this.now();
    if (!fileContentHashes) {
      this.emitTiming({ status: "skipped", reason: "noContentHashes" });
      return { status: "skipped", reason: "noContentHashes" };
    }
    const listedChildFiles = subCollectionDocFiles ?? [];
    const subCollectionDocs = this.hashSubCollectionDocs(projectRoot, listedChildFiles);
    const docs = [...fileContentHashes, ...subCollectionDocs].filter(([relPath]) => DOC_FILE.test(relPath));
    await this.storeEnvSampleNames(projectRoot, graphDb);
    const [meta, symbols, stored, storedTargetHashes, storedSnapshotHashes, envInventory] = await Promise.all([
      graphDb.readDocReferenceMeta(),
      graphDb.listAllSymbols(),
      graphDb.storedDocReferenceFiles(),
      graphDb.listDocTargetHashes(),
      graphDb.listDocTargetSnapshotHashes(),
      readEnvVariableInventory(graphDb),
    ]);
    const linkTargetPaths = new Set([...fileContentHashes.keys(), ...listedChildFiles]);
    const symbolFingerprint = this.fingerprint(symbols, linkTargetPaths);
    const fullRebuild = meta?.revision !== DOC_REFERENCE_REVISION;
    const fingerprintMoved = !fullRebuild && meta.symbolFingerprint !== symbolFingerprint;
    const storedHashes = new Map(stored.map((row) => [row.relPath, row.contentHash]));
    // A `""` hash is a file the run knows of without its hash: never trusted as unchanged.
    const contentDirty = docs.filter(
      ([relPath, hash]) => fullRebuild || hash === "" || storedHashes.get(relPath) !== hash,
    );
    // A file a complete map or the children's list still names is not gone,
    // readable or not — an unreadable child doc keeps its row.
    const mapComplete = runCoversCorpus === true || fileContentHashesComplete === true;
    const deleted = mapComplete ? stored.filter((row) => !linkTargetPaths.has(row.relPath)) : [];
    // bd tea-rags-mcp-ltqx3: target hashes move before any section is stamped against them.
    const targets = new DocTargetHashes({
      stored: new Map(storedTargetHashes.map((row) => [row.targetKey, row.targetHash])),
      symbols,
      fileContentHashes,
      fileContentHashesComplete: mapComplete,
      readFile: (relPath) => this.deps.readProjectFile(projectRoot, relPath),
      isDocFile: (relPath) => DOC_FILE.test(relPath),
      docFilePaths: listedChildFiles,
      ...(envInventory?.complete ? { envHashOf: (name: string) => envInventory.expressionHashOf(name) } : {}),
    });
    // bd tea-rags-mcp-yvicp: a generated file's targets hash at HEAD; adopted before anything is hashed.
    const generatedChecked = new Set<string>();
    targets.adoptCommittedTexts(
      await this.committedTextsOf(
        projectRoot,
        storedTargetHashes.map((row) => {
          const target = decodeDocTargetKey(row.targetKey);
          // Neither a directory nor an env variable has a text of its own.
          return target === null || target.kind === "directory" || target.kind === "env" ? undefined : target.relPath;
        }),
        generatedChecked,
      ),
    );
    targets.refreshChangedFiles();
    // bd tea-rags-mcp-lfj89: private members left the surface; an older index rehashes every surface key once.
    const migratesSurfaceRecipe = meta !== undefined && meta.revision < PRIVATE_MEMBER_SURFACE_REVISION;
    if (migratesSurfaceRecipe) targets.refreshSurfaceKeys();
    targets.refreshDirectories();
    targets.refreshEnvKeys();
    // bd tea-rags-mcp-bwilt.2: snapshots are written on absence, so an unmoved hash gains one too.
    const snapshots = new DocTargetSnapshotWriter(new Set(storedSnapshotHashes));
    if (mapComplete) targets.backfillSnapshots(snapshots.stored);
    const storedEnvKeys = fullRebuild || envInventory === undefined ? [] : await this.storedEnvKeys(graphDb);
    const envVerdicts =
      envInventory &&
      (await judgeEnvVariableNames(
        envInventory,
        [...storedEnvKeys.map((row) => row.name), ...this.envWordsOf(projectRoot, contentDirty)],
        this.deps.trackedEnvNames,
        projectRoot,
      ));
    const docPaths = new Set(docs.map(([relPath]) => relPath));
    const envDirty = this.docsWithMovedEnvVerdicts(
      storedEnvKeys.filter((row) => docPaths.has(row.docRelPath)),
      envVerdicts,
    );
    if (!fullRebuild && !fingerprintMoved && contentDirty.length === 0 && deleted.length === 0 && envDirty.size === 0) {
      await this.writeTargetHashes(graphDb, targets, snapshots);
      const uncited = mapComplete ? await collectUncitedDocTargets(graphDb) : undefined;
      this.emitTiming({
        status: "fresh",
        docsScanned: docs.length,
        ...snapshots.timingFields(uncited),
        totalMs: this.now() - t0,
      });
      return { status: "fresh", docsScanned: docs.length };
    }

    const recorder = new DocResolutionKeyRecorder();
    const { pathExists, history } = this.deps;
    // One history per build, shared by the ever-tracked set and the historical baseline.
    let openedHistory: Promise<DocHistory | undefined> | undefined;
    const openHistory = history ? async () => (openedHistory ??= history(projectRoot)) : undefined;
    // bd tea-rags-mcp-ze483: one history pass per build, only when something resolves.
    const everTracked =
      openHistory && (contentDirty.length > 0 || fingerprintMoved || envDirty.size > 0)
        ? await this.everTrackedOf(openHistory)
        : undefined;
    // Built on first use: a deletion-only run resolves nothing.
    let resolver: DocReferenceResolver | undefined;
    const resolverNow = (): DocReferenceResolver =>
      (resolver ??= createDocReferenceResolver({
        symbols,
        filePaths: linkTargetPaths,
        ...(pathExists ? { pathExists: (relPath: string) => pathExists(projectRoot, relPath) } : {}),
        ...(everTracked ? { everTracked } : {}),
        readFile: (relPath: string) => this.deps.readProjectFile(projectRoot, relPath),
        envVerdict: (name: string) => envVerdicts?.verdictOf(name) ?? { status: "ignored" },
        onResolutionKey: recorder.hear,
      }));
    const digests = new Map<string, string>();
    const digestOf = (key: string): string => {
      let digest = digests.get(key);
      if (digest === undefined) {
        digest = resolutionKeyDigest(resolverNow(), key);
        digests.set(key, digest);
      }
      return digest;
    };
    const keyDirty = fingerprintMoved ? await this.docsWithMovedKeys(graphDb, digestOf) : new Set<string>();
    const contentDirtySet = new Set(contentDirty);
    const dirty = docs.filter((doc) => contentDirtySet.has(doc) || keyDirty.has(doc[0]) || envDirty.has(doc[0]));

    let edges = 0;
    let broken = 0;
    const baseline = openHistory ? new DocHistoricalBaseline(openHistory) : undefined;
    const stamper = new DocSectionStamper({
      targets,
      isFileTarget: (relPath) => isDocDriftFileTarget(relPath, (path) => fileContentHashes.has(path)),
      ...(baseline ? { baseline } : {}),
      ...(migratesSurfaceRecipe
        ? { previousRecipeHashOf: (targetKey: string) => targets.previousRecipeSurfaceHashOf(targetKey) }
        : {}),
    });
    for (let at = 0; at < dirty.length; at += this.writeBatchSize) {
      const chunk = dirty.slice(at, at + this.writeBatchSize);
      const previous = new Map<string, DocSectionTargetStamp[]>();
      for (const stamp of await graphDb.storedDocSectionStamps(chunk.map(([relPath]) => relPath))) {
        const ofDoc = previous.get(stamp.docRelPath) ?? [];
        ofDoc.push(stamp);
        previous.set(stamp.docRelPath, ofDoc);
      }
      const writes: DocReferenceFileWrite[] = [];
      const extractedDocs: DocStampInput[] = [];
      for (const [relPath, contentHash] of chunk) {
        const { write, sections } = await this.extractDoc(
          projectRoot,
          relPath,
          contentHash,
          resolverNow(),
          recorder,
          digestOf,
        );
        edges += write.edges.length;
        broken += write.broken.length;
        writes.push(write);
        if (sections) extractedDocs.push({ relPath, sections, previous: previous.get(relPath) ?? [] });
      }
      // A target first cited in this batch is read at HEAD too, before the stamper hashes it.
      targets.adoptCommittedTexts(
        await this.committedTextsOf(
          projectRoot,
          writes.flatMap((write) => write.edges.flatMap((edge) => (edge.kind === "env" ? [] : [edge.targetRelPath]))),
          generatedChecked,
        ),
      );
      const stamps = await stamper.stamp(extractedDocs);
      for (const write of writes) {
        const docStamps = stamps.get(write.file.relPath);
        if (docStamps) write.sectionStamps = docStamps;
      }
      await this.writeTargetHashes(graphDb, targets, snapshots);
      await graphDb.replaceDocReferenceFiles(writes);
    }
    await this.writeTargetHashes(graphDb, targets, snapshots);
    if (deleted.length > 0) await graphDb.deleteDocReferenceFiles(deleted.map((row) => row.relPath));
    await graphDb.writeDocReferenceMeta({
      revision: DOC_REFERENCE_REVISION,
      symbolFingerprint,
      builtAt: new Date(this.now()).toISOString(),
    });
    // Last, on a complete map only: every stamp of the run is written, so "uncited" is final.
    const uncited = mapComplete ? await collectUncitedDocTargets(graphDb) : undefined;

    const outcome = {
      status: "built" as const,
      fullRebuild,
      docsScanned: docs.length,
      docsRebuilt: dirty.length,
      docsDeleted: deleted.length,
      edges,
      broken,
      ...(baseline && baseline.status !== "unused" ? { historyBaseline: baseline.status } : {}),
    };
    this.emitTiming({
      ...outcome,
      fingerprintMoved,
      docsKeyDirty: keyDirty.size,
      docsEnvDirty: envDirty.size,
      ...snapshots.timingFields(uncited),
      totalMs: this.now() - t0,
    });
    return outcome;
  }

  /**
   * The docs sub-collections' markdown, hashed from disk with the run's own
   * hash (`fileContentHash`, the synchronizer's sha256) so the hash diff below
   * treats them like the parent's docs. An unreadable file is skipped, not
   * rebuilt (bd tea-rags-mcp-onfsj): a `""` hash would read dirty on every run
   * and overwrite its stored edges with an empty row. Its row stays until the
   * deletion path retires it. Non-doc files are not read.
   */
  private hashSubCollectionDocs(projectRoot: string, relPaths: readonly string[]): [string, string][] {
    const hashed: [string, string][] = [];
    for (const relPath of relPaths) {
      if (!DOC_FILE.test(relPath)) continue;
      const content = this.deps.readProjectFile(projectRoot, relPath);
      if (content !== undefined) hashed.push([relPath, fileContentHash(content)]);
    }
    return hashed;
  }

  /**
   * The committed text of each linguist-generated file among `relPaths` not
   * yet in `checked` (bd tea-rags-mcp-yvicp): ONE attribute read for them, one
   * HEAD read per generated file. A generated file HEAD lacks keeps its
   * working copy; no port, or an attribute read that fails → nothing, the
   * run's hashes stand. Doc files are never targets read here.
   */
  private async committedTextsOf(
    projectRoot: string,
    relPaths: Iterable<string | undefined>,
    checked: Set<string>,
  ): Promise<Map<string, string>> {
    const committed = new Map<string, string>();
    const { generatedFiles } = this.deps;
    if (!generatedFiles) return committed;
    const unchecked: string[] = [];
    for (const relPath of relPaths) {
      if (relPath === undefined || checked.has(relPath) || DOC_FILE.test(relPath)) continue;
      checked.add(relPath);
      unchecked.push(relPath);
    }
    if (unchecked.length === 0) return committed;
    let generated: ReadonlySet<string>;
    try {
      generated = await generatedFiles.generatedPaths(projectRoot, unchecked);
    } catch {
      return committed;
    }
    for (const relPath of unchecked) {
      if (!generated.has(relPath)) continue;
      const text = await generatedFiles.readCommittedText(projectRoot, relPath).catch(() => undefined);
      if (text !== undefined) committed.set(relPath, text);
    }
    return committed;
  }

  /**
   * The ever-tracked predicate of the project's git history (bd
   * tea-rags-mcp-ze483), from the one `lastCommitByPath` pass the historical
   * baseline shares. No history, or a pass that fails → `undefined`: dead
   * inline paths keep the defensive "broken" verdict.
   */
  private async everTrackedOf(
    openHistory: () => Promise<DocHistory | undefined>,
  ): Promise<((repoRelPath: string) => boolean) | undefined> {
    try {
      const opened = await openHistory();
      return opened ? everTrackedPaths(await opened.lastCommitByPath()) : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The stored docs one of whose resolution keys answers differently now (bd
   * tea-rags-mcp-2ni6t). A doc's key rows are replaced with its edges, so they
   * name exactly the answers its stored rows were resolved from: an unchanged
   * digest on every key means an unchanged extraction. A doc with no key rows
   * read nothing from the graph and never moves — the pre-key databases this
   * would misjudge are rebuilt whole by migration 071, which drops the meta row.
   */
  private async docsWithMovedKeys(
    graphDb: CodegraphCollectionCompletionContext["graphDb"],
    digestOf: (key: string) => string,
  ): Promise<Set<string>> {
    const moved = new Set<string>();
    for (const row of await graphDb.storedDocResolutionKeys()) {
      if (!moved.has(row.docRelPath) && digestOf(row.resolutionKey) !== row.answerDigest) moved.add(row.docRelPath);
    }
    return moved;
  }

  /** The stored docs' `env` keys, by name (bd tea-rags-mcp-rgogz). */
  private async storedEnvKeys(graphDb: CodegraphCollectionCompletionContext["graphDb"]): Promise<StoredEnvKey[]> {
    return (await graphDb.storedDocResolutionKeys("env")).flatMap(({ docRelPath, resolutionKey, answerDigest }) => {
      const [kind, name] = resolutionKey.split("\u0000");
      return kind === "env" && name ? [{ docRelPath, name, answerDigest }] : [];
    });
  }

  /** Every env-shaped word of the docs about to re-extract; an unreadable doc offers none. */
  private envWordsOf(projectRoot: string, docs: readonly [string, string][]): string[] {
    return docs.flatMap(([relPath]) => envShapedWords(this.deps.readProjectFile(projectRoot, relPath) ?? ""));
  }

  /** The stored docs citing an env name whose verdict moved: a read added or removed, or tracked text. */
  private docsWithMovedEnvVerdicts(
    storedKeys: readonly StoredEnvKey[],
    verdicts: EnvVariableVerdicts | undefined,
  ): Set<string> {
    if (!verdicts) return new Set();
    return new Set(
      storedKeys
        .filter(({ name, answerDigest }) => envVerdictDigest(verdicts.verdictOf(name)) !== answerDigest)
        .map(({ docRelPath }) => docRelPath),
    );
  }

  /**
   * Bring the stored env sample names to the tracked sample files (bd
   * tea-rags-mcp-rgogz). They are usually unindexed, so no hash says they
   * moved: read every completion, written by the store only on a difference.
   */
  private async storeEnvSampleNames(
    projectRoot: string,
    graphDb: CodegraphCollectionCompletionContext["graphDb"],
  ): Promise<void> {
    const { trackedEnvNames, readProjectFile } = this.deps;
    if (!trackedEnvNames) return;
    const files = await trackedEnvNames.sampleFiles(projectRoot).catch(() => undefined);
    if (files === undefined) return;
    await graphDb.replaceEnvSampleNames(
      files.flatMap((relPath) => envSampleNamesOf(relPath, readProjectFile(projectRoot, relPath) ?? "")),
    );
  }

  /**
   * One doc's write: every section's accepted edges and broken references, the
   * resolution keys the extraction heard with their answer digests — and its
   * sections with their accepted edges, which the batch stamps (bd
   * tea-rags-mcp-ltqx3, `section-stamper.ts`). An unreadable doc yields none.
   */
  private async extractDoc(
    projectRoot: string,
    relPath: string,
    contentHash: string,
    resolver: DocReferenceResolver,
    recorder: DocResolutionKeyRecorder,
    digestOf: (key: string) => string,
  ): Promise<{ write: DocReferenceFileWrite; sections?: { section: DocSection; edges: DocReferenceEdgeRow[] }[] }> {
    const write: DocReferenceFileWrite = { file: { relPath, contentHash }, edges: [], broken: [] };
    const content = this.deps.readProjectFile(projectRoot, relPath);
    if (content === undefined) return { write };
    const extracted: { section: DocSection; edges: DocReferenceEdgeRow[] }[] = [];
    const { keys } = await recorder.capture(async () => {
      for (const section of await this.deps.splitter.split(relPath, content)) {
        const references = extractSectionReferences(section, resolver);
        write.edges.push(...references.edges);
        write.broken.push(...references.broken);
        extracted.push({ section, edges: references.edges });
      }
    });
    write.resolutionKeys = keys.map((resolutionKey) => ({ resolutionKey, answerDigest: digestOf(resolutionKey) }));
    return { write, sections: extracted };
  }

  /**
   * Persist the snapshots computed since the last write, then the target hashes
   * moved since it (bd tea-rags-mcp-bwilt.2, spec §3: a crash leaves a
   * collectable orphan, never a hash without its snapshot); nothing → no call.
   */
  private async writeTargetHashes(
    graphDb: CodegraphCollectionCompletionContext["graphDb"],
    targets: DocTargetHashes,
    snapshots: DocTargetSnapshotWriter,
  ): Promise<void> {
    await snapshots.write(graphDb, targets.takeSnapshots());
    const { rows, removedKeys } = targets.takeWrite();
    if (rows.length > 0 || removedKeys.length > 0) await graphDb.replaceDocTargetHashes(rows, removedKeys);
  }

  /**
   * What a stored doc's rows depend on besides its own text, and nothing more
   * (bd tea-rags-mcp-onfsj): every field of a symbol row the stored resolution
   * reads — id, short name, file, schema-column flag — and the set of files a
   * link may target. A symbol's line is read only into the in-memory verdict,
   * never into a stored row, so a code edit that moves no symbol leaves the
   * fingerprint, and every stored doc, as it was.
   */
  private fingerprint(symbols: readonly SymbolDefinition[], linkTargetPaths: ReadonlySet<string>): string {
    const rows = new Set(
      symbols.map((s) => [s.symbolId, s.shortName, s.relPath, s.isSchemaColumn === true ? "1" : ""].join("\u0000")),
    );
    const files = [...linkTargetPaths].sort();
    return createHash("sha256")
      .update(JSON.stringify({ symbols: [...rows].sort(), files }))
      .digest("hex")
      .slice(0, 16);
  }

  /** One single-line `PHASE:` record per hook invocation, like the co-change hook's. */
  private emitTiming(fields: Record<string, unknown>): void {
    if (!isDebug()) return;
    if (this.deps.phaseLog) this.deps.phaseLog.phase("DOC_REFERENCES", fields);
    else console.error(`[Codegraph] PHASE: DOC_REFERENCES ${JSON.stringify(fields)}`);
  }
}

/**
 * One completion's snapshot writes (bd tea-rags-mcp-bwilt.2): only snapshots
 * the table lacks, each once per run, counted for the timing record.
 */
class DocTargetSnapshotWriter {
  private written = 0;

  constructor(readonly stored: Set<string>) {}

  async write(graphDb: CodegraphCollectionCompletionContext["graphDb"], taken: DocTargetSnapshot[]): Promise<void> {
    const absent = taken.filter((snapshot) => !this.stored.has(snapshot.hash));
    if (absent.length === 0) return;
    await graphDb.writeDocTargetSnapshots(absent);
    for (const snapshot of absent) this.stored.add(snapshot.hash);
    this.written += absent.length;
  }

  /** The timing record's snapshot and GC fields; no GC counts when the run collected nothing. */
  timingFields(uncited: UncitedDocTargetDeletion | undefined): Record<string, number> {
    return {
      snapshotsWritten: this.written,
      ...(uncited ? { uncitedTargetHashes: uncited.targetHashes, uncitedSnapshots: uncited.snapshots } : {}),
    };
  }
}

/** The family's doc-reference hook, or none when bootstrap wired no splitter (tests, codegraph-only harnesses). */
export function createDocReferenceHooks(
  deps: DocReferenceBuilderDeps | undefined,
  phaseLog?: PipelinePhaseLog,
): CodegraphCollectionCompletionHook[] {
  if (!deps) return [];
  return [new DocReferenceBuilder(phaseLog ? { ...deps, phaseLog } : deps)];
}
