/**
 * Codegraph storage contracts — the driver-agnostic persistence surface.
 * `GraphDbClient` is the whole of it: node / edge / symbol writes (single and
 * batched), the metric and hierarchy reads, cycle and PageRank persistence, and
 * the run-stats surface. `BulkFileUpsertEntry` / `BulkSymbolUpsertEntry` are
 * the batched call shapes; `SymbolChunkResolver` is the narrow read seam
 * `domains/explore` depends on so it never has to see the client itself.
 *
 * The top layer of the codegraph contract set — it names types from every file
 * below it and nothing names it back. Re-exported verbatim by the
 * `codegraph.ts` barrel.
 */

import type { RustcDriverStatusRecord } from "../rustc-driver-status.js";
import type {
  EnvVariableReadFact,
  FieldAccessKind,
  FieldAccessOwnerKind,
  IdentifierBoundCallee,
  IdentifierDeclarationKind,
  IdentifierTypeMultiplicity,
  IdentifierTypeSource,
  PersistedCallerArgObservation,
  PersistedIdentifierTypeSource,
} from "./codegraph-extraction.js";
import type {
  AmbiguousCallerSite,
  CalleeEdge,
  CallerEdge,
  ChunkGraphSignals,
  CycleEntry,
  CycleScope,
  EdgeKindCount,
  FileDependencyGraph,
  FileGraphMetrics,
  FileImportLookup,
  FileReexportEdge,
  FileResolveStatsWrite,
  GraphEdges,
  GraphFileNode,
  NonPublicMemberEdge,
  PersistedHierarchyDescendantDependency,
  ResolveRunStatsRow,
  ScopedCalleeTarget,
} from "./codegraph-graph.js";
import type { HierarchySnapshot, InheritanceEdge } from "./codegraph-hierarchy.js";
import type { CodegraphPass1FileAggregates } from "./codegraph-pass1.js";
import type {
  ModelEdgeApplyResult,
  ModelEdgeRow,
  ModelExternalSiteRow,
  ModelResolvedSiteCount,
  ResidualCalibrationRow,
  ResidualCallSiteRow,
  StaticSiteSampleRow,
} from "./codegraph-residual.js";
import type {
  CallableSymbolKind,
  FileScopedSymbolId,
  FileScopedSymbolRef,
  RelPath,
  SymbolDefinition,
  SymbolDefinitionKind,
  SymbolId,
  SymbolVisibilityRow,
} from "./codegraph-symbols.js";
import type {
  TemporalCochangeBuildMeta,
  TemporalCochangeGraph,
  TemporalCochangeSnapshot,
  TemporalSymbolCommitFileSnapshot,
} from "./codegraph-temporal.js";
import type { CollectionScope } from "./collection-route.js";
import type { CaseSplitPathPatterns } from "./file-classification.js";
import type { WorkingTreeGraphReader } from "./working-tree.js";

/**
 * Which `cg_pass1_aggregates` rows `GraphDbClient.listPass1Aggregates` returns.
 * `languages` narrows the read in SQL, before any slice's JSON is parsed; an
 * empty list reads nothing. `allLanguages` is for the caller that cannot know
 * the walked languages yet (the main thread of an unrestricted run) — the
 * barrier still keeps only its own families.
 */
export type Pass1AggregateReadScope =
  | { readonly kind: "languages"; readonly languages: readonly string[] }
  | { readonly kind: "allLanguages" };

/**
 * One file's worth of symbol definitions, as consumed by
 * `GraphDbClient.upsertSymbolsBulk` — the batched form of
 * `upsertSymbols(relPath, definitions)` that folds many files' worth of
 * reconciliation into a single transaction.
 */
export interface BulkSymbolUpsertEntry {
  relPath: RelPath;
  definitions: SymbolDefinition[];
}

/**
 * One file's worth of node + outgoing edges, as consumed by
 * `GraphDbClient.upsertFilesBulk` — the batched form of `upsertFile(node, edges)`
 * that folds many files' per-source-file DELETE+INSERT into a single transaction.
 */
export interface BulkFileUpsertEntry {
  node: GraphFileNode;
  edges: GraphEdges;
}

/**
 * One file's symbol → covering-chunk join, as consumed by
 * `GraphDbClient.updateSymbolChunkIdsBulk` — the batched form of
 * `updateSymbolChunkIds(relPath, chunkIds)` that folds a whole deferred chunk
 * pass into a single transaction (and, on the daemon path, a single round-trip).
 */
export interface SymbolChunkIdJoinEntry {
  relPath: RelPath;
  chunkIds: ReadonlyMap<SymbolId, string>;
}

/**
 * One `cg_identifiers` row (bd tea-rags-mcp-4p3sb.8): a declared identifier of
 * `ownerSymbolId`, with its best-known type and — for a local or field bound to
 * a call — that call's callee and its `CallRef.callText`
 * (`boundCallExpression`, the edge table's join key). Built at sink time from a
 * file's `FileExtraction`; the file is implied by the entry carrying it.
 */
export interface IdentifierRow {
  ownerSymbolId: SymbolId;
  kind: IdentifierDeclarationKind;
  name: string;
  line: number;
  typeName?: string;
  typeSource?: PersistedIdentifierTypeSource;
  /** Persisted as `type_multiplicity`; absent is written as `one` (bd tea-rags-mcp-4p3sb.26). */
  typeMultiplicity?: IdentifierTypeMultiplicity;
  boundMember?: string;
  boundReceiver?: string;
  boundCallExpression?: string;
  /**
   * Persisted as `bound_call_unwrapped` (migration 036, bd tea-rags-mcp-bjzaf):
   * whether the bound call's wrapper was consumed (`?`, `await`). Written for
   * every row with a `boundMember` — absent reads as `false` there — and NULL
   * on every other row.
   */
  boundCallUnwrapped?: boolean;
  /** Persisted as `return_wrapper` (migration 036): a `return` row's wrapper head, `IdentifierDeclaration.returnWrapper`. */
  returnWrapper?: string;
}

/** One file's identifier rows, as consumed by `GraphDbClient.replaceIdentifiersBulk`. */
export interface IdentifierReplaceEntry {
  relPath: RelPath;
  rows: readonly IdentifierRow[];
}

/**
 * One `cg_type_declarations` row (migration 038, bd tea-rags-mcp-vi0wx): a
 * `TypeDeclarationFact` as the naming lexicon persists it. Built at sink time
 * from a file's `FileExtraction`; the file is implied by the entry carrying it.
 */
export interface TypeDeclarationRow {
  /** The file's language — the column a per-language role read groups by. */
  language: string;
  typeId: string;
  /** The last segment of `typeId` — what a role's tail word is read from. */
  shortName: string;
  symbolKind: SymbolDefinitionKind;
  line: number;
  reopens: boolean;
  /** The ancestors the declaration names, in clause order; empty when it names none. */
  supertypes: readonly string[];
  /**
   * The declaration's member census, `TypeMemberCensus` (migration 040, bd
   * tea-rags-mcp-ffxfc). Both-or-neither; absent = the walker took none.
   */
  methodCount?: number;
  fieldCount?: number;
  /** The census's async instance method count (migration 050, bd tea-rags-mcp-ek2cu); absent = unknown. */
  asyncMethodCount?: number;
}

/** One file's type-declaration rows, as consumed by `GraphDbClient.replaceTypeDeclarationsBulk`. */
export interface TypeDeclarationReplaceEntry {
  relPath: RelPath;
  rows: readonly TypeDeclarationRow[];
}

/**
 * One `cg_symbols_edges_field` row (migration 049, bd tea-rags-mcp-zy6hx): the
 * `FieldAccessFact`s of one method sharing (owner kind, owner type, receiver,
 * field, access kind), counted. Built at sink time; the file is implied by the
 * entry carrying it.
 */
export interface FieldAccessRow {
  sourceSymbolId: SymbolId;
  ownerKind: FieldAccessOwnerKind;
  /** The owning type's raw name; absent when unknown (NULL column). */
  ownerType?: string;
  /** The parameter name for a `param` owner; absent otherwise (NULL column). */
  receiver?: string;
  fieldName: string;
  accessKind: FieldAccessKind;
  /** How many access sites the row aggregates — at least 1. */
  accessCount: number;
  /** The smallest 1-based line among them. */
  firstLine: number;
}

/** One file's env variable reads, as consumed by `GraphDbClient.replaceEnvVariableReadsBulk` (bd tea-rags-mcp-rgogz). */
export interface EnvVariableReadReplaceEntry {
  relPath: RelPath;
  rows: readonly EnvVariableReadFact[];
}

/** An env variable read with the file it was written for. */
export interface StoredEnvVariableRead extends EnvVariableReadFact {
  readonly relPath: RelPath;
}

/**
 * How much of the graph had its env variable reads collected. A file walked
 * before the feature existed is tracked but not covered, so
 * `coveredFiles < trackedFiles` means the read inventory is incomplete and an
 * absent name is not evidence that the code does not read it.
 */
export interface EnvVariableReadCoverage {
  /** Files the graph holds (`cg_symbols_files`). */
  readonly trackedFiles: number;
  /** Tracked files whose reads were collected, a file with none included. */
  readonly coveredFiles: number;
}

/** One name an env sample file (`.env.example`) declares. */
export interface EnvSampleNameRow {
  relPath: RelPath;
  name: string;
}

/** One file's field-access rows, as consumed by `GraphDbClient.replaceFieldAccessesBulk`. */
export interface FieldAccessReplaceEntry {
  relPath: RelPath;
  rows: readonly FieldAccessRow[];
}

/** A {@link FieldAccessRow} read back with the file it was written for. */
export interface StoredFieldAccessRow extends FieldAccessRow {
  relPath: RelPath;
}

/**
 * Files an evidence read never reads (bd tea-rags-mcp-vi0wx, spec §6.4): diff
 * mode's changed files, so a changed file is judged against the project and
 * not against the copy of itself an incremental reindex already stored.
 * Bounded by the diff cap (200 files), so it travels as a bind list; absent or
 * empty = no file is excluded.
 */
export interface IdentifierEvidenceExclusion {
  excludePaths?: readonly string[];
}

/**
 * Restricts an identifier read to rows whose file language
 * (`cg_symbols_files.language`) is one of `languages` (bd tea-rags-mcp-0qaht):
 * a draft's evidence stays within its language namespace, so Ruby locals never
 * vote on a TypeScript field. Absent = every language; empty = no rows (as
 * `readTypeNameRows` reads it). A row whose file language is unknown (no files
 * row) is kept: nothing places it in another language, and the lexicon cases
 * it as the answer's own.
 */
export interface IdentifierLanguageScope {
  languages?: readonly string[];
}

/**
 * The scope of an identifier read: the effective types asked for, optionally
 * narrowed to files under any of `pathPrefixes` (a literal rel_path prefix).
 */
export interface IdentifierTypeScopeQuery extends IdentifierEvidenceExclusion, IdentifierLanguageScope {
  types: readonly string[];
  pathPrefixes?: readonly string[];
}

/**
 * Opt-in on an identifier aggregate: split every group by its file language
 * (`cg_symbols_files.language`) and report it per row as `language`. A reader
 * that cases each row in its own language (a mixed Ruby + TypeScript project)
 * asks for it; without it rows carry no `language` key.
 */
export interface IdentifierLanguageGroupingQuery {
  groupByLanguage?: boolean;
}

/** {@link IdentifierTypeScopeQuery} for the type aggregate, which may group by file language. */
export interface IdentifierTypeAggregateQuery extends IdentifierTypeScopeQuery, IdentifierLanguageGroupingQuery {
  /**
   * Split every group by `type_multiplicity` and report it per row as
   * `typeMultiplicity` — a `Doc` value and a `Doc[]` value are judged apart
   * (bd tea-rags-mcp-4p3sb.26). Without it rows carry no `typeMultiplicity` key.
   */
  groupByMultiplicity?: boolean;
  /**
   * Report per non-`return` row `sameTypeSiblingN`: of its `n` rows, those
   * whose owner (same file, same owner symbol) binds the same type under
   * ANOTHER name in a non-`return` row — the co-occurrence that confirms a
   * QUALIFIED name (`source_node` beside `node`). A `return` row is the
   * method's name, not a value binding: it neither counts nor carries the key.
   * Without the flag no row carries it.
   */
  countSameTypeSiblings?: boolean;
  /**
   * Report per row `holders`: the group's distinct owner symbols (bd
   * tea-rags-mcp-bjfa0) — three locals of one method are one holder. Without
   * the flag no row carries it.
   */
  countHolders?: boolean;
  /**
   * Split every `return` group by its owner's declaration kind
   * (`cg_symbols.symbol_kind` of the owner symbol) and report it per `return`
   * row as `ownerKind` — a framework override METHOD's name is no convention
   * for a module-level FUNCTION (bd tea-rags-mcp-nfm4h). A value row is never
   * split and carries no key. Without the flag no row carries it.
   */
  groupByOwnerKind?: boolean;
}

