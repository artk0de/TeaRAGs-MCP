# Doc references (kv08a, narrowed): design

Bead `tea-rags-mcp-kv08a`. It narrows the associative-retrieval epic after gate
spike kv08a.1 (`research/kv08a-spike-2026-12-18/REPORT.md`). The precision gates
are in `research/kv08a-spike-2026-12-18/GATES.md`. Downstream consumer:
`tea-rags-mcp-ltqx3` (doc drift), which keeps its own locked design.

## Goal

Every index carries a persisted map from markdown doc sections to the code they
reference. It also carries the list of code-looking references in those sections
that resolve to nothing ("broken references"). Agents read the map in three
places:

- `review_changes`, through the `docReferences` section;
- `get_callers`, through the `docReferences` block;
- the prime digest line.

Not in scope:

- PPR and kNN association;
- doc-drift flags (that is ltqx3);
- the factual doc layer (`r8hme.25`);
- docs that live in a docs-type sub-collection with codegraph off (follow-up
  bead; delivered by bd tea-rags-mcp-u7z8h, decision 10).

## Decisions

1. **Where it is built.** A new `CodegraphCollectionCompletionHook`,
   `DocReferenceBuilder`, registered next to the temporal co-change hook in
   `createCodegraphTrajectories`.
   - It runs on the main thread, once per run, after graph finalize and metrics,
     so it sees the finalized `cg_symbols`.
   - It is best-effort, like every completion hook: a throw is logged and never
     fails the run.
   - It reaches `--force-enrichments codegraph` and early-return reindexes
     through the same seam.
   - It does not grow `CodegraphRunState`, `EnrichmentCoordinator` or
     `CodegraphEnrichmentProvider` (hotspots, bugFix 48–51) beyond passing one
     more context field.
2. **Inputs.** The hook context gains
   `fileContentHashes?: ReadonlyMap<string, string>`, filled from
   `EnrichmentCoordinator.runContentHashes`.
   - Markdown files are the `.md` / `.mdx` keys of that map.
   - The same map answers link-target existence for non-code files.
     `cg_symbols_files` holds code files only.
   - A stored doc file that is missing from the map counts as deleted only when
     the run covers the whole corpus (`EnrichmentRunCoverage`). Otherwise the
     hook does not delete it.
   - When the map is absent, the hook processes nothing and keeps what is
     stored.
3. **Sections.** A `DocSectionSplitter` port in `contracts/` is implemented in
   `bootstrap/` over the production `MarkdownChunker`. The trajectory domain
   must not import the chunker.
   - The hook drops code-block chunks (`metadata.language !== "markdown"`).
   - It strips the prepended breadcrumb, as the spike does in `stripBreadcrumb`.
