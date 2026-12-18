/**
 * The doc-reference sub-graph's collection-completion hook (bd
 * tea-rags-mcp-kv08a): markdown doc sections → the code they reference, kept
 * in the `cg_doc_*` tables.
 *
 * Incremental by self-diff. The stored side is `cg_doc_files` (one content
 * hash per processed doc); the current side is the run's content-hash map.
 * A doc is re-extracted when its hash moved. Every doc is re-extracted when the
 * meta row is missing, carries another `DOC_REFERENCE_REVISION`, or another
 * fingerprint — resolutions move with the code, so the fingerprint covers the
 * code files' hashes and the set of files a link may target.
 *
 * A stored doc missing from the map is deleted only when the run covered the
 * whole corpus: an incremental or language-restricted run's map does not prove
 * a file is gone. Without a map the hook processes nothing and keeps what is
 * stored.
 *
 * Docs sub-collections (bd tea-rags-mcp-u7z8h) join the doc set: a docs-type
 * child usually runs with codegraph off, so the caller that knows the project's
 * children lists their files (`subCollectionDocFiles`) and this hook hashes
 * their markdown from disk. Their rows live in this (the parent's) DB; they
 * never join the link-target set or the fingerprint, so a project without such
 * a child builds exactly as before.
 *
 * Reads the symbol graph, writes only its own tables. Best-effort like every
 * completion hook: a throw reaches the provider's hook runner, which logs it.
 */
import { createHash } from "node:crypto";

import type {
  CodegraphCollectionCompletionContext,
  CodegraphCollectionCompletionHook,
} from "../../../../contracts/types/codegraph-collection-completion.js";
import type { DocReferenceFileWrite } from "../../../../contracts/types/codegraph-storage.js";
import type { DocSectionSplitter } from "../../../../contracts/types/doc-section-splitter.js";
import type { PipelinePhaseLog } from "../../../../contracts/types/pipeline-phase-log.js";
import { isDebug } from "../../../../primitives/diagnostics/index.js";
import { fileContentHash } from "../../../../primitives/ids/index.js";
import { createDocReferenceResolver, type DocReferenceResolver } from "./mention-resolution.js";
import { DOC_REFERENCE_REVISION, extractSectionReferences } from "./section-references.js";