/**
 * The file language of an aggregate row read with `groupByLanguage`: null for a
 * file with no `cg_symbols_files` row; absent when the read did not group.
 */
export interface IdentifierLanguageGroupedRow {
  language?: string | null;
}

/**
 * Callees asked for by `GraphDbClient.aggregateIdentifiersByCallee`. A callee
 * without `receiver` matches the member under ANY receiver, receiverless
 * included.
 */
export interface IdentifierCalleeScopeQuery
  extends IdentifierLanguageGroupingQuery, IdentifierEvidenceExclusion, IdentifierLanguageScope {
  callees: readonly IdentifierBoundCallee[];
  pathPrefixes?: readonly string[];
  /**
   * Report per row `holders`: the group's distinct owner symbols (bd
   * tea-rags-mcp-bjfa0) — three locals of one method are one holder. Without
   * the flag no row carries it.
   */
  countHolders?: boolean;
}

/**
 * One (type, kind, name, typeSource) group of the type aggregate. `typeSource`
 * is `call-return` for a row the query typed through its bound call's single
 * exact target. `exampleOwner` is the smallest owner symbolId of the group.
 */
export interface IdentifierTypeAggregateRow extends IdentifierLanguageGroupedRow {
  typeName: string;
  kind: IdentifierDeclarationKind;
  name: string;
  typeSource: IdentifierTypeSource;
  /** `cg_identifiers.type_multiplicity`, for a read that groups by it; absent otherwise. */
  typeMultiplicity?: IdentifierTypeMultiplicity;
  n: number;
  exampleOwner: SymbolId;
  /** Of `n`, the rows beside a second binding of the type — a `countSameTypeSiblings` read, non-`return` rows only. */
  sameTypeSiblingN?: number;
  /** The group's distinct owner symbols — a `countHolders` read only. */
  holders?: number;
  /**
   * A `return` row's owner kind — a `groupByOwnerKind` read only; null when the
   * owner has no `function` / `method` kind on record (indexed before the kind
   * was persisted, or no symbol row).
   */
  ownerKind?: CallableSymbolKind | null;
}

/**
 * One (callee, kind, name, persisted type) group of the callee aggregate;
 * `receiver` is null for a receiverless call. `typeName` is the rows' PERSISTED
 * type (a `finder` row carries its receiver constant) and is absent for untyped
 * rows — the callee path answers for values the type path cannot name.
 */
export interface IdentifierCalleeAggregateRow extends IdentifierLanguageGroupedRow {
  member: string;
  receiver: string | null;
  kind: IdentifierDeclarationKind;
  name: string;
  n: number;
  exampleOwner: SymbolId;
  typeName?: string;
  /** The group's distinct owner symbols — a `countHolders` read only. */
  holders?: number;
}

/** A typed `param` / `return` row of an anchor symbol. */
export interface AnchorIdentifierTypeRow {
  ownerSymbolId: SymbolId;
  kind: "param" | "return";
  typeName: string;
}

/** How many rows bind `name` to `typeName` (null: untyped even after the call-return join). */
export interface IdentifierNameTypeRow {
  name: string;
  typeName: string | null;
  n: number;
}

/** A read over every identifier row, optionally narrowed to files under any of `pathPrefixes`. */
export interface IdentifierScopeQuery extends IdentifierEvidenceExclusion, IdentifierLanguageScope {
  pathPrefixes?: readonly string[];
}

/** Names asked for by `GraphDbClient.aggregateIdentifiersByName`, scoped like {@link IdentifierScopeQuery}. */
export interface IdentifierNameScopeQuery extends IdentifierScopeQuery, IdentifierLanguageGroupingQuery {
  names: readonly string[];
  /** Report per row `holders`, the group's distinct owner symbols (bd tea-rags-mcp-bjfa0). */
  countHolders?: boolean;
}

/**
 * One (name, kind, effective type) group of the name aggregate. `typeName` is
 * null for rows untyped even after the call-return join — the rows the naming
 * lexicon's `name-inferred` stage may type.
 */
export interface IdentifierNameKindTypeRow extends IdentifierLanguageGroupedRow {
  name: string;
  kind: IdentifierDeclarationKind;
  typeName: string | null;
  /** `cg_identifiers.type_multiplicity`, for a read that groups by it; absent otherwise. */
  typeMultiplicity?: IdentifierTypeMultiplicity;
  n: number;
  exampleOwner: SymbolId;
  /** The group's distinct owner symbols — a `countHolders` read only. */
  holders?: number;
}

/**
 * The language-count read's scope: {@link IdentifierScopeQuery}, further
 * narrowed to rel_paths ending in any of `pathSuffixes` (`.rb`) — the file
 * extension a request's path pattern pins. Absent or empty → no suffix narrowing.
 */
export interface IdentifierLanguageCountQuery extends IdentifierScopeQuery {
  pathSuffixes?: readonly string[];
}

/** Identifier rows per file language (`cg_symbols_files.language`; null for a file with no files row). */
export interface IdentifierLanguageCountRow {
  language: string | null;
  n: number;
}

/** A bounded sample of the scope's evidence-carrying rows (`GraphDbClient.sampleIdentifierShapes`). */
export interface IdentifierShapeSampleQuery extends IdentifierScopeQuery, IdentifierLanguageGroupingQuery {
  /** Reservoir size in rows; a scope with fewer rows is read whole. */
  limit: number;
}

/**
 * One (kind, name, persisted type, bound callee) group of the sampled rows. A
 * sampled row carries a persisted type or a bound callee — a row with neither
 * can only classify as a role name, so it is not evidence of a convention.
 */
export interface IdentifierShapeSampleRow extends IdentifierLanguageGroupedRow {
  kind: IdentifierDeclarationKind;
  name: string;
  typeName: string | null;
  /** `cg_identifiers.type_multiplicity`, for a read that groups by it; absent otherwise. */
  typeMultiplicity?: IdentifierTypeMultiplicity;
  boundMember: string | null;
  boundReceiver: string | null;
  n: number;
}

// ── Method-name reads over cg_symbols (naming coverage for untyped methods) ──

/**
 * A read over declared method / function names (`cg_symbols`, symbol_kind
 * `method` | `function`), production files only. Constructors
 * (`initialize`, `constructor`, `__init__`) are never read.
 */
export interface MethodNameScopeQuery extends IdentifierScopeQuery, IdentifierLanguageGroupingQuery {
  nonProductionPaths: TypeNameQuery["nonProductionPaths"];
}

/**
 * Head words of multi-word method names — the leading lowercase run before `_`
 * or a capital (`update_user`, `updateUser` → `update`) — that open at least
 * `minTails` distinct noun tails (tail normalized across casings, trailing
 * `!` / `?` dropped). The candidates a language namespace's verb lexicon is
 * derived from (spec §D4a).
 */
export interface MethodHeadWordQuery extends MethodNameScopeQuery {
  minTails: number;
}

/** Noun tails more than one of `heads` opens (`load_user` and `fetch_user` contest `user`). Empty `heads` reads nothing. */
export interface MethodTailVerbQuery extends MethodNameScopeQuery {
  heads: readonly string[];
}

/** Names matching any of `patterns` (RE2, anchored by the caller). Empty `patterns` reads nothing. */
export interface MethodNamePatternQuery extends MethodNameScopeQuery {
  patterns: readonly string[];
}

/**
 * One head word of {@link MethodHeadWordQuery}: `headHolders` = distinct method
 * symbols whose name it opens, `headTails` = distinct noun tails after it,
 * `lastHolders` = distinct method symbols of two or more words whose LAST word
 * it is (`load_user`, `loadUser` → `user`), `valueCompounds` = distinct
 * compound names it opens (trailing `!` / `?` / `=` dropped) that also name a
 * value: a non-`return` `cg_identifiers` row of the same evidence scope (and
 * file language, when grouped) whose name, a leading `@` / `@@` dropped, equals
 * the compound (`media_attachment` beside `@media_attachment`).
 */
export interface MethodHeadWordRow extends IdentifierLanguageGroupedRow {
  head: string;
  headHolders: number;
  headTails: number;
  lastHolders: number;
  valueCompounds: number;
}

/**
 * One (tail, head) pair of {@link MethodTailVerbQuery}: `tail` is the
 * normalized noun tail (lowercase, no `_`), `holders` = distinct method
 * symbols, `name` = the pair's most-held spelling (ties by name).
 */
export interface MethodTailVerbRow extends IdentifierLanguageGroupedRow {
  tail: string;
  head: string;
  holders: number;
  name: string;
}

/** One method name matched by {@link MethodNamePatternQuery}; `holders` = distinct method symbols. */
export interface MethodNameRow extends IdentifierLanguageGroupedRow {
  shortName: string;
  holders: number;
}

// ── Ontology audit over cg_identifiers (bd tea-rags-mcp-4p3sb.20) ──

/** A section of the project-wide naming ontology audit ({@link GraphDbClient.readOntologyReportSections}). */
export type OntologyReportSection = "synonyms" | "homonyms" | "outliers" | "collisions";

/** How a declared name collides with a symbol the graph already holds. */
export type OntologyCollisionRule =
  /**
   * A typed value named after a type-like symbol that is neither its type nor
   * related to it by inheritance. A symbol owning a `return` row is callable,
   * not a type; a PascalCase function with no declared or inferred return type
   * still reads as one — casing is all the graph has on it.
   */
  | "namesOtherType"
  /**
   * A local named like an instance method of its owner's class, only in a
   * language whose naming descriptor declares `implicitSelf` — elsewhere a bare
   * name cannot reach the method, so nothing is shadowed.
   */
  | "shadowsMethod";

/**
 * Type names that carry no domain concept, for the files with any of
 * `extensions` (`.rb`) — one entry per language, from its naming descriptor.
 */
export interface OntologyNonConceptTypes {
  extensions: readonly string[];
  typeNames: readonly string[];
}

/** The judging thresholds of {@link OntologyReportQuery}; policy, owned by the caller. */
export interface OntologyReportThresholds {
  /** Rows a (type, kind) group or a name needs before it is judged at all. */
  minSupport: number;
  /** Synonyms: a group whose top name holds at least this share of its rows is consistent. */
  synonymDominantShareCeiling: number;
  /** Generic name: bound to at least this many distinct concept types… */
  genericMinTypes: number;
  /** …none of which holds this share of the name's rows. */
  genericMaxTopTypeShare: number;
  /** Homonyms: a type counts for a name when it holds at least this many rows… */
  homonymMinTypeRows: number;
  /** …and at least this share of the name's rows. */
  homonymMinTypeShare: number;
  /** Outliers: a group is a convention when its top name holds at least this share. */
  outlierMinDominantShare: number;
  /** `k` of the `(n/k)^2` confidence the sections rank by. */
  confidenceSupport: number;
  /** Names returned per synonym / outlier group; types per homonym, applied by the caller after its judgement. */
  namesPerItem: number;
  /**
   * Candidate (type, kind) groups read for synonyms and outliers, and candidate
   * names read for homonyms, before the caller's plural / spelling merge and
   * shape judgement narrow them to `limit`.
   */
  groupPool: number;
}

/**
 * Scope and policy of one ontology read. Rows count as evidence only when their
 * EFFECTIVE type (persisted or `call-return`) is a concept type — not a
 * `nonConceptTypes` entry of the row's language, not a single capital letter —
 * and their kind is `param`, `local` or `field`. A name bound to many types in
 * the scope is a generic candidate (thresholds); the names the caller judges
 * generic are excluded from every section.
 */
export interface OntologyReportQuery extends IdentifierEvidenceExclusion {
  /** Literal `rel_path` prefixes; empty / absent = the whole project. */
  pathPrefixes?: readonly string[];
  /** File extensions (`.rb`, lowercase) a row's file must carry — the language filter. */
  extensions?: readonly string[];
  /**
   * Only rows carrying one of these names — the naming lexicon asks whether
   * its drafts are generic without reading the project's every candidate.
   * Per-name aggregates are unchanged by it; absent = every name.
   */
  names?: readonly string[];
  nonConceptTypes: readonly OntologyNonConceptTypes[];
  /**
   * The non-production masks the scope drops — tooling directories and test
   * shapes, split by case matching (`nonProductionPathPatterns`). A field, not
   * a store constant: the per-language test shapes are owned by
   * `domains/language` and the store may run in the codegraph daemon, so the
   * caller hands them in (bd tea-rags-mcp-vjz6s).
   */
  nonProductionPaths: CaseSplitPathPatterns;
  /**
   * File extensions (lowercase, dot included) of the languages where a local
   * can shadow a method — those declaring `IdentifierNamingConvention.implicitSelf`.
   * The `shadowsMethod` collision reads only these files; empty = the rule is off.
   */
  shadowsMethodExtensions: readonly string[];
  sections: readonly OntologyReportSection[];
  /** Items per section (collisions: per rule). */
  limit: number;
  thresholds: OntologyReportThresholds;
}