4. **Extraction, resolution and acceptance.** Ported from the spike's pure
   functions (`scripts/lib/kv08a/doc-edges-core.ts`) into
   `domains/trajectory/codegraph/doc-references/`. The scripts then import the
   ported module, so the logic lives in one place.
   - Resolution uses an in-memory index built from `listAllSymbols()` plus the
     content-hash map for file targets.
   - Only references that pass `acceptDocReference` (GATES.md) are stored as
     edges.
   - Revision 3 (bd tea-rags-mcp-bbkic) tightened short-name resolution after
     two live misses on taxdome. A symbol id is unique per file, not per repo,
     so an id defined in several files (`Firm`: a Ruby model and a TypeScript
     prototype model) is `ambiguous` with every file as a candidate, and the
     ambiguous locality gates decide. A bare builtin type word (`String`,
     `Error`, `Promise`; one constant set) never resolves through a unique short
     name; it resolves only by its exact id and is kept only when the target is
     the one candidate under the doc's locality root. A third rule, requiring a
     bare member name to be anchored by its owner, file or directory in the same
     section, was measured and not adopted (GATES.md).
   - Revision 4 (bd tea-rags-mcp-ac9l0) narrowed what extraction reads. HTML
     comments are masked. `<…>` holding a closing tag, a self-closing tag or an
     email address is no autolink. A link whose every reading escapes the
     project root is `outside-project`, which is neither an edge nor broken. The
     doc splitter drops fenced-code chunks whatever their fence language (a
     ` ```markdown ` block used to pass as prose), keeps only ancestry in a
     merged chunk's heading path, and reads a document under the chunker's size
     floor as one section (GATES.md "Revision 4").
5. **Broken reference.** A mention that is path-shaped (a relative/repo path or
   markdown link to a repo-looking target) or a qualified symbol (`A::B`,
   `Class#m`, `Class.m`) and that resolves to no target. Bare identifiers are
   never broken references, because they are too noisy (spike funnel: 61%
   unresolved on tea-rags). External URLs and anchors-only links are ignored.
   The first live build on tea-rags stored 6045 broken rows. Classified against
   `git ls-files`, five classes of them were false, and the definition excludes
   them (revision 2):
   - **D1, file names.** A dotted mention whose last segment is a known file
     extension (`SKILL.md`, `README.md`, `foo.ts`) names a file, not a symbol.
     The extension list is one constant (`FILE_NAME_EXTENSIONS`). A slash-less
     file name works like a bare identifier: it becomes an edge only when one
     known file has that basename, and it is never broken.
   - **D2, tracked but unindexed paths.** A path that misses the indexed files
     and directories is checked on disk (`pathExists`, doc-relative and
     repo-root readings, directories included) before it counts as broken. A
     path that exists produces no edge, because its target is not indexed, and
     it is not broken either. Without the port, a miss is broken as before.
   - **D3, extensionless doc links.** `./data-model` and `../guide/intro` are
     tried as `.md`, `.mdx`, `/index.md` and `/README.md`, doc-relative first
     and then from the root. A hit is a doc→doc edge.
   - **D4, abbreviated paths.** A multi-segment path that is anchored at neither
     the doc directory nor the repo root (`domains/ingest/`) is matched as a
     path-segment suffix of the known files and directories. One match becomes
     an edge. Several matches leave the mention ambiguous, so it is neither an
     edge nor broken. Only a path that matches nothing anywhere is broken.
   - **D5, unknown containers.** A qualified symbol is broken only when its
     container (everything before the last `::`, `#` or `.`) is an in-project
     symbol, by exact qualified name or by a unique short name, and the full
     name does not resolve. Placeholders (`A::B`, `Foo#bar`) and externals
     (`Promise.all`, `ActiveRecord::QueryMethods`) are neither edges nor broken.
6. **Incremental.** Per file, the hook compares the stored `content_hash` with
   the current one and re-extracts the file when they differ.
   - The meta row holds `revision` (bumped when gate logic changes) and
     `symbolFingerprint` (a hash over `listFileContentHashes()` rows).
   - When either one changes, the hook re-extracts every doc. Resolutions move
     with code, and re-reading 1–2k markdown files costs seconds. Superseded for
     the fingerprint by decision 11; a revision change still rebuilds
     everything.
   - Deletions follow decision 2.
7. **Storage.** Migration `070-cg-doc-references`, additive DDL,
   `IF NOT EXISTS`. Table names must not use the `cg_temporal_` prefix.
   - `cg_doc_files(rel_path PK, content_hash)`
   - `cg_doc_edges(doc_rel_path, section_start, section_end, heading_path, kind, mention, target_symbol_id NULL, target_rel_path, resolution)`,
     with no secondary index: rows are thousands, scans are cheap, and
     delete+insert churn on non-unique ART indexes drifted taxdome's file-edge
     index (bd m7png)
   - `cg_doc_broken(doc_rel_path, section_start, section_end, heading_path, kind, mention)`
   - `cg_doc_meta(id PK = 1, revision, symbol_fingerprint, built_at)`
   - Per-file replace runs in one transaction, copied from
     `DuckDbTemporalSymbolCommitStore`.
   - No `codegraphSchema` bump. An empty `cg_doc_files` makes the first
     completion after the upgrade build everything.
8. **Read surfaces.**
   - **`get_callers`.** A `docReferences` block on both the symbol and the file
     responses: doc sections whose edges target the queried symbol (and, for a
     class, its members) or file.
     - The block is capped at 5 rows plus `docReferencesTotal`, and omitted when
       there are 0 rows, so existing answers stay byte-identical where no docs
       exist.
     - Row:
       `{docRelPath, headingPath, startLine, endLine, mention, resolution}`.
   - **`review_changes` section `docReferences`.** Registered in
     `REVIEW_SECTION_PROVIDERS`; the enum derives from it.
     - `referencing`: doc sections referencing files or symbols changed or
       removed by the diff. Removed or renamed symbols come from
       `readReviewChangeEdges` and the overlay. Each row is tagged `changed` or
       `removed`.
     - `brokenIntroduced`: mentions that are broken after the diff and were not
       broken in the index. They come from two places: changed `.md` files
       re-extracted from the tree, and indexed references whose target the diff
       removes.
     - `notJudged` follows the cohesion section's shape.
   - **Prime / digest.** One line when broken > 0:
     `doc references: <broken> broken in <docs> docs — review_changes(sections:["docReferences"])`.
     Data comes from a `docReferenceSummary` read inside
     `StatusModule#readCodegraphReport`, carried as `IndexStatus.docReferences`.
9. **Guidance.** Update `plugins/tea-rags/rules/guides/review.md` (section
   meaning) and `skill-choice.md` (section list), then run
   `npm run gen:agent-context` and the plugin version bump + `gen:plugins`.
   - Eval cases: one routing case (an agent asking "which docs mention X" uses
     `get_callers`) and one review case.
   - Claude ×1 by the orchestrator. Codex ×3 is owed and runs in Codex.
10. **Docs sub-collections (bd tea-rags-mcp-u7z8h).** A docs-type child usually
    runs with `CODEGRAPH_ENABLED=false`, so no hook of its own ever builds its
    markdown. The PARENT's hook covers it. `ProjectCollectionsIndexOps`
    computes, on main's run, the admitted files every `type: docs` child owns —
    the project scan matched by `compileCollectionRoute(childRouteOf(...))`, the
    matcher each child's own run scans with — over every declaration, whatever
    the run selected. The list travels as
    `IndexCollectionRun.subCollectionDocFiles` → the pipeline sets it on the
    coordinator, keyed by the project root (a routed call without it, i.e. a
    child's run, clears it) → each completion forwards it as
    `CodegraphCollectionCompletionContext.subCollectionDocFiles`. The builder
    hashes their markdown from disk with `fileContentHash` (the synchronizer's
    sha256) and adds them to the doc set; they never join the link-target set or
    the fingerprint, so a project without such a child builds byte-for-byte as
    before and `DOC_REFERENCE_REVISION` stays. Rows stay in the parent's DB, no
    schema change. A child doc gone from the list is deleted on the same
    full-coverage rule as a parent doc. Only `docs` children: a code or tests
    child that has codegraph builds its own references, and `config` / `other`
    declare no doc corpus. Main always runs first and its completion runs even
    with nothing to index, so a child-doc edit is picked up by the next project
    run; a run selecting only children (`collection: "docs"`) does not run main
    and leaves the parent's rows until the next run that does.
11. **Key-scoped re-extraction (bd tea-rags-mcp-2ni6t).** After onfsj the
    fingerprint covers the whole symbol set, so any added or renamed function
    still re-extracted every doc: 7.1 s on tea-rags' 781 docs, about 3.6 s of it
    markdown splitting and 3 s of DuckDB writes. A moved fingerprint now
    re-extracts only the docs whose resolution can have changed.
    - **Keys are recorded, not enumerated.** While a doc is extracted, the
      resolver reports every lookup it answers from graph state as a key
      (`createDocReferenceResolver`'s `onResolutionKey`): `id` and `short`
      (symbol definitions by exact id or by short name, which covers qualified
      suffix matches, owner fallbacks and the D5 container check), `file` and
      `dir` (exact and D3 page candidates), `tail` and `dirTail` (the D4 suffix
      lookups), `name` (bare file names) and `code` (whether code lies under a
      doc's locality root). An unresolved or broken mention asked its questions
      too, so it is keyed like any other mention. Extraction is a pure function
      of the doc text and those answers, which makes the key set complete by
      construction. A new lookup added to resolution is keyed the moment it goes
      through the resolver.
    - **Storage.** Migration `071-cg-doc-resolution-keys` adds
      `cg_doc_resolution_keys(doc_rel_path, resolution_key, answer_digest)`,
      keyless with no index (decision 7). Each doc's rows carry the digest of
      the answer the extraction saw (sorted candidate set, sha256/16) and are
      replaced together with its edges. Storing the digest per doc instead of in
      a shared key table keeps the invariant local: a doc's key rows always
      describe the answers its stored rows came from, and no cross-doc table has
      to be kept in step.
    - **Delta.** On a moved fingerprint the hook re-evaluates each stored key
      against the current graph (memoised per key) and re-extracts the docs with
      any digest that differs, plus the docs whose content hash moved. Nothing
      else is touched; the meta row still records the new fingerprint.
    - **Backfill.** 071 deletes the `cg_doc_meta` row. The first completion
      after the upgrade therefore takes the revision path, a full rebuild, which
      seeds every doc's keys. Otherwise docs built before 071 would hold no key
      rows and read as depending on nothing.
    - **Outside the model.** `pathExists` reads the disk, not graph state, and
      is not keyed. This matches the fingerprint before the change: a link
      target that appears on disk unindexed is picked up when its doc changes or
      on the next full rebuild.
    - **Proof.** `builder-incremental.test.ts` applies enumerated and seeded
      random mutation sequences (new and shared short names, removed
      definitions, files that resolve or disambiguate links, renames,
      schema-column flips, appearing containers, code under a locality root) and
      compares every stored row after each step with a fresh full rebuild.
      Dropping any single key kind from the delta fails it.
    - **Measured** (`scripts/bench-doc-references-incremental.ts`, synthetic 800
      docs and 4000 symbols, production splitter, scratch DuckDB, load about
      5.5): full rebuild 1.63–1.68 s; one added symbol that one doc mentions
      29–45 ms (1 doc re-extracted); one added symbol no doc mentions 23–31 ms
      (0 docs).

## Contracts (fixed for parallel work)

```ts
// contracts/types/codegraph-storage.ts
export type DocReferenceKind = "link" | "symbol";
export type DocReferenceResolution = "exact" | "unique-name" | "ambiguous";
export interface DocReferenceFileRow {
  relPath: string;
  contentHash: string;
}
export interface DocReferenceEdgeRow {
  docRelPath: string;
  sectionStart: number;
  sectionEnd: number;
  headingPath: string[];
  kind: DocReferenceKind;
  mention: string;
  targetSymbolId: string | null;
  targetRelPath: string;
  resolution: DocReferenceResolution;
}
export interface DocBrokenReferenceRow {
  docRelPath: string;
  sectionStart: number;
  sectionEnd: number;
  headingPath: string[];
  kind: DocReferenceKind;
  mention: string;
}
export interface DocReferenceMeta {
  revision: number;
  symbolFingerprint: string;
  builtAt: string;
}
export interface DocReferenceSummary {
  docFiles: number;
  edges: number;
  broken: number;
  brokenDocFiles: number;
}
export interface DocReferenceFileWrite {
  file: DocReferenceFileRow;
  edges: DocReferenceEdgeRow[];
  broken: DocBrokenReferenceRow[];
}
export interface CodegraphDocReferenceStore {
  replaceDocReferenceFiles(
    writes: readonly DocReferenceFileWrite[],
  ): Promise<void>;
  deleteDocReferenceFiles(relPaths: readonly string[]): Promise<void>;
  storedDocReferenceFiles(): Promise<DocReferenceFileRow[]>;
  readDocReferenceMeta(): Promise<DocReferenceMeta | undefined>;
  writeDocReferenceMeta(meta: DocReferenceMeta): Promise<void>;
  docReferencesToSymbols(
    symbolIds: readonly string[],
    limit: number,
  ): Promise<{ rows: DocReferenceEdgeRow[]; total: number }>;
  docReferencesToFiles(
    relPaths: readonly string[],
    limit: number,
  ): Promise<{ rows: DocReferenceEdgeRow[]; total: number }>;
  docBrokenReferences(filter: {
    docRelPaths?: readonly string[];
    limit: number;
  }): Promise<{ rows: DocBrokenReferenceRow[]; total: number }>;
  docReferenceSummary(): Promise<DocReferenceSummary>;
}
// GraphDbClient extends CodegraphDocReferenceStore (in-process and daemon proxy).

// contracts/types/doc-section-splitter.ts
export interface DocSection {
  relPath: string;
  headingPath: string[];
  startLine: number;
  endLine: number;
  text: string;
}
export interface DocSectionSplitter {
  split(relPath: string, content: string): Promise<DocSection[]>;
}

// contracts/types/codegraph-collection-completion.ts — context additions
//   fileContentHashes?: ReadonlyMap<string, string>;
//   runCoversCorpus?: boolean;
//   docSectionSplitter?: DocSectionSplitter;
//   graphDb widened with CodegraphDocReferenceStore + listAllSymbols + listFileContentHashes (read).
```

## Tasks

| Task       | Content                                                                                                                                                                                                       | Depends on |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| T1 Storage | migration 070 + twin + ledger + test; `DuckDbDocReferenceStore`; `DuckDbGraphClient` delegation; daemon protocol, op-commands, store proxy, `DaemonGraphDbClient`; test fixtures implementing `GraphDbClient` | contracts  |
| T2 Core    | `doc-references/` pure modules ported from the spike with GATES.md acceptance; spike scripts re-pointed at them; tests moved or added (no assertion rewritten)                                                | GATES.md   |
| T3 Hook    | `DocReferenceBuilder` + `createDocReferenceHooks`; context fields; provider and coordinator pass `runContentHashes` + coverage; bootstrap splitter over `MarkdownChunker`; navigator bullet                   | T1, T2     |
| T4 Review  | `docReferences` section provider, DTO, rows budget, guides, agent-context regen                                                                                                                               | contracts  |
| T5 Callers | `docReferences` block in the symbol and file branches; DTO; tool description                                                                                                                                  | contracts  |
| T6 Status  | `docReferenceSummary` in `readCodegraphReport`; `IndexStatus.docReferences`; digest line formatter                                                                                                            | contracts  |

T1, T4, T5 and T6 code against the fixed contracts above and run in parallel. T3
starts once T1 and T2 land. Plugin version bump, evals and live validation come
last.

## Acceptance (live)

- `--force-enrichments codegraph` on `tea-rags` and on `taxdome` (scoped to
  `--languages markdown` if the CLI allows it; otherwise the whole codegraph
  layer):
  - `cg_doc_*` populated, enrichment healthy;
  - hook timing logged;
  - edges, sections and broken counts reported.
- Precision: 60 stored edges per corpus sampled and labelled, with pool-weighted
  precision ≥ 90%.
- Probes on the tea-rags worktree index:
  - `get_callers` on a symbol named in a navigator returns `docReferences`.
  - A worktree edit that removes a referenced symbol makes `review_changes` list
    the referencing section and the broken reference it introduces.
  - prime shows the broken-reference line.
- Incremental: editing one doc changes only that file's rows, and an unchanged
  run rewrites nothing (timing shows a skip).