/** Doc files the hook reads: markdown and MDX. */
const DOC_FILE = /\.mdx?$/iu;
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
  now?: () => number;
  writeBatchSize?: number;
  /** bd tea-rags-mcp-msbg7 — where the timing record goes; absent ⇒ stderr. */
  phaseLog?: PipelinePhaseLog;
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
    subCollectionDocFiles,
  }: CodegraphCollectionCompletionContext): Promise<DocReferenceBuildOutcome> {
    const t0 = this.now();
    if (!fileContentHashes) {
      this.emitTiming({ status: "skipped", reason: "noContentHashes" });
      return { status: "skipped", reason: "noContentHashes" };
    }
    const subCollectionDocs = this.hashSubCollectionDocs(projectRoot, subCollectionDocFiles ?? []);
    const docs = [...fileContentHashes, ...subCollectionDocs].filter(([relPath]) => DOC_FILE.test(relPath));
    const docSet = new Set(docs.map(([relPath]) => relPath));
    const [meta, codeFileHashes, stored] = await Promise.all([
      graphDb.readDocReferenceMeta(),
      graphDb.listFileContentHashes(),
      graphDb.storedDocReferenceFiles(),
    ]);
    const symbolFingerprint = this.fingerprint(codeFileHashes, fileContentHashes);
    const fullRebuild = meta?.revision !== DOC_REFERENCE_REVISION || meta.symbolFingerprint !== symbolFingerprint;
    const storedHashes = new Map(stored.map((row) => [row.relPath, row.contentHash]));
    // A `""` hash is a file the run knows of without its hash: never trusted as unchanged.
    const dirty = docs.filter(([relPath, hash]) => fullRebuild || hash === "" || storedHashes.get(relPath) !== hash);
    const deleted =
      runCoversCorpus === true
        ? stored.filter((row) => !fileContentHashes.has(row.relPath) && !docSet.has(row.relPath))
        : [];
    if (!fullRebuild && dirty.length === 0 && deleted.length === 0) {
      this.emitTiming({ status: "fresh", docsScanned: docs.length, totalMs: this.now() - t0 });
      return { status: "fresh", docsScanned: docs.length };
    }

    let edges = 0;
    let broken = 0;
    if (dirty.length > 0) {
      const { pathExists } = this.deps;
      const resolver = createDocReferenceResolver({
        symbols: await graphDb.listAllSymbols(),
        filePaths: fileContentHashes.keys(),
        ...(pathExists ? { pathExists: (relPath: string) => pathExists(projectRoot, relPath) } : {}),
      });
      let batch: DocReferenceFileWrite[] = [];
      for (const [relPath, contentHash] of dirty) {
        const write = await this.extractDoc(projectRoot, relPath, contentHash, resolver);
        edges += write.edges.length;
        broken += write.broken.length;
        batch.push(write);
        if (batch.length >= this.writeBatchSize) {
          await graphDb.replaceDocReferenceFiles(batch);
          batch = [];
        }
      }
      if (batch.length > 0) await graphDb.replaceDocReferenceFiles(batch);
    }
    if (deleted.length > 0) await graphDb.deleteDocReferenceFiles(deleted.map((row) => row.relPath));
    await graphDb.writeDocReferenceMeta({
      revision: DOC_REFERENCE_REVISION,
      symbolFingerprint,
      builtAt: new Date(this.now()).toISOString(),
    });

    const outcome = {
      status: "built" as const,
      fullRebuild,
      docsScanned: docs.length,
      docsRebuilt: dirty.length,
      docsDeleted: deleted.length,
      edges,
      broken,
    };
    this.emitTiming({ ...outcome, totalMs: this.now() - t0 });
    return outcome;
  }

  /**
   * The docs sub-collections' markdown, hashed from disk with the run's own
   * hash (`fileContentHash`, the synchronizer's sha256) so the hash diff below
   * treats them like the parent's docs. An unreadable file is `""` — known
   * without its hash, never trusted as unchanged. Non-doc files are not read.
   */
  private hashSubCollectionDocs(projectRoot: string, relPaths: readonly string[]): [string, string][] {
    return relPaths
      .filter((relPath) => DOC_FILE.test(relPath))
      .map((relPath) => {
        const content = this.deps.readProjectFile(projectRoot, relPath);
        return [relPath, content === undefined ? "" : fileContentHash(content)];
      });
  }

  /** One doc's write: every section's accepted edges and broken references. An unreadable doc yields none. */
  private async extractDoc(
    projectRoot: string,
    relPath: string,
    contentHash: string,
    resolver: DocReferenceResolver,
  ): Promise<DocReferenceFileWrite> {
    const write: DocReferenceFileWrite = { file: { relPath, contentHash }, edges: [], broken: [] };
    const content = this.deps.readProjectFile(projectRoot, relPath);
    if (content === undefined) return write;
    for (const section of await this.deps.splitter.split(relPath, content)) {
      const references = extractSectionReferences(section, resolver);
      write.edges.push(...references.edges);
      write.broken.push(...references.broken);
    }
    return write;
  }

  /**
   * What a stored doc's resolutions depend on besides its own text: every code
   * file's hash (symbols move with code) and the set of files a link may target.
   */
  private fingerprint(
    codeFileHashes: readonly { relPath: string; contentHash: string | null }[],
    fileContentHashes: ReadonlyMap<string, string>,
  ): string {
    const code = codeFileHashes.map((row) => `${row.relPath}\u0000${row.contentHash ?? ""}`).sort();
    const files = [...fileContentHashes.keys()].sort();
    return createHash("sha256").update(JSON.stringify({ code, files })).digest("hex").slice(0, 16);
  }

  /** One single-line `PHASE:` record per hook invocation, like the co-change hook's. */
  private emitTiming(fields: Record<string, unknown>): void {
    if (!isDebug()) return;
    if (this.deps.phaseLog) this.deps.phaseLog.phase("DOC_REFERENCES", fields);
    else console.error(`[Codegraph] PHASE: DOC_REFERENCES ${JSON.stringify(fields)}`);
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