/** Where one example row of an ontology finding sits. */
export interface OntologyLocationRow {
  relPath: RelPath;
  line: number;
  ownerSymbolId: SymbolId;
}

/** Rows behind a finding per effective type source; `untyped` only for `shadowsMethod` collisions. */
export type OntologyEvidenceCounts = Partial<Record<IdentifierTypeSource | "untyped", number>>;

/** One name of a group with its row count and the example row. */
export interface OntologyNameCountRow {
  name: string;
  n: number;
  example: OntologyLocationRow;
}

/** A (type, kind) group: its names, most frequent first, capped at `namesPerItem`. */
export interface OntologyTypeGroupRow {
  typeName: string;
  kind: Exclude<IdentifierDeclarationKind, "return">;
  /**
   * `cg_identifiers.type_multiplicity`, for a read that groups by it — a `Doc`
   * group and a `Doc[]` group are different roles (bd tea-rags-mcp-4p3sb.26);
   * absent otherwise.
   */
  typeMultiplicity?: IdentifierTypeMultiplicity;
  n: number;
  distinctNames: number;
  /** Share of the group's rows its top name holds. */
  dominantShare: number;
  /** Shannon entropy of the name distribution over ALL names, normalised by `ln(distinctNames)` to 0..1. */
  entropy: number;
  names: OntologyNameCountRow[];
  evidence: OntologyEvidenceCounts;
}

/** A name bound to two or more concept types, each with non-trivial support. */
export interface OntologyHomonymRow {
  name: string;
  n: number;
  /** Share of the name's rows its most frequent type holds. */
  topTypeShare: number;
  types: { typeName: string; n: number; example: OntologyLocationRow }[];
  evidence: OntologyEvidenceCounts;
}

/** A declared name that collides with a symbol short name. */
export interface OntologyCollisionRow {
  rule: OntologyCollisionRule;
  name: string;
  /** The collided symbol: a type-like short name (`namesOtherType`) or the method's symbolId (`shadowsMethod`). */
  symbol: string;
  /** The declared type — always set for `namesOtherType`, absent for `shadowsMethod`. */
  typeName?: string;
  n: number;
  example: OntologyLocationRow;
  evidence: OntologyEvidenceCounts;
}

/** One type a generic-name candidate is bound to; `relPath` is an example file, for the language casing. */
export interface OntologyGenericNameTypeRow {
  typeName: string;
  n: number;
  relPath: string;
}

/**
 * A generic-name candidate — generic by type count alone. The caller drops the
 * types the name spells (`form` over `ActionForm`, `ClientForm`), keeps it only
 * when the unrelated types still make it generic, and passes the names it kept
 * to {@link GraphDbClient.readOntologyReportSections} as the exclusion.
 */
export interface OntologyGenericNameRow {
  name: string;
  typeCount: number;
  n: number;
  /** Every type the name is bound to, largest first. */
  types: OntologyGenericNameTypeRow[];
}

/** What {@link GraphDbClient.readOntologyReportSummary} read. */
export interface OntologyReportSummaryRows {
  /** Whole-table counts, unscoped — `identifierRows: 0` beside `symbolRows > 0` is an index predating the table. */
  totals: { identifierRows: number; symbolRows: number };
  /** Generic-name candidates — `genericNames.length`. */
  genericNameCount: number;
  /** Every generic-name candidate of the scope, most frequent first, uncapped: the caller judges and caps them. */
  genericNames: OntologyGenericNameRow[];
}

/** What {@link GraphDbClient.readOntologyReportSections} read; a section is present only when requested. */
export interface OntologyReportSectionRows {
  /** Concept-typed rows of the scope minus the excluded generic names — the evidence every section draws from. */
  evidenceRows: number;
  synonyms?: OntologyTypeGroupRow[];
  /** Candidate names (up to `groupPool`, every qualifying type); the caller judges and caps them. */
  homonyms?: OntologyHomonymRow[];
  /** Candidate groups (a dominant name exists); the caller judges shapes. */
  outlierGroups?: OntologyTypeGroupRow[];
  collisions?: OntologyCollisionRow[];
}

/** Both phases of one ontology read, as the caller assembles them. */
export type OntologyReportRows = OntologyReportSummaryRows & OntologyReportSectionRows;

/**
 * The scope of {@link GraphDbClient.readTypeNameRows} (bd tea-rags-mcp-vi0wx):
 * the type-level symbols the naming lexicon derives type roles from.
 */
export interface TypeNameQuery {
  /** Literal `rel_path` prefixes, as {@link OntologyReportQuery.pathPrefixes}; empty = the whole project. */
  pathPrefixes: readonly string[];
  /**
   * Files whose rows are never read — diff mode's changed files, so a draft is
   * judged against the project and not against itself. Bounded by the diff cap
   * (200 files), so it travels as a bind list.
   */
  excludePaths?: readonly string[];
  /** The symbol kinds to read — the type-level ones. A row of unknown kind (`NULL`, pre-035) is never read. */
  kinds: readonly SymbolDefinitionKind[];
  /**
   * The file languages to read (bd tea-rags-mcp-icuxg) — one type namespace, so
   * a draft is never judged against a namesake it could not collide with.
   * Absent = every language.
   */
  languages?: readonly string[];
  /** The non-production masks the scope drops, as {@link OntologyReportQuery.nonProductionPaths}. */
  nonProductionPaths: CaseSplitPathPatterns;
}

/** One type-level symbol with its inheritance ancestors (`ancestor_fq_name`, declaration order). */
export interface TypeNameRow {
  symbolId: string;
  relPath: string;
  shortName: string;
  symbolKind: SymbolDefinitionKind;
  ancestors: readonly string[];
  /**
   * The declared SUPERCLASS as written (`class X < Base`, a class's
   * `extends`) — the one ancestor naming what KIND the type is (bd
   * tea-rags-mcp-xb669.6). Absent for a module, an interface, or a class
   * naming none. Mixins (`include` / `prepend`) and implemented interfaces
   * appear in `ancestors` only: a capability, not a kind.
   */
  superclass?: string;
  /**
   * How many of the TYPE's members are methods and how many are fields (bd
   * tea-rags-mcp-ffxfc): the sum over every production declaration of the same
   * language and type id — a Ruby class body re-opened in another file, a
   * re-opening that adds members — so every row of one type carries the same
   * pair. Both-or-neither; absent = unknown, no declaration of the type carries
   * a census (an index written before migration 040, a walker that takes none).
   */
  methodCount?: number;
  fieldCount?: number;
  /**
   * How many of the TYPE's instance methods are async (bd tea-rags-mcp-ek2cu),
   * summed like the census over its production declarations. Absent = unknown:
   * some declaration of the type carries no count (an interface, a language
   * whose census takes none, an index written before migration 050).
   */
  asyncMethodCount?: number;
  /**
   * The type's callables in the symbol table by how they are called (bd
   * tea-rags-mcp-4vj2u): `Type#m` — on an instance (a mixin's or an object's
   * methods) — against `Type.m` — on the type itself (`class << self`,
   * `def self.m`, a `static`). A type with singleton callables only is a
   * namespace of functions, whatever its name says. Both-or-neither; absent
   * when the symbol table holds no callable of the type. The constructor
   * (`#constructor`, `#initialize`) builds the instance and is not counted
   * (bd tea-rags-mcp-ek2cu).
   */
  instanceMethodCount?: number;
  singletonMethodCount?: number;
}

/**
 * Resolved location of a symbol's covering Qdrant chunk. Returned by
 * `GraphDbClient.findSymbolChunk` — null when no chunk_id has been
 * backfilled for the symbol yet.
 */
export interface SymbolChunkLocation {
  relPath: RelPath;
  chunkId: string;
}

/**
 * One id of a batched covering-chunk read (`GraphDbClient.findSymbolChunks`,
 * bd tea-rags-mcp-4qdj0): the id as asked and its location, `null` where the
 * per-id read answers null. A plain array on the daemon wire — no Map.
 */
export interface SymbolChunkLocationEntry {
  symbolId: SymbolId;
  location: SymbolChunkLocation | null;
}

/**
 * A symbol's walker range (1-based, inclusive) — the input of the chunk-owner
 * rule every producer of `codegraph.symbols.chunk.*` settles through (bd
 * tea-rags-mcp-9i2ow, 39xca.2). Persisted as `cg_symbols.start_line` /
 * `end_line` (migration 024) and read back by
 * {@link GraphDbClient.getSymbolLineRangesBulk}.
 */
export interface SymbolLineRange {
  symbolId: SymbolId;
  startLine: number;
  endLine: number;
}

/**
 * What `cg_symbols` holds for one file's symbol ranges: every ranged row, and
 * how many rows carry a NULL range (written before migration 024). The count is
 * what tells "rows the chunk-owner rule cannot place" from "no rows at all" — a
 * file with no row is absent from the read — and the two settle differently
 * (bd tea-rags-mcp-39xca.2).
 */
export interface PersistedSymbolLineRanges {
  ranges: SymbolLineRange[];
  rowsWithoutRanges: number;
}

/**
 * Narrow read seam for the find_symbol codegraph fallback (0rskm). Lives in
 * contracts so domains/explore can depend on it without importing api/internal
 * or adapters. Implemented by GraphFacade (adapted to a bare collectionName in
 * bootstrap). Undefined injection = codegraph disabled = fallback no-op.
 * `readTreeGraph` — the request's working-tree graph (WTO-7): when it answers
 * `built`, the lookup reads the tree's graph instead of the index's.
 */
export interface SymbolChunkResolver {
  resolveSymbolChunk: (
    collectionName: string,
    symbolId: SymbolId,
    readTreeGraph?: WorkingTreeGraphReader,
  ) => Promise<SymbolChunkLocation | null>;
  /**
   * {@link resolveSymbolChunk} for many ids in one codegraph read (bd
   * tea-rags-mcp-4qdj0) — a find_symbol batch prefetches its probe ids with
   * it. Every asked id is a key; each value is what the per-id call answers.
   * Optional: absent, a batch resolves per id.
   */
  resolveSymbolChunks?: (
    collectionName: string,
    symbolIds: readonly SymbolId[],
    readTreeGraph?: WorkingTreeGraphReader,
  ) => Promise<ReadonlyMap<SymbolId, SymbolChunkLocation | null>>;
  /**
   * The symbol line ranges the WORKING TREE's graph holds for `relPaths` (live
   * D1, bd tea-rags-mcp-xi2r9) — where the tree defines its symbols. A tree
   * graph carries no chunk id for a delta file's symbol (chunk ids are the
   * index's), so find_symbol places a collapsed symbol of a changed file on the
   * tree's own rows by line instead. `null` when the tree graph is not built:
   * the index graph's ranges describe another commit and are never answered
   * for a changed file. Optional: absent, the hop reads chunk ids only.
   */
  readTreeSymbolLineRanges?: (
    collectionName: string,
    relPaths: readonly RelPath[],
    readTreeGraph: WorkingTreeGraphReader,
  ) => Promise<ReadonlyMap<RelPath, PersistedSymbolLineRanges> | null>;
}

/**
 * The read seam the find_symbol outline uses to show each member's DECLARED
 * visibility (bd tea-rags-mcp-sqqkz) — one batched read per outline response.
 * May throw when the graph exists but cannot be read; the outline degrades to
 * its undecorated form. Absent when codegraph is disabled. `readTreeGraph` as
 * for {@link SymbolChunkResolver}.
 */
export interface SymbolVisibilityResolver {
  resolveSymbolVisibilities: (
    collectionName: string,
    symbolIds: readonly SymbolId[],
    readTreeGraph?: WorkingTreeGraphReader,
  ) => Promise<SymbolVisibilityRow[]>;
}

/**
 * The read seam the find_symbol class outline uses to list each container's
 * DIRECT ancestors (bd tea-rags-mcp-82cot) — one batched read per outline
 * response, rows in MRO order per container, keyed by `sourceFqName`. May throw
 * when the graph exists but cannot be read; the outline degrades to its
 * undecorated form. Absent when codegraph is disabled. `readTreeGraph` as for
 * {@link SymbolChunkResolver}.
 */
export interface ContainerAncestorResolver {
  resolveContainerAncestors: (
    collectionName: string,
    symbolIds: readonly SymbolId[],
    readTreeGraph?: WorkingTreeGraphReader,
  ) => Promise<InheritanceEdge[]>;
}

/**
 * One symbol whose derived codegraph signals moved since the previous run's
 * baseline (bd tea-rags-mcp-a2ddb). Carries the FILE as well as the symbol
 * because the payload is addressed per file's Qdrant points — a bare
 * `symbolId` is unique per file, not per repository, so it cannot name the
 * points to rewrite on its own.
 */
export interface ChangedSymbolSignal {
  relPath: RelPath;
  symbolId: SymbolId;
}

/** One file whose derived file-level codegraph signals moved since the baseline. */
export interface ChangedFileSignal {
  relPath: RelPath;
}

/**
 * Why the symbols of one {@link CodegraphSignalDrift} moved (bd
 * tea-rags-mcp-g0qzg). The first three add up to `symbols.length`; the last
 * counts symbols that are NOT in the diff, whose rank moved but stayed within
 * the relative tolerance.
 */
export interface SymbolSignalDriftTally {
  absentFromBaseline: number;
  /** Fan moved, whatever the rank did. */
  movedByFan: number;
  movedByRankOnly: number;
  rankHeldBack: number;
}

/**
 * What {@link GraphDbClient.diffSymbolSignals} found: the symbols and the files
 * whose derived signals differ from the baseline the last successful payload
 * heal recorded. Both halves are plain arrays rather than Maps or Sets so the
 * shape survives the daemon's JSON round trip.
 */
export interface CodegraphSignalDrift {
  symbols: ChangedSymbolSignal[];
  files: ChangedFileSignal[];
  /** For the log only. Absent when every count is zero, and from an older daemon. */
  symbolTally?: SymbolSignalDriftTally;
}

/**
 * Size of a graph store as the compaction decision reads it (bd
 * tea-rags-mcp-dvzdm): the rows every table answers to `count(*)`, the row
 * versions its storage still holds (live plus deleted-but-unreclaimed), and the
 * file's bytes on disk.
 */
export interface CodegraphStorageFootprint {
  liveRows: number;
  storedRows: number;
  fileBytes: number;
}

/**
 * How one {@link GraphDbClient.compactStorage} call settled. Plain data, so it
 * survives the daemon's JSON round trip.
 *
 * - `belowThreshold` — the store is small, or mostly live rows; nothing to gain.
 * - `streamOpen` — a stream was reading the file on its own connection; the
 *   next run tries again.
 * - `unsupported` — a daemon from a build that predates the operation.
 */
export type CodegraphStorageCompactionOutcome =
  | {
      readonly kind: "skipped";
      readonly reason: "belowThreshold" | "streamOpen" | "unsupported";
      readonly footprint?: CodegraphStorageFootprint;
    }
  | {
      readonly kind: "compacted";
      readonly bytesBefore: number;
      readonly bytesAfter: number;
      readonly liveRows: number;
      readonly storedRows: number;
      readonly durationMs: number;
    };

/**
 * One working-tree file edge of one diff-scoped review (bd
 * tea-rags-mcp-89k7k.1.2): the changed file imports/knows the target file.
 * Lived in the slice-A overlay module (`api/internal/ops/review-edge-overlay`)
 * until the persistence slice needed it too — the adapters layer may not
 * import api, so the shared shape belongs here, beside the other
 * {@link GraphDbClient} call shapes.
 *
 * The export-name fields (bd tea-rags-mcp-89k7k.1.6) mirror
 * `FileEdgeExportNames` with the same absence semantics: absent = not
 * recorded, never read as "names nothing". They are in-memory judgement input
 * for the diff detectors only — the review edge store persists source and
 * target alone, so neither field round-trips a table.
 */
export interface ReviewFileEdge {
  sourceRelPath: string;
  targetRelPath: string;
  /** The names this edge's import statements take from the target's export surface, unioned per target. */
  importedExportNames?: string[];
  /** The names this edge's statements re-export out of the target — the facade-contract detector's supply side. */
  reexportedExportNames?: string[];
  /** Exposed → forwarded name table when the re-export renames (bd tea-rags-mcp-zl3so); read via `exposedReexportNames`. */
  reexportedExportBindings?: Record<string, string>;
  /** Set when only the type-only channel reaches the target; absent = a runtime reference exists. */
  typeOnly?: true;
  /** Set when no import statement names the target, so the declared boundaries never judge the edge. */
  withoutImportText?: true;
}

/**
 * Lifecycle and upkeep of one collection's graph store: open/close, WAL
 * checkpoint, compaction, snapshot export, index rebuild, and the resolve-stats
 * rows a run records about itself. Part of {@link GraphDbClient}.
 */
export interface CodegraphStorageMaintenance {
  init: () => Promise<void>;
  close: () => Promise<void>;

  /** Returns true if at least one row exists in `cg_symbols_files`. Used
   *  by drift detection. */
  hasData: () => Promise<boolean>;

  /**
   * Drop and recreate `cg_symbols_edges_file`'s `target_rel_path` secondary
   * index in place (tea-rags-mcp-wgt19). That index earns its cost on read
   * (`getFanIn`, once per file during enrichment) but is exposed to the same
   * ART-drift class 019 removed from other tables: a run dying mid-write
   * (killed daemon, invalidated database, aborted pass — all recurring here)
   * can leave it answering a scoped `DELETE ... WHERE target_rel_path`-style
   * filter pushdown with stale results, so a later per-file DELETE silently
   * matches nothing while the row it was meant to clear is still present, and
   * the following INSERT collides with it — live-reproduced as a daemon-
   * killing native FatalException against taxdome. 019 kept this index rather
   * than dropping it outright because removing it costs every `getFanIn` call
   * a full scan; rebuilding it periodically during a long write-heavy pass
   * keeps that read-time win while bounding how long drift has to accumulate
   * before it is corrected. Call cadence is the caller's choice — the graph
   * finalizer's own `checkpoint()` is a natural one, since a run short enough
   * to never checkpoint is also too short to have meaningfully drifted.
   */
  rebuildEdgeFileTargetIndex: () => Promise<void>;

  // ── Resolve-stats surface (bd tea-rags-mcp-j431) ──
  /**
   * Replace the legacy `cg_run_stats` rows of every language the supplied
   * breakdown names. Overwrite (not merge) per language: stale kinds from a
   * prior run must not survive, and a language absent from `rows` is untouched.
   * A whole-corpus measurement — the codegraph provider calls it only for runs
   * that resolved a language's whole corpus (bd tea-rags-mcp-xpmwg); it is read
   * only for languages {@link recordFileResolveStats} has not yet covered.
   */
  recordRunStats: (rows: ResolveRunStatsRow[]) => Promise<void>;
  /**
   * Persist one run's per-file resolve tallies (bd tea-rags-mcp-xpmwg) in ONE
   * transaction: each named file's `cg_file_resolve_stats` rows become exactly
   * the rows its entry carries (an empty entry clears them), every other file's
   * rows are untouched, and `completeLanguages` is recorded as covered. Deleting
   * a file (`removeFile`) drops its rows. A write naming no file and no language
   * is a no-op.
   */
  recordFileResolveStats: (write: FileResolveStatsWrite) => Promise<void>;
  /**
   * Read the persisted per-(language, receiver-kind) resolve breakdown, ordered
   * by language then receiver kind. A language a whole-corpus run has covered is
   * the SUM of its per-file tallies; every other language reads its legacy
   * `cg_run_stats` rows. Empty array before any run is recorded. Routed through
   * the daemon proxy so MCP clients can read it without holding the DuckDB lock.
   */
  getRunStats: () => Promise<ResolveRunStatsRow[]>;
  /**
   * Replace the collection's rustc call-site driver status (bd s3i8m) with the
   * one a codegraph run that resolved Rust reported. At most one record.
   */
  recordRustcDriverStatus: (record: RustcDriverStatusRecord) => Promise<void>;
  /**
   * The last recorded rustc driver status; null when no run that resolved Rust
   * recorded one. Routed through the daemon proxy like {@link getRunStats}.
   */
  getRustcDriverStatus: () => Promise<RustcDriverStatusRecord | null>;
  /**
   * Count emitted method edges grouped by `edge_kind` (exact / cone / poly-base
   * / dynamic / registry). The exact-vs-fan-out split is a precision-confidence
   * signal: `exact` edges are pinned to a single target, the rest are
   * over-approximations with confidence < 1. Routed through the daemon proxy.
   */
  getEdgeKindDistribution: () => Promise<EdgeKindCount[]>;

  /**
   * Flush the WAL to the main database file. Slice 2 streaming
   * pass-2 issues this every N files so the WAL does not grow
   * unbounded during a long indexing pass. Idempotent — a no-op
   * checkpoint when the WAL is empty is cheap.
   */
  checkpoint: () => Promise<void>;

  /**
   * Rewrite the store without the dead row versions it keeps, when enough of
   * it is dead to be worth the cost (bd tea-rags-mcp-dvzdm). The call is safe
   * to issue after every run: below the threshold it only measures.
   *
   * Concurrent calls on the same store wait for it rather than fail, and the
   * client stays usable afterwards. A failure leaves the previous store intact
   * and is reported as a typed error; nothing is lost by retrying on a later run.
   */
  compactStorage: () => Promise<CodegraphStorageCompactionOutcome>;

  /**
   * Write a consistent copy of the whole store to `targetPath`, a standalone
   * database file a separate client can open read-write (bd
   * tea-rags-mcp-xi2r9) — the base a working-tree graph is built on. The copy
   * holds every committed row, including those not yet checkpointed, and lands
   * at the target atomically: a reader of `targetPath` sees the previous file
   * or the complete new one, never a partial copy. The live store is left
   * exactly as it was.
   *
   * A failure — including a store host that cannot export — rejects with a
   * typed error; nothing is left at `targetPath` that was not there before.
   */
  exportSnapshot: (targetPath: string) => Promise<void>;
}

/**
 * File rows, their outgoing edges, and the persisted symbol table keyed by
 * `(relPath, symbolId)` — the per-file write path plus its read-backs (chunk
 * join, visibility, line ranges, pass-1 aggregates). Part of {@link GraphDbClient}.
 */
export interface CodegraphSymbolFileStore {
  /** Atomic upsert of file row + all outgoing edges. Used by the streaming
   *  write path. */
  upsertFile: (node: GraphFileNode, edges: GraphEdges) => Promise<void>;

  /** Batched `upsertFile`: fold M files' node + edge writes into ONE
   *  transaction (and, on the daemon, one IPC round-trip). Each file keeps its
   *  own per-`source_rel_path` DELETE+INSERT (last-wins), so the persisted rows
   *  are identical to calling `upsertFile` per file. Empty batch is a no-op. */
  upsertFilesBulk: (entries: readonly BulkFileUpsertEntry[]) => Promise<void>;

  /** Used by incremental reindex when a file is removed from disk. */
  removeFile: (relPath: RelPath) => Promise<void>;

  /** Set-based {@link removeFile} for a deletion batch (bd tea-rags-mcp-b4drg):
   *  removes exactly the union of `removeFile(p)` over `relPaths`, in ONE
   *  transaction (and, on the daemon, one IPC round-trip). Called by
   *  `handleDeletedPaths`. Duplicates and unknown paths are tolerated; an empty
   *  list is a no-op. */
  removeFiles: (relPaths: readonly RelPath[]) => Promise<void>;

  // ── Symbol-table persistence (Slice 2 / A4c) ──
  // The in-memory GlobalSymbolTable needs a disk-backed copy so cold
  // starts and partial reindexes can hydrate without re-walking every
  // file in the repo. Persistence is keyed by `(relPath, symbolId)`
  // exactly like the in-memory map.

  /** Atomic replacement of all symbols for a file, reconciled as a row diff
   *  inside one transaction. Idempotent: empty `definitions` clears the file,
   *  and a re-walk producing the rows already on disk touches nothing. */
  upsertSymbols: (relPath: RelPath, definitions: SymbolDefinition[]) => Promise<void>;

  /** Batched form of {@link upsertSymbols}: one transaction reconciling every
   *  relPath the batch names against the rows it carries. Same per-file
   *  semantics; empty entries is a no-op. If `entries` carries more than one
   *  entry for the same `relPath`, the last one wins — == calling
   *  `upsertSymbols` sequentially for that path.
   *
   *  A symbol's `chunk_id` is NOT part of the reconciliation: an unchanged row
   *  keeps the join {@link updateSymbolChunkIdsBulk} wrote, and retiring a stale
   *  one is that call's job. */
  upsertSymbolsBulk: (entries: BulkSymbolUpsertEntry[]) => Promise<void>;

  /** Drop all persisted symbols for a file. Called by `handleDeletedPaths`. */
  removeSymbolsForFile: (relPath: RelPath) => Promise<void>;

  /** Bulk read for bootstrap hydration. Returns every persisted symbol
   *  definition; consumer is expected to feed them through
   *  `GlobalSymbolTable.hydrate`. */
  listAllSymbols: () => Promise<SymbolDefinition[]>;

  /**
   * The persisted per-file pass-1 aggregate rows of the languages `scope`
   * names (bd tea-rags-mcp-znxg8).
   *
   * Read ONCE per run, at the pass-1→pass-2 barrier, so `CodegraphRunState` can
   * absorb the ancestry and self-dispatch facts of files this run did NOT walk.
   * Without it an incremental run resolves against a complete symbol table and a
   * batch-sized registry, which does not merely under-resolve — it mis-resolves,
   * degrading concrete service entry calls onto the shared template they
   * inherit from.
   *
   * Scoped because the rows of a language no walked family reads are pure cost:
   * a TypeScript-only recompute on taxdome parsed and held 9,184 Ruby slices.
   * Array rather than Map so it survives the daemon's JSON round trip.
   */
  listPass1Aggregates: (scope: Pass1AggregateReadScope) => Promise<CodegraphPass1FileAggregates[]>;

  /**
   * The persisted hierarchy dependencies of `scope`'s languages (bd
   * tea-rags-mcp-7t2ee): per source file, which types' descendant sets its
   * resolution read and what it read. The pass-1→pass-2 barrier compares each
   * against the run's current hierarchy and re-resolves the files whose answer
   * moved. Scoped exactly like {@link listPass1Aggregates}, by the language of
   * the SOURCE file.
   */
  listHierarchyDependencies: (scope: Pass1AggregateReadScope) => Promise<PersistedHierarchyDescendantDependency[]>;

  /**
   * Before `relPaths` are removed (bd tea-rags-mcp-7t2ee): clear the content
   * hash of every OTHER file whose recorded hierarchy dependency lists a type
   * one of `relPaths` declares, so the drift repair re-extracts — and pass-2
   * re-resolves — the callers whose cone lost a member. A deletion-only run
   * opens no barrier, so this is the only place the removal can reach them.
   * Called by `handleDeletedPaths` BEFORE the base rows go, like
   * {@link pruneDerivedForDeletedFiles}.
   */
  invalidateHierarchyDependentsOfDeletedFiles: (relPaths: readonly RelPath[]) => Promise<void>;

  /**
   * The persisted caller observations of `scope`'s languages (bd
   * tea-rags-mcp-2m83f.49), in (file, site) order: what each file passes to its
   * exact-edge callees. The caller-parameter pass folds the rows of every file
   * the run does not walk with its fresh observations. Scoped like
   * {@link listHierarchyDependencies}.
   */
  listCallerParamObservations: (scope: Pass1AggregateReadScope) => Promise<PersistedCallerArgObservation[]>;

  /**
   * Before `relPaths` are removed (bd tea-rags-mcp-2m83f.49): clear the content
   * hash of every OTHER file declaring a callee one of `relPaths` observed, so
   * the drift repair re-resolves it without that caller's evidence. Called by
   * `handleDeletedPaths` before the base rows go.
   */
  invalidateCallerParamDependentsOfDeletedFiles: (relPaths: readonly RelPath[]) => Promise<void>;

  /**
   * Every file row with the content hash persisted alongside it, `null` where
   * the row predates the column (bd tea-rags-mcp-6goqa). The repair check diffs
   * this against the run's current hashes to decide what must be re-extracted.
   *
   * Returns an array rather than a Map because the daemon proxies this over
   * JSON, where a Map does not survive the round trip.
   */
  listFileContentHashes: () => Promise<{ relPath: RelPath; contentHash: string | null }[]>;

  /**
   * REPLACE the covering-chunk reference for the symbols of one file. UPDATE-
   * only — never rewrites identity columns. Keyed by symbolId; a symbol of that
   * file absent from the map ends with chunk_id NULL, so a stale join cannot
   * outlive the chunk it pointed at. Written in the codegraph deferred chunk
   * pass once chunk ids exist.
   */
  updateSymbolChunkIds: (relPath: RelPath, chunkIds: ReadonlyMap<SymbolId, string>) => Promise<void>;

  /**
   * Batched form of {@link updateSymbolChunkIds}: the whole deferred chunk
   * pass in ONE transaction of chunked set-based statements, instead of one
   * transaction (and one daemon round-trip) per file.
   *
   * Replace semantics apply per file the entries NAME: those files' chunk_id is
   * cleared, then the collected mapping applied, both inside the one
   * transaction. A file no entry names is untouched. Naming a file with an
   * empty map therefore means "re-derived, nothing covers it" and clears it.
   * Empty entries is a no-op; when one call carries the same (relPath,
   * symbolId) twice the LAST value wins.
   */
  updateSymbolChunkIdsBulk: (entries: readonly SymbolChunkIdJoinEntry[]) => Promise<void>;

  /**
   * Resolve a symbol to its covering Qdrant chunk. Indexed lookup by
   * symbol_id. Returns null when no row matches OR the row's chunk_id is NULL
   * (symbol exists but no covering chunk was recorded). Used by the
   * find_symbol codegraph fallback (0rskm) and promotable to primary (q383b).
   */
  findSymbolChunk: (symbolId: SymbolId) => Promise<SymbolChunkLocation | null>;

  /**
   * {@link findSymbolChunk} for many ids in one read (bd tea-rags-mcp-4qdj0):
   * one entry per distinct id, in first-asked order, each answered exactly as
   * the per-id read answers it.
   */
  findSymbolChunks: (symbolIds: readonly SymbolId[]) => Promise<SymbolChunkLocationEntry[]>;

  /**
   * Declared visibility of every `cg_symbols` definition whose symbolId is in
   * `symbolIds` — namesakes in other files included, so the caller joins by
   * (relPath, symbolId). A NULL column is returned as `null` (unknown); an id
   * with no definition is absent. One batched read (bd tea-rags-mcp-sqqkz).
   */
  getSymbolVisibilities: (symbolIds: readonly SymbolId[]) => Promise<SymbolVisibilityRow[]>;
  /**
   * Distinct symbolIds of the `cg_symbols` definitions whose `short_name` is
   * `shortName`, ordered by symbolId, at most `limit` — the suggestions a graph
   * tool offers for an id the graph does not hold (agent turn economy N6).
   */
  lookupSymbolIdsByShortName: (shortName: string, limit: number) => Promise<SymbolId[]>;
  /**
   * Distinct DIRECT members of a container (bd tea-rags-mcp-znzv3): the ids
   * `<container>#m` / `<container>.m` whose member segment holds no further
   * `#`, `.` or `::`, declared in any file — when `containerSymbolId` has a
   * definition of a container kind (class, module, interface, enum) or of no
   * recorded kind. Ordered by symbolId, at most `limit`; a callable or an
   * unknown id answers `[]`.
   */
  getContainerMemberSymbolIds: (containerSymbolId: SymbolId, limit: number) => Promise<SymbolId[]>;

  /**
   * Each requested file's persisted symbol ranges (bd tea-rags-mcp-9i2ow) — the
   * `persisted` range source the payload heal settles chunks against, where the
   * deferred chunk pass uses the walk instead. Every ranged row comes back, and
   * rows with a NULL range (written before migration 024) are COUNTED, so "rows
   * the owner rule cannot place" stays distinguishable from "no rows"; a path
   * with no row at all is absent (bd tea-rags-mcp-39xca.2). Empty input is a
   * no-op.
   *
   * Callers bound the set themselves — one call is one IPC frame on the daemon.
   */
  getSymbolLineRangesBulk: (relPaths: readonly RelPath[]) => Promise<Map<RelPath, PersistedSymbolLineRanges>>;
}

/**
 * Point and bulk reads over the persisted graph: file fan metrics, method-edge
 * adjacency and call counts, and the class hierarchy. Part of {@link GraphDbClient}.
 */
export interface CodegraphGraphReadStore {
  /** Reads for metric computation (Tier 1) and MCP tools. */
  getFanIn: (relPath: RelPath) => Promise<number>;
  getFanOut: (relPath: RelPath) => Promise<number>;

  /**
   * Collection-wide p95 of per-file fanIn over the FULL file universe
   * (every row in `cg_symbols_files`, including files with zero incoming
   * edges). Used at index time to finalise `codegraph.file.isHub`
   * (`fanIn > p95`). Computed against the whole graph — not the
   * incremental-reindex subset — so hub classification stays correct when
   * only a few files changed. Returns 0 on an empty/single-file graph so
   * the `fanIn > p95` comparison degenerates sanely.
   */
  getFanInP95: () => Promise<number>;
  getCallers: (symbolId: SymbolId) => Promise<CallerEdge[]>;
  getCallees: (symbolId: SymbolId) => Promise<CalleeEdge[]>;
  /**
   * Frontier form of {@link getCallers} (bd tea-rags-mcp-afdpc): per target in
   * `symbolIds`, exactly the edges `getCallers` answers for it, poly-base
   * callers included — in one read per call, for a call tree's BFS level.
   * Targets with no caller are absent from the map.
   */
  getCallersBulk: (symbolIds: readonly SymbolId[]) => Promise<Map<SymbolId, CallerEdge[]>>;
  /**
   * Frontier form of {@link getCallees} (bd tea-rags-mcp-afdpc): per source in
   * `symbolIds`, exactly the edges `getCallees` answers for it, file-only edges
   * and poly-base subtypes included. Sources with no callee are absent.
   */
  getCalleesBulk: (symbolIds: readonly SymbolId[]) => Promise<Map<SymbolId, CalleeEdge[]>>;
  /**
   * Lazy ambiguous-group expansion (bd tea-rags-mcp-f2jsb A4). Reads the
   * `cg_ambiguous_fanout` aggregates whose `member` matches the target's
   * member segment — call sites whose over-cap candidate set plausibly
   * contained the target — WITHOUT materializing the suppressed edges.
   * Ordered by (sourceSymbolId, sourceRelPath, callExpression) — a namesake
   * caller in another file is its own aggregate (migration 027); `limit`
   * defaults to 50.
   * Empty `member` always returns [] (aggregates never record one).
   */
  getAmbiguousCallersByMember: (member: string, limit?: number) => Promise<AmbiguousCallerSite[]>;
  /**
   * Batch adjacency: for each input source symbolId, the list of resolved
   * callee target symbolIds. Method edges whose callee could not be resolved
   * to a known symbol (null `target_symbol_id`) are excluded. Used by
   * trace_path to expand the call frontier level-by-level without
   * materialising the whole method graph. Sources with no resolved callees
   * are simply absent from the returned map.
   */
  getCalleeEdges: (symbolIds: SymbolId[]) => Promise<Map<SymbolId, SymbolId[]>>;
  /**
   * File-scoped batch adjacency (bd tea-rags-mcp-oxnvl) — same frontier
   * expansion as {@link getCalleeEdges}, but node identity is
   * `(relPath, symbolId)` instead of the bare symbolId. Top-level declarations
   * carry unqualified ids, so the bare form merges every namesake into one node
   * and lets a traced path cross between unrelated files; this form keeps them
   * apart. Targets are DISTINCT — one entry per edge, not per call site; a
   * hop only model sites support carries their strongest provenance
   * ({@link ScopedCalleeTarget}). Sources with no visible callees are absent
   * from the map.
   */
  getCalleeEdgesScoped: (refs: FileScopedSymbolRef[]) => Promise<Map<FileScopedSymbolId, ScopedCalleeTarget[]>>;
  /**
   * Files each symbol appears in, as call source or call target (bd
   * tea-rags-mcp-oxnvl). Resolves a bare symbolId to the concrete graph nodes
   * it could denote — several entries mean namesakes. Symbols absent from the
   * method-edge table are absent from the map.
   */
  getSymbolRelPaths: (symbolIds: SymbolId[]) => Promise<Map<SymbolId, RelPath[]>>;
  /**
   * Confidence-weighted chunk fanIn (bd tea-rags-mcp-s5ato):
   * SUM(confidence) over incoming method edges — an m-way dynamic/cone
   * fan-out at confidence 1/m contributes ~1 in total, not m. May be
   * FRACTIONAL (e.g. 1.25); rounded to 2 decimals at the adapter boundary.
   */
  getCalledByCount: (symbolId: SymbolId) => Promise<number>;
  /**
   * Confidence-weighted chunk fanOut — SUM(confidence) over outgoing
   * method edges (a whole m-way fan-out counts as ONE outgoing call).
   * Same fractional/rounding semantics as `getCalledByCount`.
   */
  getCallSiteCount: (symbolId: SymbolId) => Promise<number>;
  /**
   * Bulk read-back of `{ fanIn, fanOut, pageRank }` for EVERY symbol in the
   * graph, keyed by {@link fileScopedSymbolKey} — the set-based replacement for
   * the per-chunk `getCalledByCount` + `getCallSiteCount` + `getPageRank` loop
   * in `buildChunkSignals` (the deferred-chunk tail). Three GROUP-BY / scan
   * queries instead of `3 × chunkCount` point queries. A symbol absent from the
   * map reads as `{ 0, 0, 0 }` (matching the getters, which each return 0 on no
   * rows).
   *
   * The key is `(relPath, symbolId)` and NOT the bare symbolId, because a
   * symbolId is unique per file: the bare form merged every top-level namesake
   * into one node and stamped the union of their edges on each (bd
   * tea-rags-mcp-xtdkq, same defect class as the migration-020 primary key).
   * The per-symbol getters above still answer the merged number and have no
   * production caller left; do not reintroduce one.
   *
   * `pageRank` is the residual: it is stored per bare symbol_id and computed
   * over an adjacency of bare ids, so every namesake shares one rank and the
   * bulk read hands each declaration that same value.
   */
  getChunkSignalsBulk: () => Promise<Map<FileScopedSymbolId, ChunkGraphSignals>>;

  // ── Class hierarchy (bd tea-rags-mcp-f10y) ──
  /** Direct ancestors of a type (forward), ordered by declaration ordinal. */
  getSupertypes: (fqName: string) => Promise<InheritanceEdge[]>;
  /** Direct subtypes / implementers of a type (reverse index). */
  getSubtypes: (fqName: string) => Promise<InheritanceEdge[]>;
  /** Transitive subtypes via recursive CTE; `depth` reflects traversal level. */
  getTransitiveSubtypes: (fqName: string) => Promise<InheritanceEdge[]>;
  /** Bulk load both directions for the resolver snapshot. */
  loadHierarchySnapshot: () => Promise<HierarchySnapshot>;

  // ── Tier 2 graph metrics (Slice 2 / B1) ──

  /**
   * Count of distinct files that transitively depend on `relPath` via
   * import edges (reverse BFS). Bounded by `maxDepth` to keep cost
   * predictable on large repos — depth 1 = direct fanIn, depth 5
   * (default) captures most realistic blast radii.
   */
  getTransitiveImpact: (relPath: RelPath, maxDepth?: number) => Promise<number>;

  /**
   * Setwise read of `{ fanIn, fanOut, transitiveImpact }` for a SET of roots —
   * the batched replacement for the `3 × fileCount` per-file getter loop in the
   * finalize overlay read-back (bd tea-rags-mcp-6aytq). Three statements per
   * call regardless of set size: two GROUP-BYs and ONE recursive CTE that seeds
   * every root at once and carries the root through the recursion, so each
   * root's count is its own — never shared with an overlapping blast radius.
   *
   * Values are identical to the per-file getters at the same `maxDepth`, and a
   * root with no rows in either direction is ABSENT from the map (the caller's
   * `?? 0` matches the getters, which return 0 on no rows). Empty input is a
   * no-op returning an empty map.
   *
   * Callers bound the set themselves — one call becomes one IPC frame and one
   * live CTE intermediate, both of which grow with the request.
   */
  getFileMetricsBulk: (relPaths: readonly RelPath[], maxDepth?: number) => Promise<Map<RelPath, FileGraphMetrics>>;
}

/**
 * Whole-graph analysis results and their inputs: cycles, PageRank, adjacency
 * streams, file-dependency and import lookups, derived-table pruning and the
 * signal-drift baseline. Part of {@link GraphDbClient}.
 */
export interface CodegraphGraphAnalyticsStore {
  /**
   * Cheap derived-table prune for deleted files (bd tea-rags-mcp-dy852):
   * drop every cycle with a member in one of `relPaths` and those files'
   * PageRank rows, and mark the derived tables stale when any path was a
   * walked file. Called by `handleDeletedPaths` BEFORE the base rows go.
   */
  pruneDerivedForDeletedFiles: (relPaths: readonly RelPath[]) => Promise<void>;

  /**
   * Whether a deletion pruned the derived tables since the last full cycles +
   * PageRank recompute, which clears the mark.
   */
  hasStaleDerivedTables: () => Promise<boolean>;

  /** Mark cycles + PageRank stale so the next derived recompute runs; idempotent. */
  markDerivedStale: () => Promise<void>;

  // ── Cycle detection (Slice 2 / B2) ──

  /**
   * Read the persisted cycles table. Each `CycleEntry` is one
   * strongly-connected component of length >= 2 (single-node "cycles"
   * are excluded — they're either harmless or surfaced by other
   * signals). Sub-millisecond read for the MCP `find_cycles` tool.
   *
   * When `pathPattern` (a picomatch glob) is given, a cycle is kept iff
   * AT LEAST ONE member resolves to a matching file path. Cross-boundary
   * cycles (one member inside the scope, one outside) are retained.
   */
  findCycles: (scope: CycleScope, pathPattern?: string) => Promise<CycleEntry[]>;

  /**
   * Read the adjacency (source -> target[]) for `scope` from the
   * appropriate edge table. Domain orchestrators (codegraph provider,
   * metrics service) consume this to run Tarjan / PageRank without
   * the adapter knowing about either algorithm — keeps the adapter
   * layer pure CRUD.
   *
   * Prefer `streamAdjacency` for new callers — it lets the consumer
   * build a compact id-keyed representation without the adapter
   * pre-bucketing into `Map<string, string[]>`.
   */
  listAdjacency: (scope: CycleScope) => Promise<Map<string, string[]>>;

  /**
   * The persisted file dependency graph, whole: every walked file with its
   * symbol count, and every `cg_symbols_edges_file` row with the resolved call
   * weight across it. The boundary diagnostics judge it
   * (`get_architecture_report`, bd tea-rags-mcp-94hd9); no filter here, because
   * an edge to an unwalked file still moves its source's instability.
   */
  readFileDependencyGraph: () => Promise<FileDependencyGraph>;

  /**
   * The `cg_symbols_edges_file` rows that forward export names, names decoded
   * (bd tea-rags-mcp-lnor0) — exactly the edges of `readFileDependencyGraph`
   * that carry `reexportedExportNames`, without the rest of the graph.
   */
  readFileReexportEdges: () => Promise<FileReexportEdge[]>;

  /**
   * Resolved method edges whose target is declared `private` / `protected` or
   * named with a leading underscore, restricted to targets declared in a file
   * of one of `languages` — the candidate set the convention-privacy check of
   * `get_architecture_report` judges (bd tea-rags-mcp-r8hme.1). An empty
   * `languages` reads nothing.
   */
  readNonPublicMemberEdges: (languages: readonly string[]) => Promise<NonPublicMemberEdge[]>;

  /**
   * The `cg_symbols_edges_file` rows whose TARGET is `relPath` — the files
   * importing it — each weighted like {@link readFileDependencyGraph}'s edges.
   * File-scope `get_callers` reads it (bd tea-rags-mcp-gfvr8).
   */
  getFileImporters: (relPath: RelPath) => Promise<FileImportLookup>;

  /**
   * The `cg_symbols_edges_file` rows whose SOURCE is `relPath` — the files it
   * imports. File-scope `get_callees` reads it (bd tea-rags-mcp-gfvr8).
   */
  getFileImports: (relPath: RelPath) => Promise<FileImportLookup>;

  /**
   * Stream the adjacency for `scope` one `[source, target]` pair at a
   * time. Slice 2 hot-path replacement for `listAdjacency` — gives the
   * domain layer freedom to bucket into a compact id-keyed structure
   * (e.g. `Map<number, number[]>` with a separate id-table) instead of
   * paying the string-keyed `Map<string, string[]>` overhead twice.
   *
   * Vertices are relPaths in the file scope and `FileScopedSymbolId`s
   * (`fileScopedSymbolKey`) in the method scope — never bare symbolIds, which
   * name every namesake at once (bd tea-rags-mcp-4g9ga). `listAdjacency`
   * uses the same identity.
   *
   * Method scope also yields the per-edge dispatch confidence as an
   * optional third element (bd tea-rags-mcp-s5ato; legacy NULL rows
   * coalesce to 1.0) so PageRank can weight dynamic/cone fan-out edges.
   * File edges carry no confidence — consumers default a missing weight
   * to 1.
   */
  streamAdjacency: (scope: CycleScope) => AsyncIterableIterator<[source: string, target: string, weight?: number]>;

  /**
   * Atomically replace the cycles table for `scope` with the supplied
   * SCC list. Domain runs Tarjan; adapter persists the result.
   * Each inner array is one SCC's members in walk order; cycle_id is
   * assigned by the adapter using the array index. Single-node SCCs
   * are caller-filtered. Method-scope members are the vertex ids
   * `streamAdjacency` yields (`FileScopedSymbolId`); the adapter splits
   * them back into the member's file and symbolId.
   */
  replaceCycles: (scope: CycleScope, sccs: readonly (readonly string[])[]) => Promise<void>;

  // ── Tier 3 graph metric (Slice 2 / B3) ──

  /**
   * Atomically replace the per-symbol PageRank table with the supplied
   * ranks, keyed by the method-scope vertex ids `streamAdjacency` yields.
   * Domain runs the iterative algorithm; adapter persists.
   * Empty input wipes the table — useful after a force-reindex when
   * the method graph is fully rebuilt.
   */
  replacePageRanks: (ranks: ReadonlyMap<string, number>) => Promise<void>;

  /**
   * Look up the PageRank of a single declaration. Ranks are keyed by
   * `(relPath, symbolId)` (bd tea-rags-mcp-4g9ga): with `relPath` the rank of
   * that file's declaration; without it the bare id is ambiguous across
   * namesakes and the highest rank among them is returned. Returns 0 when the
   * symbol is unknown or the metrics table hasn't been populated yet — both
   * cases are treated as "rank-irrelevant".
   */
  getPageRank: (symbolId: SymbolId, relPath?: RelPath) => Promise<number>;

  /**
   * Symbols and files whose derived signals (`fanIn` / `fanOut` / `pageRank`,
   * and per-file `fanIn` / `fanOut`) differ from the baseline recorded by the
   * last successful payload heal — bd tea-rags-mcp-a2ddb.
   *
   * Read AFTER the metrics recompute and BEFORE {@link refreshSymbolSignalsPrev},
   * which is the only ordering in which it means anything. A row absent from the
   * baseline counts as moved, so the first run after migration 023 names every
   * symbol and every file exactly once.
   *
   * The fans are compared exactly. `pageRank` counts as moved only beyond a
   * relative tolerance of 1 %: it is normalised over the whole graph, so any new
   * edge moves every rank a little (bd tea-rags-mcp-g0qzg).
   *
   * The signals it compares are the ones the payload is actually built from —
   * the confidence-weighted symbol fan of {@link getChunkSignalsBulk} and the
   * per-path edge counts of {@link getFileMetricsBulk} — NOT raw edge counts.
   * `transitiveImpact` and `isHub` are outside the comparison: the first would
   * need a whole-corpus reverse BFS to diff, the second moves for every file at
   * once whenever the collection p95 does.
   */
  diffSymbolSignals: () => Promise<CodegraphSignalDrift>;

  /**
   * Replace the signal baseline, both tables in one transaction: with the
   * current graph, except that a symbol {@link diffSymbolSignals} does not count
   * as moved keeps its previous `pageRank`, the one its payload is measured
   * against.
   *
   * Called by the coordinator AFTER the heal succeeded, never by the finalizer.
   * Refreshing it before the payload is rewritten would erase the very diff a
   * failed heal must retry, and the drift would then stay invisible until the
   * file changed again — which is the defect this whole mechanism exists to fix.
   */
  refreshSymbolSignalsPrev: () => Promise<void>;

  /**
   * Run Tarjan SCC over both scopes + PageRank over the method graph and
   * persist the results, all in one round-trip. Optional because only the
   * daemon-routed client (`DaemonGraphDbClient`) implements it — the
   * in-process `DuckDbGraphClient` leaves it undefined so the provider's
   * direct-mode path runs the analysis inline (one streamAdjacency pass per
   * scope). When present, the provider delegates the whole 30 GB graph build
   * to the single daemon process instead of every MCP client.
   */
  computeAndPersistCyclesAndSignals?: () => Promise<void>;
}

/**
 * Identifier and type-declaration rows behind the naming lexicon: the bulk
 * replace writes and every aggregate / sample / method-name read over them.
 * Part of {@link GraphDbClient}.
 */
export interface CodegraphIdentifierStore {
  // ── Identifier declarations (naming lexicon, bd tea-rags-mcp-4p3sb.8) ──

  /**
   * Make `cg_identifiers` EQUAL each entry's rows for every file the entries
   * name, in one transaction; last-wins per relPath, and an entry with no rows
   * clears its file. A file no entry names is untouched. Empty entries is a
   * no-op.
   */
  replaceIdentifiersBulk: (entries: readonly IdentifierReplaceEntry[]) => Promise<void>;

  /**
   * Make `cg_type_declarations` EQUAL each entry's rows for every file the
   * entries name, in one transaction — the {@link replaceIdentifiersBulk}
   * contract over the naming lexicon's type table (bd tea-rags-mcp-vi0wx).
   */
  replaceTypeDeclarationsBulk: (entries: readonly TypeDeclarationReplaceEntry[]) => Promise<void>;

  /**
   * Rows whose EFFECTIVE type is in `q.types`, grouped by (type, kind, name,
   * typeSource) and counted. The effective type of an untyped row bound to a
   * call is its callee's `return` type when the call has exactly one `exact`
   * edge — reported as `typeSource: "call-return"`. Empty `types` reads nothing.
   */
  aggregateIdentifiersByType: (q: IdentifierTypeAggregateQuery) => Promise<IdentifierTypeAggregateRow[]>;

  /**
   * Rows bound to one of `q.callees`, grouped by (member, receiver, kind, name)
   * and counted — typed or not. Empty `callees` reads nothing.
   */
  aggregateIdentifiersByCallee: (q: IdentifierCalleeScopeQuery) => Promise<IdentifierCalleeAggregateRow[]>;

  /** The typed `param` and `return` rows of the given owner symbols. */
  anchorIdentifierTypes: (symbolIds: readonly SymbolId[]) => Promise<AnchorIdentifierTypeRow[]>;

  /**
   * Homonymy: per name, which effective types it is bound to and how often (`null` = untyped);
   * `excludePaths` files unread, `languages` scoped as {@link IdentifierLanguageScope}.
   */
  identifierNameTypes: (
    names: readonly string[],
    excludePaths?: readonly string[],
    languages?: readonly string[],
  ) => Promise<IdentifierNameTypeRow[]>;

  /**
   * Collision: the given names that are already a `cg_symbols.short_name` outside the `excludePaths`
   * files, in files of `languages` ({@link IdentifierLanguageScope}: absent = every language).
   */
  existingSymbolShortNames: (
    names: readonly string[],
    excludePaths?: readonly string[],
    languages?: readonly string[],
  ) => Promise<string[]>;

  /**
   * Head words of production method / function names opening at least
   * `q.minTails` noun tails, with how often each opens and ends a name — one
   * row per head (per head and file language under `groupByLanguage`, where
   * `minTails` applies per language), largest first. Aggregated in SQL — the
   * method table never reaches the caller.
   */
  readMethodHeadWords: (q: MethodHeadWordQuery) => Promise<MethodHeadWordRow[]>;

  /**
   * Holders per (noun tail, head of `q.heads`) for the tails two or more of
   * those heads open across the read — contested tails only, so the answer is
   * bounded by the conflicts, not by the method table.
   */
  readMethodTailVerbs: (q: MethodTailVerbQuery) => Promise<MethodTailVerbRow[]>;

  /** Production method / function names matching any of `q.patterns`, with their holders, largest first. */
  readMethodNamesMatching: (q: MethodNamePatternQuery) => Promise<MethodNameRow[]>;

  /** Row count behind {@link aggregateIdentifiersByType} for the same scope — drives scope widening. */
  countIdentifiers: (q: IdentifierTypeScopeQuery) => Promise<number>;

  /**
   * Rows named one of `q.names` in scope, grouped by (name, kind, effective
   * type) and counted — untyped rows included (`typeName: null`). The effective
   * type is the one {@link aggregateIdentifiersByType} reports. Empty `names`
   * reads nothing.
   */
  aggregateIdentifiersByName: (q: IdentifierNameScopeQuery) => Promise<IdentifierNameKindTypeRow[]>;

  /** Row count in scope per file language, largest first; empty when the scope holds no rows. */
  identifierLanguageCounts: (q: IdentifierLanguageCountQuery) => Promise<IdentifierLanguageCountRow[]>;

  /**
   * A reservoir sample of at most `q.limit` scoped rows that carry a persisted
   * type or a bound callee, grouped and counted. Persisted types only — no
   * call-return join: the sample measures how the project names what it binds.
   */
  sampleIdentifierShapes: (q: IdentifierShapeSampleQuery) => Promise<IdentifierShapeSampleRow[]>;

  /**
   * The type-level symbols of the scope with their inheritance ancestors, for
   * type-role derivation (bd tea-rags-mcp-vi0wx). Rows of unknown kind, the
   * `excludePaths` files and non-production paths are never read. Ordered by
   * `rel_path`, then declaration line, then `symbol_id`: within a file the rows
   * arrive in declaration order, which the primary-type pick relies on.
   */
  readTypeNameRows: (q: TypeNameQuery) => Promise<TypeNameRow[]>;
}

/**
 * Env variable reads (`cg_env_variable_reads`) and the names env sample files
 * declare (`cg_env_sample_names`), bd tea-rags-mcp-rgogz. Part of
 * {@link GraphDbClient}.
 */
export interface CodegraphEnvVariableStore {
  /**
   * Per-file replace, the {@link CodegraphFieldAccessStore.replaceFieldAccessesBulk}
   * contract. Every file an entry names counts as covered from then on.
   */
  replaceEnvVariableReadsBulk: (entries: readonly EnvVariableReadReplaceEntry[]) => Promise<void>;
  /** Every stored read, ordered by name, file, line. */
  listEnvVariableReads: () => Promise<StoredEnvVariableRead[]>;
  /** Whether {@link listEnvVariableReads} speaks for every file the graph holds. */
  getEnvVariableReadCoverage: () => Promise<EnvVariableReadCoverage>;
  /** Make `cg_env_sample_names` EQUAL `rows`. */
  replaceEnvSampleNames: (rows: readonly EnvSampleNameRow[]) => Promise<void>;
  /** Every stored sample name, ordered by name, file. */
  listEnvSampleNames: () => Promise<EnvSampleNameRow[]>;
}

/**
 * Field-access edges (`cg_symbols_edges_field`, bd tea-rags-mcp-zy6hx): which
 * method reads or writes which field. Part of {@link GraphDbClient}.
 */
export interface CodegraphFieldAccessStore {
  /**
   * Make `cg_symbols_edges_field` EQUAL each entry's rows for every file the
   * entries name, in one transaction — the `replaceIdentifiersBulk` contract:
   * last-wins per relPath, an entry with no rows clears its file, a file no
   * entry names is untouched, empty entries is a no-op.
   */
  replaceFieldAccessesBulk: (entries: readonly FieldAccessReplaceEntry[]) => Promise<void>;

  /**
   * Every row whose accessing method is one of `symbolIds` — each method's whole
   * access set in one query. A bare symbolId names every namesake, so the rows
   * carry `relPath` for the caller to tell them apart. Ordered by method, file,
   * field, owner, access kind. Empty `symbolIds` reads nothing.
   */
  readFieldAccessesBySymbols: (symbolIds: readonly SymbolId[]) => Promise<StoredFieldAccessRow[]>;

  /** Every row written for one of `relPaths`, in the {@link readFieldAccessesBySymbols} order. */
  readFieldAccessesByFiles: (relPaths: readonly RelPath[]) => Promise<StoredFieldAccessRow[]>;
}

/**
 * The ontology report's SQL reads (summary and per-section rows). Part of
 * {@link GraphDbClient}.
 */
export interface CodegraphOntologyReportStore {
  /**
   * Phase 1 of the project-wide naming ontology audit (bd tea-rags-mcp-4p3sb.20):
   * whole-table totals and every generic-name CANDIDATE of the scope with its
   * types, for the caller to judge. Throws when `cg_identifiers` does not exist.
   */
  readOntologyReportSummary: (q: OntologyReportQuery) => Promise<OntologyReportSummaryRows>;

  /**
   * Phase 2 of the audit: every requested section aggregated in DuckDB, one
   * query per section, each item with its counts and one example row, over the
   * scope's concept rows minus every row named in `excludedGenericNames` — the
   * caller's JUDGED generic names, so the sections and the summary agree on
   * which names are generic. See {@link OntologyReportQuery} for what counts as
   * evidence. Throws when `cg_identifiers` does not exist.
   */
  readOntologyReportSections: (
    q: OntologyReportQuery,
    excludedGenericNames: readonly string[],
  ) => Promise<OntologyReportSectionRows>;
}

/**
 * The temporal sub-graph: co-change snapshot and bundles, plus the per-file
 * symbol-commit store. Part of {@link GraphDbClient}.
 */
export interface CodegraphTemporalStore {
  // ── Temporal co-change sub-graph (bd tea-rags-mcp-x4rpp) ──

  /**
   * Replace `cg_temporal_files` / `cg_temporal_edges_cochange` /
   * `cg_temporal_meta` / `cg_temporal_bundle_files` with one build, atomically.
   * Wholesale: nothing of the previous build survives.
   */
  replaceTemporalCochange: (snapshot: TemporalCochangeSnapshot) => Promise<void>;

  /** Provenance of the persisted co-change build; `null` before the first one. */
  readTemporalCochangeMeta: () => Promise<TemporalCochangeBuildMeta | null>;

  /**
   * Every persisted co-change pair, flagged with whether a file edge or a
   * resolved method edge joins its endpoints in either direction — the input of
   * the silent-coupling detector (`get_architecture_report`, bd
   * tea-rags-mcp-b4dcz).
   */
  readTemporalCochangeGraph: () => Promise<TemporalCochangeGraph>;

  /**
   * The admitted bundles' file memberships (bd tea-rags-mcp-c3v6o), keyed by
   * bundle id — `cg_temporal_bundle_files`. The component-level counts the
   * split/merge verdicts need: a bundle counts once per component it touches,
   * whatever the pair table's caps kept. Empty before the first build, and
   * empty-but-distinct-from-absent on every index the build populated before
   * the table existed.
   */
  readTemporalBundleFiles: () => Promise<ReadonlyMap<number, readonly RelPath[]>>;

  // ── Temporal symbol-commit store (bd tea-rags-mcp-3gz4f) ──

  /** Replace each named file's symbol-commit rows; files not named stand. */
  replaceTemporalSymbolCommits: (files: TemporalSymbolCommitFileSnapshot[]) => Promise<void>;

  /** Every file holding symbol-commit rows, sorted — the universe the flush hook prunes against. */
  storedTemporalSymbolCommitFilePaths: () => Promise<string[]>;

  /** Drop every symbol-commit row of the named files. */
  deleteTemporalSymbolCommitFiles: (relPaths: string[]) => Promise<void>;

  /** One file's symbol-commit rows, `commitShas` parsed. */
  readTemporalSymbolCommits: (relPath: RelPath) => Promise<TemporalSymbolCommitFileSnapshot>;
}

/**
 * Residual call sites and the model edges applied over them (bd
 * tea-rags-mcp-2m83f). Part of {@link GraphDbClient}.
 */
export interface CodegraphResidualEdgeStore {
  /** Every residual call site of the generation, ordered by file then site key. */
  readResidualCallSites: () => Promise<ResidualCallSiteRow[]>;

  /** Every row of the static site sample (`cg_static_site_sample`), lowest priority first. */
  readStaticSiteSample: () => Promise<StaticSiteSampleRow[]>;

  /**
   * Replace every `origin = 'model'` method edge of `model` with `edges`;
   * static edges and other models' edges are untouched. An edge whose site is
   * not a current residual row or whose target symbol is unknown is skipped.
   */
  applyModelEdges: (model: string, edges: ModelEdgeRow[]) => Promise<ModelEdgeApplyResult>;

  /** Replace every residual site `model` put outside the project with `sites` (058). */
  applyModelExternalSites: (model: string, sites: ModelExternalSiteRow[]) => Promise<void>;

  /**
   * Residual sites whose call a model edge resolves (`outcome: "edge"`), counted
   * once per site. An edge of a model named in `thresholds` counts only at `p` at
   * or above its threshold; an unnamed model's edges count as stored. Sites a
   * model put outside the project and no edge resolves come as `"external"`.
   */
  getModelResolvedSiteCounts: (thresholds: Readonly<Record<string, number>>) => Promise<ModelResolvedSiteCount[]>;
}

/**
 * Per-repo Kev accept thresholds (`cg_residual_calibration`, bd
 * tea-rags-mcp-2m83f.62). Part of {@link GraphDbClient}.
 */
export interface CodegraphResidualCalibrationStore {
  /** The stored calibration of `language`, ordered by stratum. */
  readResidualCalibration: (language: string) => Promise<ResidualCalibrationRow[]>;

  /** Make the rows of `language` equal `rows`; other languages are untouched. */
  writeResidualCalibration: (language: string, rows: ResidualCalibrationRow[]) => Promise<void>;
}

/**
 * Driver-agnostic graph DB client.
 *
 * Slice 1 ships `DuckDbGraphClient`; slice 4 ships `PostgresGraphClient`.
 * The interface is the contract — driver-specific concerns (transaction
 * style, prepared statement caching) are implementation details.
 */
/**
 * Doc references (bd tea-rags-mcp-kv08a): markdown doc sections → the code they
 * reference, plus code-looking mentions that resolve to nothing. Rows are owned
 * by the `DocReferenceBuilder` collection-completion hook and replaced per doc
 * file. Design: docs/superpowers/specs/2026-12-19-doc-references-design.md.
 */
/**
 * `env` (bd tea-rags-mcp-rgogz): the mention is an env variable name. Its edge
 * is about the NAME: `targetRelPath` is one file reading it (the first by path),
 * carried for display, so no read by target file answers it.
 */
export type DocReferenceKind = "link" | "symbol" | "env";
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
  /** null for a link to a file (or dir) target and for an env variable. */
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
  /** Extractor/acceptance revision; a bump rebuilds every doc. */
  revision: number;
  /** Hash over the code file content hashes; a change re-resolves every doc. */
  symbolFingerprint: string;
  builtAt: string;
}

export interface DocReferenceSummary {
  docFiles: number;
  edges: number;
  broken: number;
  brokenDocFiles: number;
}

/** Doc drift over live (non-archive) docs, for the prime line (bd tea-rags-mcp-ltqx3). */
export interface DocDriftSummary {
  dirtySections: number;
  brokenReferences: number;
  /** Distinct docs holding a dirty section or a broken reference. */
  docs: number;
  /** Absent → the index holds no env variable reads to judge. */
  undocumentedEnvVariables?: UndocumentedEnvVariableCounts;
}

/** Env variables the code reads and no live doc or env sample names (bd tea-rags-mcp-rgogz). */
export interface UndocumentedEnvVariableCounts {
  /** Those of a family some doc covers; every one when no family is documented. */
  reported: number;
  total: number;
}

/**
 * One resolution key a doc's extraction read (bd tea-rags-mcp-2ni6t) — a
 * symbol-table or file-set lookup, e.g. `short\u0000perform` — with the digest
 * of the answer it saw. A doc whose every key still answers the same digest
 * resolves to the same rows, so a symbol / path delta re-extracts only the docs
 * one of whose keys moved.
 */
export interface DocResolutionKeyDigest {
  resolutionKey: string;
  answerDigest: string;
}

/** A stored {@link DocResolutionKeyDigest} with the doc that read it. */
export interface DocResolutionKeyRow extends DocResolutionKeyDigest {
  docRelPath: string;
}

/**
 * One code target a doc section cites, with the target's hash as it was when
 * the section was last written or acknowledged (bd tea-rags-mcp-ltqx3). A
 * section is `(docRelPath, headingPath, sectionOrdinal)` — never a line range,
 * so an edit above it moves no stamp; the ordinal separates sections sharing a
 * heading path in one doc.
 */
export interface DocSectionTargetStamp {
  docRelPath: string;
  headingPath: string[];
  sectionOrdinal: number;
  /** Hash of the section's own text; an unchanged text keeps the stored stamps. */
  sectionTextHash: string;
  targetKey: string;
  stampedHash: string;
}

/** The current hash of one drift target (a symbol body or a code file). */
export interface DocTargetHashRow {
  targetKey: string;
  targetHash: string;
}

/**
 * The lines behind one directory or surface target hash, content-addressed by
 * that hash (bd tea-rags-mcp-bwilt.2): written once, never updated.
 */
export interface DocTargetSnapshot {
  hash: string;
  lines: readonly string[];
}

/**
 * What moved between a directory or surface target's stamped and current
 * snapshot (bd tea-rags-mcp-bwilt.2, spec §3). A directory lists names added
 * or removed and never `changed`; a surface lists members by header and
 * residual lines, a header or line present on both sides in another form under
 * `changed` as `old → new`. Each list holds at most 20 entries; `truncated`
 * says one was cut.
 */
export interface DocTargetSnapshotDiff {
  added: string[];
  removed: string[];
  changed: string[];
  truncated?: true;
}

/** What one doc-target GC deleted: uncited target hash rows and unreferenced snapshots. */
export interface UncitedDocTargetDeletion {
  targetHashes: number;
  snapshots: number;
}

/** Names a doc section; no ordinal = every ordinal of the heading path. */
export interface DocSectionLocator {
  docRelPath: string;
  headingPath: string[];
  sectionOrdinal?: number;
}

/** What an acknowledgement rewrote: sections and stamp rows, plus the locators that named no stamped section. */
export interface DocSectionAcknowledgement {
  sections: number;
  stamps: number;
  unknown: DocSectionLocator[];
}

/** The page and doc-path scope of a doc drift audit read. */
export interface DocDriftPageFilter {
  /** `compilePathPatternMatcher` semantics over the doc path. */
  pathPattern?: string;
  /** Doc path globs left out (e.g. the archive). */
  excludeGlobs: string[];
  /** Project-declared ignore scopes (docDrift.ignore): a doc any scope routes is left out. Absent → none. */
  ignoredScopes?: readonly CollectionScope[];
  limit: number;
  offset: number;
}

/** A stamped target whose current hash differs from its stamp. */
export interface DocChangedTarget {
  targetKey: string;
  stampedHash: string;
  currentHash: string;
}

/** A doc section with at least one changed target. */
export interface DirtyDocSectionRow {
  docRelPath: string;
  headingPath: string[];
  sectionOrdinal: number;
  changedTargets: DocChangedTarget[];
}

/** The stored broken references of one doc. */
export interface DocBrokenReferenceGroup {
  docRelPath: string;
  references: DocBrokenReferenceRow[];
}

/** A processed doc with no edge to code. */
export interface UnlinkedDocRow {
  docRelPath: string;
}

export interface DocReferenceFileWrite {
  file: DocReferenceFileRow;
  edges: DocReferenceEdgeRow[];
  broken: DocBrokenReferenceRow[];
  /** The keys the extraction read; replaced with the doc's rows. Absent = none. */
  resolutionKeys?: DocResolutionKeyDigest[];
  /** The doc's section target stamps (bd tea-rags-mcp-ltqx3); replaced with the doc's rows. Absent = none. */
  sectionStamps?: DocSectionTargetStamp[];
}

export interface DocReferencePage<Row> {
  rows: Row[];
  total: number;
}

export interface CodegraphDocReferenceStore {
  /** Replace every row of each listed doc file in one transaction. */
  replaceDocReferenceFiles: (writes: readonly DocReferenceFileWrite[]) => Promise<void>;
  deleteDocReferenceFiles: (relPaths: readonly string[]) => Promise<void>;
  storedDocReferenceFiles: () => Promise<DocReferenceFileRow[]>;
  /** Every stored doc's resolution keys (bd tea-rags-mcp-2ni6t). */
  storedDocResolutionKeys: (kind?: string) => Promise<DocResolutionKeyRow[]>;
  readDocReferenceMeta: () => Promise<DocReferenceMeta | undefined>;
  writeDocReferenceMeta: (meta: DocReferenceMeta) => Promise<void>;
  docReferencesToSymbols: (
    symbolIds: readonly string[],
    limit: number,
  ) => Promise<DocReferencePage<DocReferenceEdgeRow>>;
  /** Edges whose target is one of the files or directories; never an `env` edge, which targets a name. */
  docReferencesToFiles: (relPaths: readonly string[], limit: number) => Promise<DocReferencePage<DocReferenceEdgeRow>>;
  /** Every edge of any kind spelled exactly as one of `mentions`, ordered by doc (bd tea-rags-mcp-rgogz). */
  docReferencesMentioning: (mentions: readonly string[]) => Promise<DocReferenceEdgeRow[]>;
  docBrokenReferences: (filter: {
    docRelPaths?: readonly string[];
    limit: number;
  }) => Promise<DocReferencePage<DocBrokenReferenceRow>>;
  /** The stored edges OF the named doc files (the source side), paged like the target-side reads. */
  docReferenceEdgesOf: (filter: {
    docRelPaths: readonly string[];
    limit: number;
  }) => Promise<DocReferencePage<DocReferenceEdgeRow>>;
  docReferenceSummary: () => Promise<DocReferenceSummary>;
  /** The stored section target stamps, all or of the named docs (bd tea-rags-mcp-ltqx3). */
  storedDocSectionStamps: (docRelPaths?: readonly string[]) => Promise<DocSectionTargetStamp[]>;
  /** Upsert the given target hashes by key and drop the removed keys, in one transaction. */
  replaceDocTargetHashes: (rows: readonly DocTargetHashRow[], removedKeys: readonly string[]) => Promise<void>;
  /** The current target hashes, all or of the named keys. */
  listDocTargetHashes: (keys?: readonly string[]) => Promise<DocTargetHashRow[]>;
  /**
   * Rewrite the named sections' stamps from the current target hashes; a key
   * in `targetHashOverrides` is stamped with that hash instead (the working
   * tree's, bd tea-rags-mcp-31pvm).
   */
  acknowledgeDocSections: (
    sections: readonly DocSectionLocator[],
    targetHashOverrides?: readonly DocTargetHashRow[],
  ) => Promise<DocSectionAcknowledgement>;
  /**
   * {@link acknowledgeDocSections} plus the snapshots of the hashes it stamps,
   * in ONE transaction (bd tea-rags-mcp-bwilt.2): the GC sees both or neither.
   */
  acknowledgeDocSectionsWithSnapshots: (
    sections: readonly DocSectionLocator[],
    targetHashOverrides: readonly DocTargetHashRow[],
    snapshots: readonly DocTargetSnapshot[],
  ) => Promise<DocSectionAcknowledgement>;
  /** Insert the snapshots whose hash is not stored yet; a stored hash keeps its lines. */
  writeDocTargetSnapshots: (snapshots: readonly DocTargetSnapshot[]) => Promise<void>;
  /** The stored snapshots of the named hashes; an unknown hash is absent. */
  readDocTargetSnapshots: (hashes: readonly string[]) => Promise<DocTargetSnapshot[]>;
  /** Every stored snapshot hash, in order. */
  listDocTargetSnapshotHashes: () => Promise<string[]>;
  /**
   * Delete the target hashes no stamp or stored edge cites and the snapshots
   * no stamp or retained target hash points at (spec §4 rev 3).
   */
  deleteUncitedDocTargets: () => Promise<UncitedDocTargetDeletion>;
  /** Sections with a stamp differing from its target's current hash; a target with no hash is not dirty. */
  listDirtyDocSections: (filter: DocDriftPageFilter) => Promise<DocReferencePage<DirtyDocSectionRow>>;
  /** Stored broken references grouped by doc; `total` counts docs. */
  listStoredBrokenDocReferences: (filter: DocDriftPageFilter) => Promise<DocReferencePage<DocBrokenReferenceGroup>>;
  /** Processed docs with no edge to code. */
  listUnlinkedDocs: (filter: DocDriftPageFilter) => Promise<DocReferencePage<UnlinkedDocRow>>;
}

export interface GraphDbClient
  extends
    CodegraphStorageMaintenance,
    CodegraphSymbolFileStore,
    CodegraphGraphReadStore,
    CodegraphGraphAnalyticsStore,
    CodegraphResidualEdgeStore,
    CodegraphResidualCalibrationStore,
    CodegraphIdentifierStore,
    CodegraphEnvVariableStore,
    CodegraphFieldAccessStore,
    CodegraphOntologyReportStore,
    CodegraphTemporalStore,
    CodegraphDocReferenceStore {}
