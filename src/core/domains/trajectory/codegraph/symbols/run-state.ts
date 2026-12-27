/**
 * Per-run state of the codegraph symbols provider (bd tea-rags-mcp-6vfrj / G2).
 *
 * Pass-1 (`sink.write` → `absorb`) merges each file's aggregates into the
 * run-global maps held here; the pass-1→pass-2 barrier (`seal`) builds the
 * hierarchy view, reverse include-by index and self-dispatch templates; pass-2
 * (`CallEdgeResolutionRunner`) reads them for every `CallContext` and tallies
 * resolve outcomes back into `stats`.
 *
 * The reset seams (`resetTally` / `clearForNextRun` / `clearAll` / `drainMetrics`)
 * clear overlapping but NOT identical field sets on purpose: unifying them is a
 * behaviour change and needs its own TDD cycle.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { readDeclaredDependenciesByLanguage } from "../../../../adapters/filesystem/dependency-manifests.js";
import {
  absoluteConstantDeclarations,
  hasPendingTypeReference,
  materializeDeclarationTypeReference,
  withAssociationDeclarationScopes,
} from "../../../../contracts/absolute-type-ref.js";
import { createIdentifierRecord, identifierEntry } from "../../../../contracts/identifier-record.js";
import { formatResolveRate } from "../../../../contracts/resolve-rate.js";
import {
  rubyInstantiationSiteKey,
  type CallableArgSource,
  type ClassFieldParamLink,
  type CodegraphPass1FileAggregates,
  type DispatchTableDef,
  type FileExtraction,
  type FileResolveStatsEntry,
  type GlobalSymbolTable,
  type HierarchyView,
  type InheritanceEdgeRow,
  type KnownTargetCallArgs,
  type KnownTargetCalleeLocator,
  type ModuleReexport,
  type PackageDeclarationFact,
  type Pass1AggregateReadScope,
  type RelPath,
  type ResolveRunScope,
  type ResolveRunStatsRow,
  type RubyExtendedHookMixin,
  type RubyInstantiationSite,
  type RustMacroUseCrate,
  type SelfDispatchArgTemplate,
  type StructuralContractDecl,
  type SymbolDefinition,
  type TypeDeclarationFact,
} from "../../../../contracts/types/codegraph.js";
import type {
  DeclaredDependenciesByLanguage,
  DependencyManifestSource,
  InstantiationSiteResolver,
  KnownTargetCalleeLocatorFactory,
  RubyTypeRef,
  SchemaColumnAccessorSource,
  StructuralConformanceDeriver,
} from "../../../../contracts/types/language.js";
import type { PipelinePhaseLog } from "../../../../contracts/types/pipeline-phase-log.js";
import type { FileExtractionAbsorbRole, ProviderRunMetrics } from "../../../../contracts/types/provider.js";
import { isDebug } from "../../../../primitives/diagnostics/index.js";
import { MapHierarchyView } from "../hierarchy-view/index.js";
import { emptyResidualExclusionCounts, type ResidualExclusionCounts } from "../residual/residual-site-builder.js";
import {
  deriveClassFieldTypesFromParams,
  foldKnownTargetParamTypes,
  inheritConstructorFieldLinks,
  inheritTypedFields,
  redirectKnownTargetCallArgs,
  type InheritedConstructor,
  type KnownTargetParamTypes,
} from "./call-arg-param-types.js";
import type { CallerParamEvidence, CallerParamTypes } from "./caller-param-types.js";
import { buildHierarchySnapshot, normalizeInheritanceEdges } from "./inheritance-edges.js";
import {
  languageFamilyOf,
  LanguageFamilyRecord,
  languagesReadWith,
  languagesSharingFamilyWith,
} from "./language-family-record.js";
import { paramFamilyFactsOf, paramFamilyFieldChannelOf, type ParamFamilyFieldChannel } from "./param-family.js";
import { selectHydratablePass1Aggregates } from "./pass1-aggregates.js";
import { RECEIVER_KINDS, type ReceiverKind } from "./receiver-kind.js";
import {
  declaresOpenClasses,
  ReopenedClassHeritage,
  settleReopenedClassAncestors,
  settleReopenedClassPrepends,
  settleReopenedClassSuperclass,
  type ReopenedClassAncestors,
} from "./reopened-class-heritage.js";
import {
  HYDRATED_RUN_GLOBAL_MAPS,
  type HydratedRunGlobalMapField,
  type Pass1AggregateSlice,
} from "./run-global-map-registry.js";
import { collectSchemaColumnModels, synthesizeSchemaColumnDefs } from "./schema-column-synthesis.js";
import {
  buildSelfDispatchProbe,
  collectSelfDispatchArgTemplates,
  collectSelfInstantiatingClassMethods,
  deriveServiceEntryReturnTypes,
  discoverSelfDispatchTemplates,
  foldSelfDispatchTemplates,
  propagateSuperDelegatingTemplates,
  SELF_DISPATCH_LANGUAGE,
  selfDispatchAncestors,
  type SelfDispatchMethod,
} from "./self-dispatch-discovery.js";

export interface ReceiverKindTally {
  attempted: number;
  resolved: number;
  // tea-rags-mcp-ykj7 — unresolved-but-external calls (subset of attempted −
  // resolved). Persisted to cg_run_stats.external_skipped.
  externalSkipped: number;
  // bd cai0 — unresolved-but-statically-undeterminable calls (dynamic send(var)).
  // Persisted to cg_run_stats.unresolvable.
  unresolvable: number;
  // Unresolved calls whose member has NO in-project definition; excluded from
  // the inProjectEdgeRecall denominator. Persisted to cg_run_stats.no_in_project_def.
  noInProjectDef: number;
  // bd tea-rags-mcp-83cl7 — unresolved CORE/runtime names on an UNTYPED receiver,
  // where a project homonym defeats the noInProjectDef gate; excluded from the
  // recall denominator. Persisted to cg_run_stats.core_ambiguous.
  coreAmbiguous: number;
  // bd f2jsb/j0pki — over-cap-ambiguous dispatch fan-outs (subset of attempted −
  // resolved): neither a genuine miss nor external. Persisted to cg_run_stats.ambiguous_fanout.
  ambiguousFanout: number;
  // bd tea-rags-mcp-znxg8 — RESOLVED calls that landed on a shared self-dispatch
  // entry node instead of the concrete hook the constant receiver names. Not a
  // miss and read by no rate: an invariant that sits near zero while entry
  // narrowing works. Persisted to cg_run_stats.unnarrowed_template.
  unnarrowedTemplate: number;
  // bd tea-rags-mcp-2m83f.43 — residual sites whose receiver's constraint set
  // settled them to ONE target: a static edge, counted in `resolved` too.
  // Persisted to cg_run_stats.narrowed.
  narrowed: number;
  // bd tea-rags-mcp-2m83f.43 — residual sites whose receiver's constraint set
  // intersected to no project class; they keep the single-member menu. A
  // diagnostic, read by no rate. Persisted to cg_run_stats.narrow_empty.
  narrowEmpty: number;
  // bd tea-rags-mcp-2m83f.49 — RESOLVED calls whose receiver is rooted at a
  // parameter only its callers typed (2m83f.44). Counted in `resolved` too, in
  // no rate. Persisted to cg_run_stats.param_typed.
  paramTyped: number;
  // bd tea-rags-mcp-2m83f.55 — residual sites whose callee is a schema column
  // accessor: moved into `noInProjectDef` (a column has no in-project def) and
  // counted here too. Persisted to cg_run_stats.schema_attribute.
  schemaAttribute: number;
}

export interface RunStats {
  extractedFiles: number;
  fileEdgeCount: number;
  methodEdgeCount: number;
  callsAttempted: number;
  callsResolved: number;
  // tea-rags-mcp-ykj7 — unresolved calls targeting an external library / runtime
  // (`Math.max`, `Net::HTTP.get`), excluded from the resolveSuccessRate
  // denominator. Subset of (callsAttempted − callsResolved).
  callsExternalSkipped: number;
  // bd cai0 — unresolved dynamic send(var) calls with a non-literal target, excluded
  // from the resolveSuccessRate denominator. Subset of (callsAttempted −
  // callsResolved − callsExternalSkipped).
  callsUnresolvable: number;
  // Genuine misses whose member short-name has NO in-project definition — they
  // can never yield an in-project edge, so inProjectEdgeRecall excludes them.
  // Subset of (callsAttempted − callsResolved − callsExternalSkipped − callsUnresolvable).
  callsNoInProjectDef: number;
  // bd tea-rags-mcp-83cl7 — genuine misses on a CORE/runtime name (`each`, `to_s`)
  // through an UNTYPED receiver, whose project def is a same-name coincidence.
  // Excluded from both denominators exactly like callsNoInProjectDef.
  callsCoreAmbiguous: number;
  // bd f2jsb/j0pki — over-cap AMBIGUOUS dispatch fan-outs recorded as a
  // cg_ambiguous_fanout aggregate instead of m edges. Strict recall keeps them in
  // the denominator; coveredRecall counts them as coverage.
  callsAmbiguousFanout: number;
  // bd tea-rags-mcp-2m83f.34 — residual sites a language kept out of
  // cg_residual_call_sites because no menu holds their callee, per rule.
  residualSitesExcluded: ResidualExclusionCounts;
  // bd tea-rags-mcp-2m83f.44 — parameters typed from statically resolved callers.
  callerParamTyping: CallerParamTypingStats;
  // Per-(language, receiver kind) tally (bd tea-rags-mcp-cnqrg, extends j431): the
  // source every aggregate above and every per-kind / per-language summary sums
  // from; persisted per cell to cg_run_stats. Test files never reach it — the
  // codegraph exclusion filter drops them at extraction.
  byLanguageKind: Map<string, Record<ReceiverKind, ReceiverKindTally>>;
  // bd tea-rags-mcp-xpmwg — the same counts per CALLER FILE, for
  // `cg_file_resolve_stats`. One entry per file the run resolved, zero-call
  // files included: a file whose calls all went away must still replace its
  // persisted rows with none. Only kinds the file tallied a call under are kept.
  // Summing it per (language, kind) gives exactly `byLanguageKind`.
  byFile: Map<RelPath, FileResolveTally>;
}

/** One caller file's resolve tally (bd tea-rags-mcp-xpmwg). */
/** What the caller-parameter pass did (bd tea-rags-mcp-2m83f.44); in-memory, read by debug and diagnosis. */
export interface CallerParamTypingStats {
  /** Observation rounds run, the first included; 0 when the pass had nothing to observe. */
  rounds: number;
  /** Pinned call sites observed in the last fold — a cone site once, whatever its arms. */
  observedSites: number;
  /** (callee, parameter) pairs typed and seeded. */
  paramsTyped: number;
  /** (callee, parameter) pairs with typed callers that did not agree on one type. */
  paramsDisagreed: number;
  /** (callee, parameter) pairs refused because untyped callers outnumbered typed ones. */
  paramsOutnumbered: number;
  /** Untyped caller bindings across every observed parameter. */
  untypedCallers: number;
  /** Call sites resolved on a receiver rooted at a caller-typed parameter — `paramTyped`. */
  sitesResolved: number;
}

export function emptyCallerParamTypingStats(): CallerParamTypingStats {
  return {
    rounds: 0,
    observedSites: 0,
    paramsTyped: 0,
    paramsDisagreed: 0,
    paramsOutnumbered: 0,
    untypedCallers: 0,
    sitesResolved: 0,
  };
}

export interface FileResolveTally {
  language: string;
  kinds: Map<ReceiverKind, ReceiverKindTally>;
}

function zeroReceiverKindTally(): ReceiverKindTally {
  return {
    attempted: 0,
    resolved: 0,
    externalSkipped: 0,
    unresolvable: 0,
    noInProjectDef: 0,
    coreAmbiguous: 0,
    ambiguousFanout: 0,
    unnarrowedTemplate: 0,
    narrowed: 0,
    narrowEmpty: 0,
    paramTyped: 0,
    schemaAttribute: 0,
  };
}

export function emptyReceiverKindTally(): Record<ReceiverKind, ReceiverKindTally> {
  const out = {} as Record<ReceiverKind, ReceiverKindTally>;
  for (const kind of RECEIVER_KINDS) out[kind] = zeroReceiverKindTally();
  return out;
}

/** Lazily fetch this language's per-kind tally, creating a zeroed one on first sight. */
export function languageKindTally(stats: RunStats, language: string): Record<ReceiverKind, ReceiverKindTally> {
  let kinds = stats.byLanguageKind.get(language);
  if (!kinds) {
    kinds = emptyReceiverKindTally();
    stats.byLanguageKind.set(language, kinds);
  }
  return kinds;
}

/** Add every counter of `source` onto `target`. */
function addReceiverKindTally(target: ReceiverKindTally, source: ReceiverKindTally): void {
  target.attempted += source.attempted;
  target.resolved += source.resolved;
  target.externalSkipped += source.externalSkipped;
  target.unresolvable += source.unresolvable;
  target.noInProjectDef += source.noInProjectDef;
  target.coreAmbiguous += source.coreAmbiguous;
  target.ambiguousFanout += source.ambiguousFanout;
  target.unnarrowedTemplate += source.unnarrowedTemplate;
  target.narrowed += source.narrowed;
  target.narrowEmpty += source.narrowEmpty;
  target.paramTyped += source.paramTyped;
  target.schemaAttribute += source.schemaAttribute;
}

/**
 * Fold one resolved file's per-kind tally into BOTH run views (bd
 * tea-rags-mcp-xpmwg): the per-(language, kind) totals the run has always
 * reported, and the per-file entry `cg_file_resolve_stats` persists. Registers
 * the language and the file even when every counter is zero — a walked file with
 * no call site is still a resolved file.
 */
export function foldFileKindTally(
  stats: RunStats,
  relPath: RelPath,
  language: string,
  fileKinds: Record<ReceiverKind, ReceiverKindTally>,
): void {
  const languageKinds = languageKindTally(stats, language);
  let file = stats.byFile.get(relPath);
  if (!file) {
    file = { language, kinds: new Map() };
    stats.byFile.set(relPath, file);
  }
  for (const kind of RECEIVER_KINDS) {
    const tally = fileKinds[kind];
    addReceiverKindTally(languageKinds[kind], tally);
    if (tally.attempted === 0) continue;
    let persisted = file.kinds.get(kind);
    if (!persisted) {
      persisted = zeroReceiverKindTally();
      file.kinds.set(kind, persisted);
    }
    addReceiverKindTally(persisted, tally);
  }
}

/**
 * Project the per-(language, kind) tally onto the per-receiver-kind axis by
 * summing across languages — the j431 view consumed by getRunMetrics.
 */
export function aggregateReceiverKinds(stats: RunStats): Record<ReceiverKind, ReceiverKindTally> {
  const out = emptyReceiverKindTally();
  for (const kinds of stats.byLanguageKind.values()) {
    for (const kind of RECEIVER_KINDS) addReceiverKindTally(out[kind], kinds[kind]);
  }
  return out;
}

export function createEmptyRunStats(): RunStats {
  return {
    extractedFiles: 0,
    fileEdgeCount: 0,
    methodEdgeCount: 0,
    callsAttempted: 0,
    callsResolved: 0,
    callsExternalSkipped: 0,
    callsUnresolvable: 0,
    callsNoInProjectDef: 0,
    callsCoreAmbiguous: 0,
    callsAmbiguousFanout: 0,
    residualSitesExcluded: emptyResidualExclusionCounts(),
    callerParamTyping: emptyCallerParamTypingStats(),
    byLanguageKind: new Map(),
    byFile: new Map(),
  };
}

/**
 * Reverse include-by index (bd cai0/2oky5): `out[X]` lists every class that has
 * X as a direct ancestor (superclass, include or prepend). Consumed by the Ruby
 * `super` module-method fallback.
 *
 * Lives here rather than in `provider.ts` so `run-state.ts` does not import its
 * own consumer (a module cycle); `provider.ts` re-exports it for import stability.
 */
export function buildIncludedBy(
  ancestors: Record<string, readonly string[]>,
  prepended: Record<string, readonly string[]>,
): Record<string, string[]> {
  const out: Record<string, string[]> = createIdentifierRecord();
  const add = (child: string, ancestor: string): void => {
    const list = (out[ancestor] ??= []);
    if (!list.includes(child)) list.push(child);
  };
  for (const [child, list] of Object.entries(ancestors)) {
    for (const a of list) add(child, a);
  }
  for (const [child, list] of Object.entries(prepended)) {
    for (const a of list) add(child, a);
  }
  return out;
}

/**
 * {@link buildIncludedBy} per language family (bd tea-rags-mcp-nbf8q): a family
 * contributing only prepends still gets its index, and no family's index names
 * another family's class.
 */
const EMPTY_ANCESTRY: Readonly<Record<string, readonly string[]>> =
  Object.freeze(createIdentifierRecord<readonly string[]>());

/** The hierarchy a family with no inheritance rows sees — stateless, so one instance serves every run. */
const EMPTY_HIERARCHY_VIEW: HierarchyView = new MapHierarchyView(buildHierarchySnapshot([]));

/**
 * One hierarchy view per family, built at the barrier (bd tea-rags-mcp-qea83):
 * the family's declared rows plus the `structural` rows derived for it (bd
 * tea-rags-mcp-39xca.14).
 */
function buildHierarchyViewsPerFamily(
  rowsByFamily: ReadonlyMap<string, readonly InheritanceEdgeRow[]>,
  structuralRowsByFamily: ReadonlyMap<string, readonly InheritanceEdgeRow[]>,
): Map<string, HierarchyView> {
  const out = new Map<string, HierarchyView>();
  for (const family of new Set([...rowsByFamily.keys(), ...structuralRowsByFamily.keys()])) {
    const rows = [...(rowsByFamily.get(family) ?? []), ...(structuralRowsByFamily.get(family) ?? [])];
    out.set(family, new MapHierarchyView(buildHierarchySnapshot(rows)));
  }
  return out;
}

/**
 * One file's structural contracts with the language that declared them (bd
 * tea-rags-mcp-39xca.14) — the language names the family the barrier derives
 * the contracts' conformers in.
 */
export interface StructuralContractFile {
  readonly language: string;
  readonly contracts: readonly StructuralContractDecl[];
}

function buildIncludedByPerFamily(
  ancestors: LanguageFamilyRecord<readonly string[]>,
  prepended: LanguageFamilyRecord<readonly string[]>,
): LanguageFamilyRecord<string[]> {
  const families = new Set<string>();
  for (const [family] of ancestors.families()) families.add(family);
  for (const [family] of prepended.families()) families.add(family);
  const out = new LanguageFamilyRecord<string[]>();
  for (const family of families) {
    out.setFamily(
      family,
      buildIncludedBy(ancestors.peekFamily(family) ?? EMPTY_ANCESTRY, prepended.peekFamily(family) ?? EMPTY_ANCESTRY),
    );
  }
  return out;
}

/**
 * The run-global maps whose NON-EMPTINESS pass-2 tests per file, to decide
 * between the run-global fact and the calling file's own (bd tea-rags-mcp-8zwl9).
 * `instantiatedTypes` is absent: a `Set` already answers `.size` in O(1).
 */
export type RunGlobalMapName =
  | "ancestors"
  | "prependedAncestors"
  | "classExtends"
  | "returnTypes"
  | "ivarTypes"
  | "attributeCastReturnTypes"
  | "relationReaderChains"
  | "structuredReturnTypes";

const RUN_GLOBAL_MAP_NAMES: readonly RunGlobalMapName[] = [
  "ancestors",
  "prependedAncestors",
  "classExtends",
  "returnTypes",
  "ivarTypes",
  "attributeCastReturnTypes",
  "relationReaderChains",
  "structuredReturnTypes",
];

/**
 * The dedupe key of one known-target call-site record (bd tea-rags-mcp-bvalc):
 * identical sites contribute one record, disagreeing ones stay separate so the
 * fold still sees the conflict. Shared by `absorb` and the seal's hydration,
 * so a walked record and its persisted twin collapse into one.
 */
function knownTargetCallArgsKey(record: KnownTargetCallArgs): string {
  return `${record.targets.join("|")} ${JSON.stringify(record.argTypes)}`;
}

let lastResolveRunSeq = 0;

/** A fresh {@link ResolveRunScope}; see `CodegraphRunState#runScope`. */
function mintResolveRunScope(): ResolveRunScope {
  lastResolveRunSeq += 1;
  return Object.freeze({ runSeq: lastResolveRunSeq });
}

/** The run-level answer before any manifest read: no language declares anything known. */
const NO_DECLARED_DEPENDENCIES: DeclaredDependenciesByLanguage = new Map();

export class CodegraphRunState {
  /**
   * Persisted-schema column vocabularies of the registered languages (bd
   * tea-rags-mcp-8l5fo), collected ONCE by the provider's constructor because
   * `factory.create` is expensive. Empty ⇒ the schema pre-pass never runs.
   */
  constructor(
    private readonly schemaColumnSources: readonly SchemaColumnAccessorSource[] = [],
    /**
     * Dependency-manifest readers of the registered languages (bd
     * tea-rags-mcp-w205u.1), collected the same way. Empty ⇒ the manifest walk
     * never runs and every framework vocabulary stays active.
     */
    private readonly dependencyManifestSources: ReadonlyMap<string, DependencyManifestSource> = new Map(),
    /**
     * Structural-conformance derivers of the registered languages, by language
     * (bd tea-rags-mcp-39xca.14), collected the same way. A family whose
     * languages offer none derives no `structural` rows.
     */
    private readonly structuralConformanceByLanguage: ReadonlyMap<string, StructuralConformanceDeriver> = new Map(),
    /**
     * The languages whose resolver reads `typeDeclarations`
     * (`collectTypeDeclarationReaders`, bd tea-rags-mcp-vi0wx). `undefined` —
     * a run state no provider bound, as a harness or a unit test builds it —
     * admits every language, which is the channel's behaviour from before other
     * walkers published it.
     */
    private readonly typeDeclarationReaders?: ReadonlySet<string>,
    /**
     * Known-target callee locators of the registered languages, by language (bd
     * tea-rags-mcp-m99j1.1.42), collected the same way. The parameter-typing
     * barrier asks one about each of its language's call sites no indexed def
     * answers. A language with none folds its candidates as the walker spelled
     * them.
     */
    private readonly knownTargetCalleeLocators: ReadonlyMap<string, KnownTargetCalleeLocatorFactory> = new Map(),
    /**
     * Instantiation-site resolvers of the registered languages, by language (bd
     * tea-rags-mcp-0qaht.65), collected the same way. The barrier asks one about
     * each of its language's sites; a language with none enters its sites into
     * the RTA set as written.
     */
    private readonly instantiationSiteResolvers: ReadonlyMap<string, InstantiationSiteResolver> = new Map(),
    /** bd tea-rags-mcp-msbg7 — where this state's DEBUG `PHASE:` records go; absent ⇒ stderr. */
    private readonly phaseLog?: PipelinePhaseLog,
  ) {}

  /**
   * May `language`'s type declarations enter the run-global map and the
   * persisted pass-1 slice? Only a language whose resolver reads them.
   */
  readsTypeDeclarations(language: string): boolean {
    return this.typeDeclarationReaders === undefined || this.typeDeclarationReaders.has(language);
  }

  /**
   * Per-run counters surfaced via `getRunMetrics()`, read-and-cleared by
   * `CompletionRunner` once per cycle. Held here, not in the sink, so they
   * survive several sink.write/finish pairs within one run (backfill paths).
   */
  stats: RunStats = createEmptyRunStats();

  /**
   * Files pass-1 absorbed, per language — the pass-2 file count, known before
   * pass-2 starts (bd tea-rags-mcp-6aytq). `prepareResolvePass` hands each
   * language its own figure so a resolver primes run-scoped caches only for a
   * bulk pass. Per LANGUAGE: 10,000 Ruby files and 40 TypeScript ones is not a
   * bulk pass for TypeScript.
   */
  readonly extractedFilesByLanguage = new Map<string, number>();

  /**
   * The same files, listed rather than counted (bd tea-rags-mcp-6aytq): the count
   * gates a bulk pass, the list is what a priming resolver builds over —
   * TypeScript roots its whole-project `ts.Program` on it, because the tsconfig
   * include set misses files the run resolves. Released at both clear seams.
   */
  readonly extractedRelPathsByLanguage = new Map<string, RelPath[]>();

  /**
   * Call sites of each walked file that has any (bd tea-rags-mcp-vtuu4): the
   * per-file input TypeScript's closure-batch planner caps a batch's checker
   * load with. Absent means zero. Released at both clear seams.
   */
  readonly extractedCallSitesByRelPath = new Map<RelPath, number>();

  /**
   * Files this run walked that ANOTHER language partition owns (bd
   * tea-rags-mcp-sgo8v): absorbed as `mirror` records, so their pass-1 state is
   * current in the maps above while their graph rows are another worker's to
   * write. Kept apart from the two maps before this one because those count and
   * list what THIS partition resolves — the TypeScript `ts.Program` is rooted on
   * that list, and a Ruby partition that mirrored TypeScript must not build one.
   * Still a walked file for hydration: its persisted slice describes the
   * previous content (see `seal`). Released at both clear seams.
   */
  readonly mirroredRelPaths = new Set<RelPath>();

  /**
   * Per-file SHA256 for the run, threaded in from `FileSignalOptions`
   * (bd tea-rags-mcp-6goqa). The graph finalizer stamps each written file row
   * with its hash so a later run can tell a row that is CURRENT from one that
   * merely EXISTS. Undefined for direct/test callers, which persists NULL and
   * makes the file re-extract rather than be assumed current.
   */
  contentHashes?: ReadonlyMap<string, string>;

  /**
   * The persisted pass-1 slices the MAIN thread read and injected for this run
   * (bd tea-rags-mcp-weno4, via `FileSignalOptions.pass1Aggregates`). The barrier
   * prefers them over its own `graphDb` read; undefined for direct/test callers,
   * which keep the read. Per-RUN and cleared at both release seams below: rows of
   * one collection must never hydrate the next run's registries.
   */
  injectedPass1Aggregates?: readonly CodegraphPass1FileAggregates[];

  /**
   * Per-run aggregation of `FileExtraction.classAncestors` across every file
   * walked in pass-1, keyed by class WITHIN a language family (bd
   * tea-rags-mcp-nbf8q): a variable's bound type is usually declared in a
   * DIFFERENT file than the caller, so per-file ancestor maps are insufficient,
   * and a bare class name is shared across languages, so one run-wide record
   * let a TypeScript `Error` answer for a Ruby one. Pass-2 reads
   * {@link ancestorsFor}; {@link ancestors} is the all-family view.
   */
  private ancestorsByFamily = new LanguageFamilyRecord<readonly string[]>();

  /** The all-family view of {@link ancestorsByFamily} — never a resolver input (see `LanguageFamilyRecord#view`). */
  get ancestors(): Record<string, readonly string[]> {
    return this.ancestorsByFamily.view();
  }

  /** `language`'s family partition of the run-global ancestor map — stable identity for the run. */
  ancestorsFor(language: string): Record<string, readonly string[]> {
    return this.ancestorsByFamily.forLanguage(language);
  }

  /**
   * Per-run set of FQs declared COMPACT (`class A::B::C`), aggregated from
   * `FileExtraction.compactDeclaredClasses`. Passed to the resolver ctx so
   * `canonicalizeAncestorFq` skips the nesting prefix-walk for them (bd
   * lawlq.3.7). Reset alongside ancestors.
   */
  compactClasses = new Set<string>();

  /**
   * Per-run union of `FileExtraction.unresolvedMixinClasses` (bd
   * tea-rags-mcp-2m83f.48): classes carrying a mixin the walker cannot read.
   * Reset alongside `compactClasses`.
   */
  unresolvedMixinClasses = new Set<string>();

  /**
   * Per-run aggregation of `FileExtraction.classPrependedAncestors` (bd
   * tea-rags-mcp-3jvn). Same lifecycle and family partitioning as `ancestors`;
   * walked BEFORE the bound class itself so prepended modules' methods shadow
   * the class's own.
   */
  private prependedAncestorsByFamily = new LanguageFamilyRecord<readonly string[]>();

  /** The all-family view of {@link prependedAncestorsByFamily} — never a resolver input. */
  get prependedAncestors(): Record<string, readonly string[]> {
    return this.prependedAncestorsByFamily.view();
  }

  /** `language`'s family partition of the run-global prepended-ancestor map. */
  prependedAncestorsFor(language: string): Record<string, readonly string[]> {
    return this.prependedAncestorsByFamily.forLanguage(language);
  }

  /**
   * Reverse include-by index built ONCE per family from the frozen ancestor +
   * prepended partitions at the barrier, not per file — `buildIncludedBy` has an
   * inner O(n²) scan. Pass-2 reads it only when BOTH resolver ancestor inputs ARE
   * the family's run-global partitions; the per-file fallback (single-file / test
   * mode) still computes fresh.
   */
  private includedByFamily = new LanguageFamilyRecord<string[]>();

  /** The all-family view of the include-by index — never a resolver input. */
  get includedBy(): Record<string, string[]> {
    return this.includedByFamily.view();
  }

  /** `language`'s family include-by index, as built at the barrier. */
  includedByFor(language: string): Record<string, string[]> {
    return this.includedByFamily.forLanguage(language);
  }

  /**
   * Per-run aggregation of `FileExtraction.classExtends` (bd tea-rags-mcp-d29r):
   * single-inheritance parent map merged across files, so `super()` routes to the
   * parent regardless of which file declares it. Partitioned by language family
   * like `ancestors` (bd tea-rags-mcp-nbf8q).
   */
  private classExtendsByFamily = new LanguageFamilyRecord<string>();

  /** The all-family view of {@link classExtendsByFamily} — never a resolver input. */
  get classExtends(): Record<string, string> {
    return this.classExtendsByFamily.view();
  }

  /** `language`'s family partition of the run-global single-inheritance map. */
  classExtendsFor(language: string): Record<string, string> {
    return this.classExtendsByFamily.forLanguage(language);
  }

  /**
   * Per-run aggregation of `FileExtraction.classSchemaTables` (bd
   * tea-rags-mcp-8l5fo): `class FQ → explicit ORM table override`, read ONCE at
   * the barrier to decide which model owns each schema table. Lifecycle as `classExtends`.
   */
  schemaTables: Record<string, string> = createIdentifierRecord();

  /**
   * Raw persisted-schema snapshot contents for the CURRENT run, keyed by the
   * declaring language's `schemaRelPath` and read ONCE by {@link loadSchemaSnapshots}
   * — the barrier (`seal`) has no `root` of its own. bd tea-rags-mcp-8l5fo.
   */
  schemaSnapshots: Record<string, string> = createIdentifierRecord();
  private schemaSnapshotsLoaded = false;

  /**
   * Per-run aggregation of `FileExtraction.functionReturnTypes` (bd
   * tea-rags-mcp-6g9c): `functionName → declaredReturnTypeName`, so `x := New();
   * x.method()` binds even when `New` lives in another file. Lifecycle as `classExtends`.
   *
   * Partitioned by language family (bd tea-rags-mcp-qea83): Go keys a METHOD by
   * its bare name and Ruby keys every method so, so one run-wide record let a Go
   * `get` type a Ruby `get`'s result. Pass-2 reads {@link returnTypesFor};
   * {@link returnTypes} is the all-family view.
   */
  private returnTypesByFamily = new LanguageFamilyRecord<string>();

  /**
   * Which file each {@link returnTypesByFamily} entry came from, per family
   * partition — the tie-break of {@link mergeReturnTypes}. Keyed by the partition
   * OBJECT, so a reset seam that replaces the store forgets its declarers with it.
   */
  private readonly returnTypeDeclarers = new WeakMap<Record<string, string>, Map<string, RelPath>>();

  /**
   * Per-file contributions to an OPEN class's three heritage maps — ancestors,
   * prepends, superclass — settled by {@link mergeClassHeritage} so a class
   * reopened across files gets the union of its reopenings whatever the absorb
   * order or walked set (bd tea-rags-mcp-89k7k.35.30). Keyed by partition object,
   * like {@link returnTypeDeclarers}.
   */
  private readonly reopenedAncestors = new ReopenedClassHeritage<ReopenedClassAncestors, readonly string[]>(
    settleReopenedClassAncestors,
  );
  private readonly reopenedPrepends = new ReopenedClassHeritage<readonly string[], readonly string[]>(
    settleReopenedClassPrepends,
  );
  private readonly reopenedSuperclasses = new ReopenedClassHeritage<string, string>(settleReopenedClassSuperclass);

  /** The all-family view of {@link returnTypesByFamily} — never a resolver input. */
  get returnTypes(): Record<string, string> {
    return this.returnTypesByFamily.view();
  }

  /** `language`'s family partition of the run-global return-type map — stable identity for the run. */
  returnTypesFor(language: string): Record<string, string> {
    return this.returnTypesByFamily.forLanguage(language);
  }

  /**
   * Per-run union of `FileExtraction.instantiatedTypes` (bd tea-rags-mcp-pffv),
   * so `ConeDispatchResolver` can RTA-prune a CHA cone regardless of which file
   * does the `Klass.new`. Lifecycle as `returnTypes`. From `seal` on it also
   * holds every {@link rubyInstantiationSites} entry, resolved — rebuilt at each
   * seal from {@link directInstantiatedTypes} so a stale resolution never lingers.
   */
  readonly instantiatedTypes = new Set<string>();

  /** The walkers' own `instantiatedTypes`, before any site is resolved into the set. */
  private readonly directInstantiatedTypes = new Set<string>();

  /**
   * Per-run union of `FileExtraction.rubyInstantiationSites` (bd
   * tea-rags-mcp-0qaht.65), keyed by language and site identity. UNRESOLVED:
   * which class a site names depends on what the whole run declares, so `seal`
   * resolves every entry — walked and hydrated alike — into
   * {@link instantiatedTypes}. Lifecycle as `instantiatedTypes`.
   */
  readonly rubyInstantiationSites = new Map<string, { language: string; site: RubyInstantiationSite }>();

  /**
   * Per-run union of `FileExtraction.extendedHookMixins` (bd
   * tea-rags-mcp-89k7k.35.31): module FQ → what its `self.extended` hook
   * includes / prepends into the extender. Cross-file by construction — the
   * `extend M` an instance lookup drops sits in another file than M's hook.
   * A module reopened across files contributes every file's injections, each
   * once. Lifecycle as `instantiatedTypes`.
   */
  extendedHookMixins: Record<string, readonly RubyExtendedHookMixin[]> = createIdentifierRecord();
  /** Ruby-only cast declarations retain their owner and source across the run. */
  attributeCastReturnTypes: Record<string, RubyTypeRef> = createIdentifierRecord();
  /** Ruby relation single-record reader chains, owner-keyed across the run (bd tea-rags-mcp-m99j1.2.4). */
  relationReaderChains: Record<string, readonly string[]> = createIdentifierRecord();

  /**
   * Per-run aggregation of `FileExtraction.ivarTypes` (`fqClassName → "@ivar" →
   * typeName`) for the precise `@ivar.method()` path. Last-write-wins on a
   * duplicate class key. Stays empty while no type source emits `kind:"ivar"`
   * facts (bd tea-rags-mcp-wr7ku) — expected, not a wiring defect.
   */
  ivarTypes: Record<string, Record<string, string>> = createIdentifierRecord();

  /**
   * Per-run aggregation of `FileExtraction.structuredReturnTypes`
   * (`"<fqClass>#method" → RubyTypeRef`) for the precise structured-return path,
   * which keeps union / container refs across files. Last-write-wins.
   *
   * Partitioned by language family (bd tea-rags-mcp-qea83): Ruby, Python and
   * Swift all key a class member `Cls#m`, and a top-level class's name is bare
   * in each. Pass-2 reads {@link structuredReturnTypesFor}.
   */
  private structuredReturnTypesByFamily = new LanguageFamilyRecord<RubyTypeRef>();

  /** The all-family view of {@link structuredReturnTypesByFamily} — never a resolver input. */
  get structuredReturnTypes(): Record<string, RubyTypeRef> {
    return this.structuredReturnTypesByFamily.view();
  }

  /** `language`'s family partition of the run-global structured-return map — stable identity for the run. */
  structuredReturnTypesFor(language: string): Record<string, RubyTypeRef> {
    return this.structuredReturnTypesByFamily.forLanguage(language);
  }

  /**
   * Per-run aggregation of `FileExtraction.classFieldTypesByClassKey` (bd
   * tea-rags-mcp-f0xaa): `"<relPath>::<dotted class FQ>" → field → typeName`, so
   * Python's MRO field fold sees a base class's fields from a subclass in another file.
   *
   * Deliberately NOT a {@link RunGlobalMapName}: every reader indexes it by key,
   * so an absent map reads the same as an empty one. Last-write-wins on a
   * duplicate class key, mirroring `ivarTypes`; reset at the same seams.
   */
  classFieldTypesByClassKey: Record<string, Record<string, string>> = createIdentifierRecord();

  /**
   * Per-run aggregation of `FileExtraction.classFieldCallResults` (bd
   * tea-rags-mcp-w205u, E4.6c): `"<relPath>::<dotted class FQ>" → field → callee
   * SPELLING` for fields a walker cannot type, folded ONE level against
   * `structuredReturnTypes` at resolve time. Same key shape and lifecycle as
   * `classFieldTypesByClassKey`. NOT persisted.
   */
  classFieldCallResults: Record<string, Record<string, string>> = createIdentifierRecord();

  /**
   * Per-run `FileExtraction.moduleReexports`, keyed by the relPath that wrote each
   * list (bd tea-rags-mcp-xpl83.3), so the import mapper can see past a package
   * that only re-exports a name. Assignment, not union: a re-walk must REPLACE
   * what the file said, never keep a statement it has since deleted.
   */
  moduleReexports: Record<string, readonly ModuleReexport[]> = createIdentifierRecord();

  /**
   * Per-run `FileExtraction.moduleValueTypes` — `<relPath>::<name>` → what a
   * module-scope value holds (P4, bd tea-rags-mcp-m99j1.1.15). The key names the
   * declaring file, so two files never collide and a plain key-wise write is
   * the union.
   */
  moduleValueTypes: Record<string, RubyTypeRef> = createIdentifierRecord();

  /**
   * Per-run `FileExtraction.callableArgSources` — `<relPath>::<callee member>`
   * → the function references that file passes into the callee (P2, bd
   * tea-rags-mcp-m99j1.1.19). The key names the passing file, so a plain
   * key-wise write is the union.
   */
  callableArgSources: Record<string, CallableArgSource[]> = createIdentifierRecord();

  /**
   * Per-run `FileExtraction.buildConstraint`, keyed by the relPath that declared
   * it (bd tea-rags-mcp-e6xx) — Go's tie-breaker between build-tag twins. A
   * re-walk REPLACES the file's entry, and a walk that finds no constraint
   * deletes it: the file no longer carries one. Hydrated at `seal` for every
   * file the run did not walk (`pass1Hydrators`), so an incremental run tells
   * the twins apart exactly as a full one does.
   */
  buildConstraintsByFile: Record<string, string> = createIdentifierRecord();

  /**
   * Per-run `FileExtraction.typeDeclarations`, keyed by the relPath that declares
   * each list (bd tea-rags-mcp-y99pg.1). Same grain and lifecycle as
   * `moduleReexports`: the list is the file's whole truth about its type
   * declarations, so a re-walk REPLACES it and a walk that finds none deletes it.
   */
  typeDeclarations: Record<string, readonly TypeDeclarationFact[]> = createIdentifierRecord();

  /**
   * Per-run `FileExtraction.rustMacroUseCrates`, keyed by the Rust crate-root
   * relPath that declares each list (bd tea-rags-mcp-s3i8m.4 B2). Same grain
   * and lifecycle as `typeDeclarations`: a re-walk REPLACES the list and a walk
   * that finds none deletes it.
   */
  rustMacroUseCratesByFile: Record<string, readonly RustMacroUseCrate[]> = createIdentifierRecord();

  /**
   * Per-run `FileExtraction.rustUseImports`, keyed by the Rust file's relPath
   * (bd tea-rags-mcp-s3i8m letCall S4a). Same lifecycle as
   * `rustMacroUseCratesByFile`: a re-walk REPLACES the list, a walk that finds
   * none deletes it.
   */
  rustUseImportsByFile: Record<string, readonly string[]> = createIdentifierRecord();

  /**
   * Per-run `FileExtraction.packageDeclaration`, keyed by the JVM file's relPath
   * (bd tea-rags-mcp-d9z2r.2). Same lifecycle as `rustUseImportsByFile`.
   */
  packageDeclarationsByFile: Record<string, PackageDeclarationFact> = createIdentifierRecord();

  /**
   * Per-run `FileExtraction.structuralContracts`, keyed by the relPath that
   * declares them, with that file's language (bd tea-rags-mcp-39xca.14). Same
   * grain and lifecycle as `typeDeclarations`: a re-walk REPLACES the file's
   * entry and a walk that finds none deletes it. The barrier derives the
   * family's `structural` hierarchy rows from every entry.
   */
  structuralContracts: Record<string, StructuralContractFile> = createIdentifierRecord();

  /**
   * The `structural` rows the barrier derived, by family (bd
   * tea-rags-mcp-39xca.14). Kept apart from {@link inheritanceRowsByFamily} on
   * purpose: those rows are what pass-2 persists and what the nominal
   * diagnostic reports, and a derived row is neither.
   */
  private structuralRowsByFamily = new Map<string, InheritanceEdgeRow[]>();

  /**
   * Per-run aggregation of `FileExtraction.dispatchTables` keyed by table NAME
   * (bd tea-rags-mcp-n0zj); several files may declare one name, and the resolver
   * disambiguates by the caller's import map. Re-walking a file replaces its own
   * entry (dedup by relPath).
   */
  dispatchTables: Record<string, DispatchTableDef[]> = createIdentifierRecord();

  /**
   * Per-run aggregation of `FileExtraction.callbackParams` keyed by the
   * function/method symbolId (bd tea-rags-mcp-n0zj). Merged across pass-1
   * files so the resolver's bounded inter-procedural join sees a callee's
   * invoked param positions regardless of which file declared it.
   */
  callbackParams: Record<string, number[]> = createIdentifierRecord();

  /**
   * Per-run normalized inheritance rows (bd tea-rags-mcp-o17v2), accumulated so
   * the barrier builds a complete `MapHierarchyView` BEFORE any file resolves:
   * edges are persisted per file DURING pass-2, so the DB is incomplete when the
   * first CHA cone needs `getDescendants`.
   *
   * Partitioned by language family (bd tea-rags-mcp-qea83): rows are keyed by
   * class NAME, so a TypeScript and a Ruby `Error` shared one descendant cone.
   * Written only through {@link absorbInheritanceRows} and the seal hydrator;
   * {@link inheritanceRows} is the all-family view.
   */
  private inheritanceRowsByFamily = new Map<string, InheritanceEdgeRow[]>();

  /** Every family's rows, concatenated — a diagnostic view, never a resolver input. */
  get inheritanceRows(): readonly InheritanceEdgeRow[] {
    return [...this.inheritanceRowsByFamily.values()].flat();
  }

  /** Accumulate one file's normalized inheritance rows into `language`'s family. */
  absorbInheritanceRows(language: string, rows: readonly InheritanceEdgeRow[]): void {
    if (rows.length === 0) return;
    const family = languageFamilyOf(language);
    const bucket = this.inheritanceRowsByFamily.get(family);
    if (bucket === undefined) this.inheritanceRowsByFamily.set(family, [...rows]);
    else bucket.push(...rows);
  }

  /**
   * Bidirectional class-hierarchy views built per family from the inheritance
   * rows at the barrier (bd tea-rags-mcp-o17v2, qea83); pass-2 threads
   * {@link hierarchyViewFor} into every `CallContext.hierarchy`. `undefined`
   * until the barrier runs (and on reset) — the cone resolver treats absent as
   * "no cone". `all` caches the all-family view on first read.
   */
  private hierarchyByFamily: { perFamily: Map<string, HierarchyView>; all?: HierarchyView } | undefined;

  /**
   * The all-family hierarchy view — diagnostics and tests, never a resolver
   * input. With one family it IS that family's view.
   */
  get hierarchyView(): HierarchyView | undefined {
    const built = this.hierarchyByFamily;
    if (built === undefined) return undefined;
    if (built.all === undefined) {
      const [only, ...rest] = built.perFamily.values();
      built.all =
        only !== undefined && rest.length === 0
          ? only
          : new MapHierarchyView(
              buildHierarchySnapshot([...this.inheritanceRows, ...[...this.structuralRowsByFamily.values()].flat()]),
            );
    }
    return built.all;
  }

  /** `language`'s family hierarchy as built at the barrier; an empty view for a family with no rows. */
  hierarchyViewFor(language: string): HierarchyView | undefined {
    const built = this.hierarchyByFamily;
    if (built === undefined) return undefined;
    return built.perFamily.get(languageFamilyOf(language)) ?? EMPTY_HIERARCHY_VIEW;
  }

  /**
   * Per-run self-dispatch method candidates (DEFECT 2): one LIGHT record per
   * self-calling method (symbolId + enclosing type + bare hook names), never the
   * chunks, so the NDJSON-spill heap bound holds. Ruby files only.
   */
  selfDispatchMethods: SelfDispatchMethod[] = [];

  /**
   * Run-global `templateMethodSymbolId → abstractHookMember` map (DEFECT 2) built
   * at the barrier for every `CallContext.selfDispatchTemplates`. Empty until the
   * barrier runs — the Ruby entry strategy CONTINUEs when it is empty.
   */
  selfDispatchTemplates: Record<string, string> = createIdentifierRecord();

  /**
   * Run-global self-instantiating CLASS-method symbolIds (DEFECT 2 v2), built at
   * the barrier: the Ruby entry strategy bridges a class entry to the same-named
   * instance template (`self.call → new.call`). Empty until the barrier runs.
   */
  selfInstantiatingClassMethods: string[] = [];

  /**
   * Run-global `methodSymbolId → argument template` registry (bd
   * tea-rags-mcp-emazx), built at the barrier from the walked AND hydrated
   * self-dispatch methods: the Ruby entry strategy's step 2d composes the hook
   * name from the call site's literal argument. Empty until the barrier runs.
   */
  selfDispatchArgTemplates: Record<string, SelfDispatchArgTemplate> = createIdentifierRecord();

  /**
   * Per-run known-target call-site argument types (bd tea-rags-mcp-bvalc), DEDUPED
   * by (targets, argTypes): the fold over agreement is idempotent, so identical
   * sites contribute one record while disagreeing sites still conflict. Fed by
   * every language in the parameter family (`paramFamilyFieldChannelOf`).
   */
  readonly knownTargetCallArgs = new Map<string, KnownTargetCallArgs>();

  /**
   * The language that emitted each {@link knownTargetCallArgs} record, by the
   * same dedupe key (bd tea-rags-mcp-m99j1.1.42) — which language's callee
   * locator the barrier may ask about it. Written beside every record, walked
   * or hydrated, so both runs route identically.
   */
  private readonly knownTargetCallArgsLanguage = new Map<string, string>();

  /**
   * Per-run method-definition index `fold coordinate → positional param names` (bd
   * tea-rags-mcp-bvalc). Maps an argument POSITION to a parameter NAME at the
   * barrier and, holding only real definitions, gates which constant-lookup
   * candidate is the actual callee.
   */
  paramNames: Record<string, readonly string[]> = createIdentifierRecord();

  /**
   * Per-run aggregation of `FileExtraction.classFieldParamLinks` (bd
   * tea-rags-mcp-bvalc): `fqClass → "@ivar" → (method, param)` for fields copied
   * verbatim from a parameter. Merged run-global because a class reopened across
   * files must present ONE link set to the barrier fold.
   */
  classFieldParamLinks: Record<string, Record<string, ClassFieldParamLink>> = createIdentifierRecord();

  /**
   * The same links from languages whose fields live on the run-global
   * `classFieldTypesByClassKey` (bd tea-rags-mcp-m99j1.1.17). Kept apart from
   * {@link classFieldParamLinks} because a field derived from them lands on
   * THAT channel, gated by its own keys — so a run with none of these leaves
   * the class-keyed map exactly as the walkers wrote it. A PARTITION of the
   * `classFieldParamLinks` channel, not a channel of its own: persisted and
   * hydrated through that slice field and routed by the slice's language, so it
   * carries no `RUN_GLOBAL_MAP_PERSISTENCE` entry and stays private.
   */
  private classKeyedFieldParamLinks: Record<string, Record<string, ClassFieldParamLink>> = createIdentifierRecord();

  /**
   * Coordinates (`"fqClass|@ivar"`) the walker typed on its own anywhere in the
   * run (bd tea-rags-mcp-bvalc). The derived-field fold skips these, so
   * inference and declaration always beat derivation — checked run-global
   * because the competing assignment may live in another file of a reopened
   * class. A key SET, not the map: only membership is ever asked.
   */
  readonly typedClassFields = new Set<string>();

  /**
   * Run-global `"<fqType>#<member>" → paramName → type`, folded at the barrier
   * from `knownTargetCallArgs` (bd tea-rags-mcp-bvalc). Seeded into each
   * method chunk's `localBindings` during pass-2. Empty until the barrier runs.
   */
  paramTypes: KnownTargetParamTypes = createIdentifierRecord();

  /**
   * Run-global `fqClass → "@ivar" → typeName` derived at the barrier by joining
   * `classFieldParamLinks` against `paramTypes` (bd tea-rags-mcp-bvalc).
   * Overlaid UNDER each file's own `classFieldTypes` in pass-2. Empty until the
   * barrier runs — an empty overlay leaves the channel byte-identical.
   */
  derivedClassFieldTypes: Record<string, Record<string, string>> = createIdentifierRecord();
  /** Ruby-only, caller-derived nominal unions beside the single-name field map (bd 58rsl). */
  derivedClassFieldUnionTypes: Record<string, Record<string, RubyTypeRef>> = createIdentifierRecord();
  private barrierDerivedClassFieldUnionTypes: Record<string, Record<string, RubyTypeRef>> = createIdentifierRecord();

  /**
   * The barrier's own share of {@link derivedClassFieldTypes} — `classFieldParamLinks`
   * joined against `paramTypes` — kept apart so the caller-parameter pass can
   * re-derive its share each round without the two multiplying (bd
   * tea-rags-mcp-k7l81): a field the barrier derived is taken, and a field the
   * callers type is added under it.
   */
  private barrierDerivedClassFieldTypes: Record<string, Record<string, string>> = createIdentifierRecord();

  /**
   * Run-global `callee symbolId → param → type` the caller-parameter pass typed
   * from statically resolved call sites (bd tea-rags-mcp-2m83f.44). Seeded into
   * `localBindings` under {@link paramTypes}, which wins a shared name. Empty
   * until that pass runs.
   */
  callerParamTypes: KnownTargetParamTypes = createIdentifierRecord();

  /**
   * Everything the callers said per (callee, parameter) — agreed type, every
   * distinct type, typed and untyped caller counts (bd tea-rags-mcp-2m83f.44).
   * The port the receiver constraint set reads: a parameter whose callers
   * disagree is still a union worth intersecting there.
   */
  callerParamEvidence: CallerParamTypes = createIdentifierRecord();

  /** The barrier's share of the derived field types — see {@link deriveFieldsFromCallers} in the caller-parameter pass. */
  barrierDerivedFields(): Readonly<Record<string, Readonly<Record<string, string>>>> {
    return this.barrierDerivedClassFieldTypes;
  }

  barrierDerivedFieldUnions(): Readonly<Record<string, Readonly<Record<string, RubyTypeRef>>>> {
    return this.barrierDerivedClassFieldUnionTypes;
  }

  /** The callers' evidence for one parameter of `symbolId`, or `undefined` when no exact-edge caller bound it. */
  callerParamEvidenceOf(symbolId: string, param: string): CallerParamEvidence | undefined {
    return identifierEntry(this.callerParamEvidence, symbolId)?.[param];
  }

  /**
   * Every dependency this run's project DECLARES, per language from that
   * language's own manifests, read ONCE by {@link loadDeclaredDependencies}.
   * A per-file context carries only its language's set
   * ({@link declaredDependenciesFor}): Python gates its framework vocabularies
   * on it, Ruby its gem-gated DSL catalogue. A language with no entry has no
   * manifest ⇒ every vocabulary ACTIVE; an empty set gates every conditional
   * vocabulary off. Reset alongside `compactClasses` (bd tea-rags-mcp-w205u.1,
   * adx5p.1, m99j1.1.8).
   */
  declaredDependencies: DeclaredDependenciesByLanguage = NO_DECLARED_DEPENDENCIES;
  private declaredDependenciesLoaded = false;

  /**
   * Absolute root of the project the CURRENT run indexes, recorded by
   * {@link bindProjectRoot} and attached to every resolver `CallContext`.
   * Resolvers with project-rooted state (TypeScript tsconfig / file probe /
   * `ts.Program`) bind to it lazily, because the provider is constructed before
   * any project is known. Lifecycle as `declaredDependencies`.
   */
  projectRoot: string | undefined = undefined;

  /**
   * Has anything been written into each run-global map yet? Pass-2 asks once per
   * map per FILE; deriving it from `Object.keys` cost files × maps × map-size (bd
   * tea-rags-mcp-8zwl9). Written ONLY by {@link markContributed} /
   * {@link clearContributed} and read only by {@link hasRunGlobalEntries} — an
   * index can disagree with the map it describes, so its writers stay paired.
   */
  private readonly contributedRunGlobals: Record<RunGlobalMapName, boolean> = {
    ancestors: false,
    prependedAncestors: false,
    classExtends: false,
    returnTypes: false,
    ivarTypes: false,
    attributeCastReturnTypes: false,
    relationReaderChains: false,
    structuredReturnTypes: false,
  };

  private currentRunScope: ResolveRunScope = mintResolveRunScope();

  /**
   * The identity of the resolve run in progress (bd tea-rags-mcp-39xca.6),
   * handed to every `CallContext` through `ResolverInputs`. Minted afresh at the
   * pass-1→pass-2 barrier and at every reset seam, so a resolver memo keyed on
   * it cannot serve an earlier pass's answer — whatever the pooled symbol table,
   * or a channel written into in place, still looks like.
   */
  get runScope(): ResolveRunScope {
    return this.currentRunScope;
  }

  private beginRunScope(): void {
    this.currentRunScope = mintResolveRunScope();
  }

  /**
   * How one persisted pass-1 slice folds into each HYDRATED map (bd
   * tea-rags-mcp-39xca.6). Keyed by `HydratedRunGlobalMapField`, derived from
   * `RUN_GLOBAL_MAP_PERSISTENCE`: declaring a map `hydrate` fails the type check
   * until it has an entry here, and flipping one to `batchOnly` fails it until
   * the entry goes. Every entry reads its map through `this` at call time,
   * because the reset seams REASSIGN the maps.
   *
   * Every keyed entry is batch-wins — a coordinate this run already walked is a
   * FRESH fact and outranks the persisted one, which still describes the file's
   * previous content — except `returnTypes`, whose bare-name key two LIVE files
   * can share, so it is settled by declaring file instead (bd 39xca.15).
   */
  private readonly pendingDeclarationReturns = new Map<string, RubyTypeRef>();
  private readonly materializedDeclarationReturns = new Map<string, RubyTypeRef>();

  /** Split source references from usable types; persistence keeps the original extraction. */
  private mergeStructuredReturnTypes(
    language: string,
    source: Readonly<Record<string, RubyTypeRef>> | undefined,
    policy: "overwrite" | "keep",
  ): void {
    if (language !== "ruby" || source === undefined) {
      this.mergeIntoFamily(this.structuredReturnTypesByFamily, language, source, "structuredReturnTypes", policy);
      return;
    }
    const ready: Record<string, RubyTypeRef> = createIdentifierRecord();
    const partition = this.structuredReturnTypesByFamily.forLanguage(language);
    for (const [key, ref] of Object.entries(source)) {
      if (policy === "keep" && (key in partition || this.pendingDeclarationReturns.has(key))) continue;
      if (hasPendingTypeReference(ref)) {
        delete partition[key];
        this.pendingDeclarationReturns.set(key, ref);
        this.markContributed("structuredReturnTypes");
      } else {
        this.pendingDeclarationReturns.delete(key);
        ready[key] = ref;
      }
    }
    this.mergeIntoFamily(this.structuredReturnTypesByFamily, language, ready, "structuredReturnTypes", policy);
  }

  private async materializeDeclarationReturns(resolveSymbolTable: () => Promise<GlobalSymbolTable>): Promise<void> {
    const partition = this.structuredReturnTypesByFamily.forLanguage("ruby");
    for (const [key, ref] of this.materializedDeclarationReturns) {
      if (partition[key] === ref) delete partition[key];
    }
    this.materializedDeclarationReturns.clear();
    if (this.pendingDeclarationReturns.size === 0) return;
    const symbolTable = await resolveSymbolTable();
    const declared = (name: string): boolean =>
      absoluteConstantDeclarations(name, symbolTable, (path) => /\.(?:rb|rake|gemspec)$/.test(path)).length > 0;
    for (const [key, raw] of this.pendingDeclarationReturns) {
      if (key in partition) continue;
      const ref = materializeDeclarationTypeReference(raw, declared);
      if (ref === undefined) continue;
      partition[key] = ref;
      this.materializedDeclarationReturns.set(key, ref);
      this.markContributed("structuredReturnTypes");
    }
  }

  private readonly pass1Hydrators: {
    readonly [M in HydratedRunGlobalMapField]: (slice: Pass1AggregateSlice) => void;
  } = {
    // The three class-name maps hydrate into the SLICE's language family (bd
    // tea-rags-mcp-nbf8q), so batch-wins is judged within a family: a walked
    // Ruby `Error` outranks a persisted Ruby one and never a TypeScript one.
    // An OPEN-class language is the exception: a hydrated slice is another
    // reopening of the class, folded exactly as `absorb` folds a walked one
    // (bd tea-rags-mcp-89k7k.35.30) — see `mergeClassHeritage`.
    ancestors: (slice) => {
      if (declaresOpenClasses(slice.language)) {
        this.mergeClassHeritage(slice, "ancestors");
        return;
      }
      this.mergeIntoFamily(this.ancestorsByFamily, slice.language, slice.classAncestors, "ancestors", "keep");
    },
    prependedAncestors: (slice) => {
      if (declaresOpenClasses(slice.language)) {
        this.mergeClassHeritage(slice, "prependedAncestors");
        return;
      }
      this.mergeIntoFamily(
        this.prependedAncestorsByFamily,
        slice.language,
        slice.classPrependedAncestors,
        "prependedAncestors",
        "keep",
      );
    },
    classExtends: (slice) => {
      if (declaresOpenClasses(slice.language)) {
        this.mergeClassHeritage(slice, "classExtends");
        return;
      }
      this.mergeIntoFamily(this.classExtendsByFamily, slice.language, slice.classExtends, "classExtends", "keep");
    },
    compactClasses: (slice) => {
      for (const fq of slice.compactDeclaredClasses ?? []) this.compactClasses.add(fq);
    },
    // Ancestor symbol_ids stay null exactly as they do on the pass-1 path: the
    // hierarchy view reads by fq NAME, and pass-2's per-file persist owns the
    // symbol_id binding for the rows it writes. Runs for EVERY slice, not only
    // one carrying `inheritanceEdges`: the legacy class* records feed it too.
    inheritanceRows: (slice) => {
      this.absorbInheritanceRows(
        slice.language,
        normalizeInheritanceEdges(slice, () => null),
      );
    },
    selfDispatchMethods: (slice) => {
      if (slice.selfDispatchMethods !== undefined) this.selfDispatchMethods.push(...slice.selfDispatchMethods);
    },
    // Return types (bd tea-rags-mcp-8qyax). `markContributed` matters here —
    // without it pass-2 falls back to each file's own maps, the batch-scoped
    // behaviour being repaired. Both hydrate into the slice's language family
    // (bd tea-rags-mcp-qea83), so batch-wins is judged within a family.
    structuredReturnTypes: (slice) => {
      this.mergeStructuredReturnTypes(slice.language, slice.structuredReturnTypes, "keep");
    },
    attributeCastReturnTypes: (slice) => {
      for (const [key, value] of Object.entries(slice.attributeCastReturnTypes ?? {})) {
        if (this.attributeCastReturnTypes[key] === undefined) this.attributeCastReturnTypes[key] = value;
        this.markContributed("attributeCastReturnTypes");
      }
    },
    relationReaderChains: (slice) => {
      for (const [key, value] of Object.entries(slice.relationReaderChains ?? {})) {
        if (this.relationReaderChains[key] === undefined) this.relationReaderChains[key] = value;
        this.markContributed("relationReaderChains");
      }
    },
    // NOT batch-wins: keyed by a bare function name, so a hydrated slice is a
    // different, live declaration of the name rather than a stale copy of a
    // walked one (bd tea-rags-mcp-39xca.15) — see `mergeReturnTypes`.
    returnTypes: (slice) => {
      this.mergeReturnTypes(slice.language, slice.functionReturnTypes, slice.relPath);
    },
    // The Python pair (bd tea-rags-mcp-4yvms). No `markContributed`: neither is a
    // {@link RunGlobalMapName} — `buildResolverInputs` hands both to pass-2
    // unconditionally, so there is no per-file fallback for a flag to switch to.
    //
    // Batch-wins at the CLASS KEY, never merged field-by-field: the walked
    // extraction is the whole truth about that class, so a persisted row that
    // still lists a field the class has since dropped must not top it up.
    classFieldTypesByClassKey: (slice) => {
      for (const [classKey, fields] of Object.entries(slice.classFieldTypesByClassKey ?? {})) {
        if (classKey in this.classFieldTypesByClassKey) continue;
        this.classFieldTypesByClassKey[classKey] = fields;
      }
    },
    // Batch-wins on the DECLARING relPath, the grain `absorb` replaces this
    // channel at. Unreachable while `selectHydratablePass1Aggregates` drops walked
    // files, and kept so "the walked list is the whole truth about one file" is a
    // property of this merge, not of the filter upstream of it.
    moduleReexports: (slice) => {
      if (slice.moduleReexports !== undefined && !(slice.relPath in this.moduleReexports)) {
        this.moduleReexports[slice.relPath] = slice.moduleReexports;
      }
    },
    // Batch-wins per key, like every keyed channel: a walked file's values are
    // the current truth, and its keys carry its relPath.
    moduleValueTypes: (slice) => {
      for (const [key, ref] of Object.entries(slice.moduleValueTypes ?? {})) {
        if (!(key in this.moduleValueTypes)) this.moduleValueTypes[key] = ref;
      }
    },
    // Same shape: keys carry the passing file's relPath (P2).
    callableArgSources: (slice) => {
      for (const [key, sources] of Object.entries(slice.callableArgSources ?? {})) {
        if (!(key in this.callableArgSources)) this.callableArgSources[key] = sources;
      }
    },
    // The RTA instantiation set (bd 39xca.15): a union, exactly as `absorb`
    // builds it. Nothing to displace — a walked file's own row is skipped, so a
    // hydrated instantiation is another file's live one.
    instantiatedTypes: (slice) => {
      this.addDirectInstantiatedTypes(slice.instantiatedTypes);
    },
    // Ruby extended-hook mixins (bd 89k7k.35.31): the same union `absorb` builds.
    extendedHookMixins: (slice) => {
      this.mergeExtendedHookMixins(slice.extendedHookMixins);
    },
    // Ruby instantiation sites (bd 0qaht.65): the same union `absorb` builds;
    // the seal resolves them after hydration, over walked and hydrated alike.
    rubyInstantiationSites: (slice) => {
      this.addInstantiationSites(slice.language, slice.rubyInstantiationSites);
    },
    unresolvedMixinClasses: (slice) => {
      for (const fq of slice.unresolvedMixinClasses ?? []) this.unresolvedMixinClasses.add(fq);
    },
    // Ruby `self.table_name` overrides (bd tea-rags-mcp-39xca.9). The schema-column
    // pre-pass reads this map at the barrier, and `seal` runs this hydration before
    // that read. An override missing from the map does more than silence its own
    // model. The model falls into the inflection bucket of its short name, which
    // makes the namesake's table ambiguous (taxdome: `Juno::Client` cost `Client`
    // 562 column edges). Batch-wins per class: a walked model's fresh override
    // outranks a stale row naming the same class. No `markContributed`, because the
    // pre-pass reads the map unconditionally.
    schemaTables: (slice) => {
      for (const [fqClass, table] of Object.entries(slice.classSchemaTables ?? {})) {
        if (fqClass in this.schemaTables) continue;
        this.schemaTables[fqClass] = table;
      }
    },
    // Go build constraints (bd tea-rags-mcp-e6xx). Batch-wins on the DECLARING
    // relPath, the grain `absorb` replaces this channel at — the same guard as
    // `moduleReexports`, and unreachable for the same reason. No
    // `markContributed`: the runner hands the map to pass-2 unconditionally.
    buildConstraintsByFile: (slice) => {
      if (slice.buildConstraint !== undefined && !(slice.relPath in this.buildConstraintsByFile)) {
        this.buildConstraintsByFile[slice.relPath] = slice.buildConstraint;
      }
    },
    // Batch-wins on the DECLARING relPath, as `moduleReexports` (bd
    // tea-rags-mcp-y99pg.1). No `markContributed`: the runner hands the map to
    // pass-2 unconditionally.
    typeDeclarations: (slice) => {
      if (slice.typeDeclarations !== undefined && !(slice.relPath in this.typeDeclarations)) {
        this.typeDeclarations[slice.relPath] = slice.typeDeclarations;
      }
    },
    // Rust macro_use crates (bd tea-rags-mcp-s3i8m.4 B2): batch-wins on the
    // crate-root relPath, as `typeDeclarations`. No `markContributed`: the
    // runner hands the map to pass-2 unconditionally.
    rustMacroUseCratesByFile: (slice) => {
      if (slice.rustMacroUseCrates !== undefined && !(slice.relPath in this.rustMacroUseCratesByFile)) {
        this.rustMacroUseCratesByFile[slice.relPath] = slice.rustMacroUseCrates;
      }
    },
    // Rust use imports (bd tea-rags-mcp-s3i8m letCall S4a): batch-wins on the
    // file's relPath, as `rustMacroUseCratesByFile`.
    rustUseImportsByFile: (slice) => {
      if (slice.rustUseImports !== undefined && !(slice.relPath in this.rustUseImportsByFile)) {
        this.rustUseImportsByFile[slice.relPath] = slice.rustUseImports;
      }
    },
    // JVM package declarations (bd tea-rags-mcp-d9z2r.2): batch-wins on the
    // file's relPath, as `rustUseImportsByFile`.
    packageDeclarationsByFile: (slice) => {
      if (slice.packageDeclaration !== undefined && !(slice.relPath in this.packageDeclarationsByFile)) {
        this.packageDeclarationsByFile[slice.relPath] = slice.packageDeclaration;
      }
    },
    // The Ruby parameter family (bd tea-rags-mcp-39xca.15): the raw channels the
    // fold at the end of `seal` reads, so hydrating them BEFORE it is what makes
    // `paramTypes` / `derivedClassFieldTypes` project-wide. Each merges at the
    // grain `absorb` does. Call-site records are keyed by their content, so a
    // record already walked is the same record. Parameter names are keyed by the
    // declaring method, and a walked definition wins. Links union per field
    // across a reopened class's files, a walked file's field winning, and
    // typed coordinates are a set. No `markContributed`: none of the four is a
    // `RunGlobalMapName`, and the fold reads them unconditionally.
    knownTargetCallArgs: (slice) => {
      for (const record of slice.knownTargetCallArgs ?? []) {
        const key = knownTargetCallArgsKey(record);
        if (this.knownTargetCallArgs.has(key)) continue;
        this.knownTargetCallArgs.set(key, record);
        this.knownTargetCallArgsLanguage.set(key, slice.language);
      }
    },
    paramNames: (slice) => {
      for (const [symbolId, names] of Object.entries(slice.methodParamNames ?? {})) {
        if (!(symbolId in this.paramNames)) this.paramNames[symbolId] = names;
      }
    },
    classFieldParamLinks: (slice) => {
      const fieldChannel = paramFamilyFieldChannelOf(slice.language);
      if (fieldChannel === undefined) return;
      const links = this.classFieldParamLinksOn(fieldChannel);
      for (const [classKey, fields] of Object.entries(slice.classFieldParamLinks ?? {})) {
        links[classKey] = { ...fields, ...identifierEntry(links, classKey) };
      }
    },
    typedClassFields: (slice) => {
      for (const coordinate of slice.typedClassFields ?? []) this.typedClassFields.add(coordinate);
    },
    // Batch-wins on the DECLARING relPath, as `typeDeclarations` (bd
    // tea-rags-mcp-39xca.14). The derivation at the barrier reads the map
    // unconditionally, so no `markContributed`.
    structuralContracts: (slice) => {
      if (slice.structuralContracts !== undefined && !(slice.relPath in this.structuralContracts)) {
        this.structuralContracts[slice.relPath] = { language: slice.language, contracts: slice.structuralContracts };
      }
    },
  };

  /**
   * Did any file — or any barrier fold — contribute to this run-global map?
   * Equivalent to `Object.keys(this[name]).length > 0`: {@link markContributed}
   * fires per ENTRY WRITTEN, so a file declaring `classAncestors: {}` leaves it `false`.
   */
  hasRunGlobalEntries(name: RunGlobalMapName): boolean {
    return this.contributedRunGlobals[name];
  }

  /** Record that a map just received an entry. Call per write, not per field. */
  private markContributed(name: RunGlobalMapName): void {
    this.contributedRunGlobals[name] = true;
  }

  /**
   * Fold one file's class-name map into `language`'s family partition (bd
   * tea-rags-mcp-nbf8q). `"overwrite"` is pass-1's last-write-wins, `"keep"` the
   * barrier hydration's batch-wins. A file contributing no entry creates no
   * partition, so a single-language run keeps exactly one.
   */
  private mergeIntoFamily<V>(
    store: LanguageFamilyRecord<V>,
    language: string,
    source: Readonly<Record<string, V>> | undefined,
    name: RunGlobalMapName,
    onExisting: "overwrite" | "keep",
  ): void {
    if (source === undefined) return;
    const entries = Object.entries(source);
    if (entries.length === 0) return;
    const partition = store.forLanguage(language);
    for (const [k, v] of entries) {
      if (onExisting === "keep" && Object.hasOwn(partition, k)) continue;
      partition[k] = v;
      this.markContributed(name);
    }
  }

  /**
   * Fold one file's declaration of `map` for an OPEN-class language into its
   * family partition, the same way whether the file was walked (`absorb`) or
   * hydrated (`seal`): each class's value is settled from every file's
   * contribution in relPath order (`reopened-class-heritage.ts`), so a class
   * reopened across files keeps its first superclass and the union of its
   * mixins whatever the absorb order or walked set (bd tea-rags-mcp-89k7k.35.30).
   *
   * Why not last-write-wins / batch-wins like the closed-class languages: a Ruby
   * reopening is the SAME class, so neither file's entry is a stale or rival
   * copy of the other's. On graphql-ruby the relPath-sorted walk ended on a
   * `directive/*.rb` reopening that only restates `< Member`, and
   * `GraphQL::Schema::Directive` lost its `extend HasArguments` — 16 edges that
   * a shuffled walk gained or lost by absorb order alone.
   */
  private mergeClassHeritage(
    file: Pick<FileExtraction, "relPath" | "language" | "classAncestors" | "classPrependedAncestors" | "classExtends">,
    map: "ancestors" | "prependedAncestors" | "classExtends",
  ): void {
    const { relPath, language } = file;
    if (map === "ancestors") {
      this.foldReopenedClasses(this.ancestorsByFamily, language, file.classAncestors, map, (partition, cls, list) =>
        this.reopenedAncestors.contribute(partition, cls, relPath, {
          list,
          superclass: identifierEntry(file.classExtends, cls),
        }),
      );
    } else if (map === "prependedAncestors") {
      this.foldReopenedClasses(
        this.prependedAncestorsByFamily,
        language,
        file.classPrependedAncestors,
        map,
        (partition, cls, prepends) => this.reopenedPrepends.contribute(partition, cls, relPath, prepends),
      );
    } else {
      this.foldReopenedClasses(this.classExtendsByFamily, language, file.classExtends, map, (partition, cls, parent) =>
        this.reopenedSuperclasses.contribute(partition, cls, relPath, parent),
      );
    }
  }

  /**
   * Write each class of `source` into `language`'s family partition as `settle`
   * answers it. Marks `name` contributed per entry written, as
   * {@link mergeIntoFamily} does.
   */
  private foldReopenedClasses<V>(
    store: LanguageFamilyRecord<V>,
    language: string,
    source: Readonly<Record<string, V>> | undefined,
    name: RunGlobalMapName,
    settle: (partition: Record<string, V>, className: string, value: V) => V,
  ): void {
    if (source === undefined) return;
    const entries = Object.entries(source);
    if (entries.length === 0) return;
    const partition = store.forLanguage(language);
    for (const [className, value] of entries) {
      partition[className] = settle(partition, className, value);
      this.markContributed(name);
    }
  }

  /**
   * Fold one file's `functionReturnTypes` into `language`'s family partition,
   * the same way whether the file was walked (`absorb`) or hydrated (`seal`).
   * A name two files declare goes to the greater relPath — what a full run's
   * last-write-wins over its relPath-ordered walk lands on.
   *
   * Why not batch-wins like the class-name maps (bd tea-rags-mcp-39xca.15): the
   * key is a bare function NAME, so a hydrated slice declaring it is another
   * file's live declaration — the walked file's own row is already skipped —
   * not a stale copy of the walked fact. Batch-wins made the answer depend on
   * which files the run walked: on mastodon `not_excluded_by_account` (a scope on
   * both `Account` and `Status`) typed differently incrementally than in full,
   * 26 lost / 1 phantom / 15 retargeted edges offline. Ordering by declarer
   * makes the merge commutative, so walked set and absorb order cannot matter.
   */
  private mergeReturnTypes(
    language: string,
    source: Readonly<Record<string, string>> | undefined,
    relPath: RelPath,
  ): void {
    if (source === undefined) return;
    const entries = Object.entries(source);
    if (entries.length === 0) return;
    const partition = this.returnTypesByFamily.forLanguage(language);
    let declarers = this.returnTypeDeclarers.get(partition);
    if (declarers === undefined) {
      declarers = new Map();
      this.returnTypeDeclarers.set(partition, declarers);
    }
    for (const [name, type] of entries) {
      const declarer = declarers.get(name);
      if (declarer !== undefined && declarer > relPath) continue;
      partition[name] = type;
      declarers.set(name, relPath);
      this.markContributed("returnTypes");
    }
  }

  /**
   * Forget contributions for the maps a reset seam just emptied. Defaults to all
   * six; the seams clear DIFFERENT field sets — `drainMetrics`'s real-run branch
   * keeps four maps alive, and a flag cleared there would send pass-2 to the
   * per-file fallback while the run-global map still held facts.
   */
  /**
   * Fold one file's extended-hook mixins into the run-global union (bd
   * tea-rags-mcp-89k7k.35.31) — shared by `absorb` and the seal's hydration so
   * a full and an incremental run build the same map. A reopened module keeps
   * every file's injections, an identical injection counted once.
   */
  private mergeExtendedHookMixins(
    source: Readonly<Record<string, readonly RubyExtendedHookMixin[]>> | undefined,
  ): void {
    if (source === undefined) return;
    for (const [moduleFq, mixins] of Object.entries(source)) {
      const known = identifierEntry(this.extendedHookMixins, moduleFq) ?? [];
      const fresh = mixins.filter((m) => !known.some((k) => k.kind === m.kind && k.module === m.module));
      if (fresh.length > 0) this.extendedHookMixins[moduleFq] = [...known, ...fresh];
    }
  }

  private clearContributed(names: readonly RunGlobalMapName[] = RUN_GLOBAL_MAP_NAMES): void {
    for (const name of names) this.contributedRunGlobals[name] = false;
  }

  /**
   * Record the root this run indexes. Unguarded on purpose, unlike
   * {@link loadDeclaredDependencies}: it reads nothing, and every run-start seam passes the
   * same root, so a plain assignment keeps the field truthful even if a seam
   * fires twice.
   */
  bindProjectRoot(root: string): void {
    this.projectRoot = root;
  }

  /**
   * Walk the project's dependency manifests ONCE per run (guarded), so a framework
   * vocabulary is composed against what the project declares. The walk lives in
   * infra (the chunker worker needs it too); recognizing and parsing stay in
   * `domains/language`. No manifest ⇒ `undefined` ⇒ every vocabulary active.
   * bd tea-rags-mcp-w205u.1.
   */
  loadDeclaredDependencies(root: string): void {
    if (this.declaredDependenciesLoaded) return;
    this.declaredDependenciesLoaded = true;
    this.declaredDependencies = readDeclaredDependenciesByLanguage(root, this.dependencyManifestSources);
  }

  /** The declared set a `language` file's contexts carry; `undefined` ⇒ that language has no manifest. */
  declaredDependenciesFor(language: string): ReadonlySet<string> | undefined {
    return this.declaredDependencies.get(language);
  }

  /**
   * Read every registered language's persisted-schema snapshot ONCE per run
   * (bd tea-rags-mcp-8l5fo), because the barrier (`seal`) where the pre-pass runs
   * never sees `root`. An absent or unreadable snapshot is a clean no-op.
   */
  loadSchemaSnapshots(root: string): void {
    if (this.schemaSnapshotsLoaded) return;
    this.schemaSnapshotsLoaded = true;
    for (const source of this.schemaColumnSources) {
      try {
        this.schemaSnapshots[source.schemaRelPath] = readFileSync(join(root, source.schemaRelPath), "utf8");
      } catch {
        // No snapshot for this language in this project — nothing to synthesize.
      }
    }
  }

  /**
   * Synthesize the persisted-schema column accessors onto their owning models and
   * publish them into the run's symbol table (bd tea-rags-mcp-8l5fo). Runs at the
   * barrier, where the ancestry map and the table overrides are first complete.
   * NOT persisted to `cg_symbols`: derived from a file outside the call graph and
   * rebuilt every run (lifecycle as `hierarchyView`).
   */
  private applySchemaColumns(symbolTable: GlobalSymbolTable): ReadonlyMap<string, Record<string, RubyTypeRef>> {
    // Column VALUE types (bd tea-rags-mcp-2a5oo) — returned rather than merged
    // here, because they rank BELOW every other return fact and the barrier's
    // derived facts are not all folded yet at this point. Keyed by the language
    // family whose ancestry made each class a model (bd tea-rags-mcp-qea83).
    const returnTypesByFamily = new Map<string, Record<string, RubyTypeRef>>();
    if (symbolTable.setSchemaColumns === undefined) return returnTypesByFamily;
    const definitions: SymbolDefinition[] = [];
    for (const source of this.schemaColumnSources) {
      const snapshot = identifierEntry(this.schemaSnapshots, source.schemaRelPath);
      if (snapshot === undefined) continue;
      const tables = source.parseSchema(snapshot);
      // Per family (bd tea-rags-mcp-nbf8q): a model's ancestry is walked inside
      // the namespace that declared it, so a namesake in another language can
      // neither hide a model nor lend it a base — and its column types land in
      // that family's return map (qea83).
      for (const [family, classAncestors] of this.ancestorsByFamily.families()) {
        const models = collectSchemaColumnModels({
          classAncestors,
          declaredTables: this.schemaTables,
          modelBaseClasses: source.modelBaseClasses,
          symbolTable,
        });
        const {
          definitions: synthesized,
          returnTypes: synthesizedTypes,
          stats,
        } = synthesizeSchemaColumnDefs(tables, models, source.modelNameForTable);
        definitions.push(...synthesized);
        let familyTypes = returnTypesByFamily.get(family);
        if (familyTypes === undefined) {
          familyTypes = createIdentifierRecord();
          returnTypesByFamily.set(family, familyTypes);
        }
        Object.assign(familyTypes, synthesizedTypes);
        if (isDebug()) {
          const record = { schema: source.schemaRelPath, family, ...stats };
          if (this.phaseLog) this.phaseLog.phase("CODEGRAPH_SCHEMA_COLUMNS", record);
          else console.error("[GitEnrich] PHASE: CODEGRAPH_SCHEMA_COLUMNS", record);
        }
      }
    }
    symbolTable.setSchemaColumns(definitions);
    return returnTypesByFamily;
  }

  /**
   * Every file this run walked — owned and mirrored alike. The set hydration
   * skips and the hierarchy-dependent selection (bd tea-rags-mcp-7t2ee) never
   * re-resolves, because its fresh walk is already authoritative.
   */
  walkedRelPaths(): Set<RelPath> {
    const walked = new Set<RelPath>(this.mirroredRelPaths);
    for (const relPaths of this.extractedRelPathsByLanguage.values()) for (const p of relPaths) walked.add(p);
    return walked;
  }

  /**
   * The languages whose persisted state this run can use: every language
   * sharing a family with one it walked. Pass-2 resolves only walked families,
   * and every name-keyed map hands a resolver its own family's partition.
   */
  walkedFamilyScope(): { kind: "languages"; languages: string[] } {
    return { kind: "languages", languages: languagesSharingFamilyWith(this.extractedRelPathsByLanguage.keys()) };
  }

  /**
   * Absorb the persisted pass-1 slices of files this run did NOT walk (bd
   * tea-rags-mcp-znxg8), so an incremental run's run-global maps describe the
   * PROJECT, matching the symbol table it resolves against.
   *
   *  - **Walked files are skipped, not merged.** Their row on disk still describes
   *    the previous content; absorbing it resurrects renamed-away classes.
   *  - **A hydrated key never displaces a walked one.** Hydration writes only into
   *    coordinates still empty.
   *  - **Nothing here counts as an extraction.** `extractedFilesByLanguage` and the
   *    path lists drive run stats and the deferred chunk pass.
   *  - **Only the languages the walked files read hydrate** (`languagesReadWith`):
   *    their own families, and for a JVM language the other one too, because a
   *    Java or Kotlin import finds its file in the packages both declare and a
   *    slice left out would lose that file edge. Any other slice moves no edge:
   *    pass-2 resolves only the files in `extractedRelPathsByLanguage`, and every
   *    name-keyed map hands a resolver its own family's partition. It would only
   *    cost a JSON parse and heap at the barrier (a TypeScript-only taxdome
   *    recompute held 9,184 Ruby slices). The scope is handed to `load` so a store
   *    read filters in SQL; injected rows are filtered here all the same.
   *
   * A read failure degrades to a batch-scoped registry with a stderr line rather
   * than aborting the run — losing the repair costs recall, losing the run costs
   * the index (same guard as the symbol-table hydration in `codegraph/factory.ts`).
   */
  private async hydratePersistedPass1Aggregates(
    load: (scope: Pass1AggregateReadScope) => Promise<readonly CodegraphPass1FileAggregates[]>,
  ): Promise<void> {
    const languages = languagesReadWith(this.extractedRelPathsByLanguage.keys());
    const scope: Pass1AggregateReadScope = { kind: "languages", languages };
    let persisted: readonly CodegraphPass1FileAggregates[];
    try {
      persisted = await load(scope);
    } catch (err) {
      process.stderr.write(
        `[tea-rags] codegraph pass-1 aggregate hydration failed: ${(err as Error).message}\n` +
          "[tea-rags] resolution continues against this run's batch only — entry calls into unchanged files may degrade\n",
      );
      return;
    }
    const walked = this.walkedRelPaths();
    const inScope = new Set(languages);
    const hydratable = selectHydratablePass1Aggregates(
      persisted.filter((row) => inScope.has(row.language)),
      walked,
    );
    if (hydratable.length === 0) return;

    // Which maps absorb a slice is `RUN_GLOBAL_MAP_PERSISTENCE`'s call, not this
    // loop's (bd tea-rags-mcp-39xca.6); each map writes only its own field, so
    // the registry order moves nothing but the iteration.
    for (const slice of hydratable) {
      for (const field of HYDRATED_RUN_GLOBAL_MAPS) this.pass1Hydrators[field](slice);
    }
    if (isDebug()) {
      const record = {
        persistedRows: persisted.length,
        walkedFiles: walked.size,
        hydratedFiles: hydratable.length,
        selfDispatchMethods: this.selfDispatchMethods.length,
        inheritanceRows: this.inheritanceRows.length,
      };
      if (this.phaseLog) this.phaseLog.phase("CODEGRAPH_PASS1_HYDRATED", record);
      else console.error("[GitEnrich] PHASE: CODEGRAPH_PASS1_HYDRATED", record);
    }
  }

  /**
   * The `structural` rows of every family that declares a contract and whose
   * language offers a deriver (bd tea-rags-mcp-39xca.14). The owners come from
   * the project-wide symbol table — one short-name lookup per distinct member
   * name, never a scan — so an incremental run sees every implementer, walked or
   * not. The table is resolved only when some family has work.
   */
  private async deriveStructuralRows(
    resolveSymbolTable: () => Promise<GlobalSymbolTable>,
  ): Promise<Map<string, InheritanceEdgeRow[]>> {
    const contractsByFamily = new Map<string, StructuralContractDecl[]>();
    for (const { language, contracts } of Object.values(this.structuralContracts)) {
      const family = languageFamilyOf(language);
      const bucket = contractsByFamily.get(family);
      if (bucket === undefined) contractsByFamily.set(family, [...contracts]);
      else bucket.push(...contracts);
    }
    const out = new Map<string, InheritanceEdgeRow[]>();
    let symbolTable: GlobalSymbolTable | undefined;
    for (const [family, contracts] of contractsByFamily) {
      const derive = this.structuralDeriverFor(family);
      if (derive === undefined) continue;
      symbolTable ??= await resolveSymbolTable();
      const memberNames = new Set(contracts.flatMap((contract) => contract.members.map((member) => member.name)));
      const table = symbolTable;
      const memberDefinitions = [...memberNames].flatMap((name) => table.lookupByShortName(name));
      // bd tea-rags-mcp-39xca.19 — the definitions naming those members' owners,
      // read by the deriver for the walker-recorded owner kind only.
      const ownerNames = new Set(memberDefinitions.flatMap((def) => def.scope.slice(-1)));
      const ownerDefinitions = [...ownerNames].flatMap((name) => table.lookupByShortName(name));
      const rows = derive({
        contracts,
        memberDefinitions,
        ownerDefinitions,
        nominalRows: this.inheritanceRowsByFamily.get(family) ?? [],
      });
      if (rows.length > 0) out.set(family, rows);
    }
    return out;
  }

  /** A deriver offered by any language of `family`, or `undefined`. */
  private structuralDeriverFor(family: string): StructuralConformanceDeriver | undefined {
    for (const [language, derive] of this.structuralConformanceByLanguage) {
      if (languageFamilyOf(language) === family) return derive;
    }
    return undefined;
  }

  /**
   * Pass-1→pass-2 barrier (bd tea-rags-mcp-o17v2 + cai0/2oky5 + DEFECT 2): the
   * run-global maps are frozen, so build the hierarchy view and include-by index
   * ONCE, then discover the self-dispatch templates.
   *
   * Both loaders are lazy: `resolveSymbolTable` only for the branches that need
   * it, `loadPersistedPass1Aggregates` (bd tea-rags-mcp-znxg8) because it MUST be
   * absorbed FIRST — every product below is computed from the maps it feeds, and
   * taking it as a parameter makes that ordering this method's property.
   */
  async seal(
    resolveSymbolTable: () => Promise<GlobalSymbolTable>,
    loadPersistedPass1Aggregates?: (scope: Pass1AggregateReadScope) => Promise<readonly CodegraphPass1FileAggregates[]>,
  ): Promise<void> {
    // Pass-2 starts here, so a new run scope does too (bd tea-rags-mcp-39xca.6).
    this.beginRunScope();
    if (loadPersistedPass1Aggregates !== undefined) {
      await this.hydratePersistedPass1Aggregates(loadPersistedPass1Aggregates);
    }
    // Instantiation sites (bd tea-rags-mcp-0qaht.65): only here are the walked
    // and hydrated sites AND the declared set (symbol table + ancestry) whole.
    await this.resolveInstantiationSites(resolveSymbolTable);
    await this.materializeDeclarationReturns(resolveSymbolTable);
    // Structural conformance (bd tea-rags-mcp-39xca.14): derived from the
    // hydrated contracts and the nominal rows, so it runs after hydration and
    // before the views are built — the cone reads it through `getDescendants`.
    this.structuralRowsByFamily = await this.deriveStructuralRows(resolveSymbolTable);
    this.hierarchyByFamily = {
      perFamily: buildHierarchyViewsPerFamily(this.inheritanceRowsByFamily, this.structuralRowsByFamily),
    };
    this.includedByFamily = buildIncludedByPerFamily(this.ancestorsByFamily, this.prependedAncestorsByFamily);
    // Persisted-schema column accessors (bd tea-rags-mcp-8l5fo): only here are the
    // ancestry map (which classes are models) and the `self.table_name` overrides
    // both complete. The column VALUE types are held back and merged LAST (below).
    let schemaColumnReturnTypes: ReadonlyMap<string, Record<string, RubyTypeRef>> = new Map();
    if (this.schemaColumnSources.length > 0) {
      schemaColumnReturnTypes = this.applySchemaColumns(await resolveSymbolTable());
    }
    if (this.selfDispatchMethods.length > 0) {
      const symbolTable = await resolveSymbolTable();
      // Self-dispatch is one language's (bd tea-rags-mcp-qea83): its hierarchy
      // and return facts are that family's, never a namesake's in another.
      const selfDispatchHierarchy = this.hierarchyViewFor(SELF_DISPATCH_LANGUAGE);
      const selfDispatchProbe = buildSelfDispatchProbe(symbolTable, selfDispatchHierarchy);
      this.selfDispatchTemplates = propagateSuperDelegatingTemplates(
        this.selfDispatchMethods,
        foldSelfDispatchTemplates(discoverSelfDispatchTemplates(this.selfDispatchMethods, selfDispatchProbe)),
        selfDispatchProbe,
        selfDispatchAncestors(selfDispatchHierarchy),
      );
      this.selfInstantiatingClassMethods = collectSelfInstantiatingClassMethods(this.selfDispatchMethods);
      this.selfDispatchArgTemplates = collectSelfDispatchArgTemplates(this.selfDispatchMethods);
      // Service-entry RETURN threading (bd tea-rags-mcp-j9xpf): the walker types
      // the SHARED template's return, call sites name a CONCRETE entry constant,
      // and only here are both the return facts and the wiring hierarchy complete.
      // Merged DERIVED-last: the helper skips coordinates already carrying a
      // declared fact, so YARD / associations / body-last-expr keep precedence.
      //
      // The existence oracle (bd tea-rags-mcp-yt3im) makes "declared wins"
      // checkable: a fact naming a type this run declares nowhere is an annotation
      // fiction and does not outrank a derivation.
      const entryReturnTypes = deriveServiceEntryReturnTypes(
        [...this.selfInstantiatingClassMethods, ...Object.keys(this.selfDispatchTemplates)],
        this.structuredReturnTypesFor(SELF_DISPATCH_LANGUAGE),
        selfDispatchProbe.relatedConcreteTypes,
        (typeName) => symbolTable.lookup(typeName).length > 0 || this.ancestorsByFamily.hasInAnyFamily(typeName),
      );
      this.mergeIntoFamily(
        this.structuredReturnTypesByFamily,
        SELF_DISPATCH_LANGUAGE,
        entryReturnTypes,
        "structuredReturnTypes",
        "overwrite",
      );
    }
    // Persisted-schema column VALUE types (bd tea-rags-mcp-2a5oo), merged LAST and
    // only where the coordinate is still empty: a column accessor has no `def`, so
    // ANY other fact at `Model#col` describes a real declaration that must win.
    // Barrier-derived but still a contribution (`mergeIntoFamily` flags it):
    // without the flag pass-2 falls back to per-file maps that lack these. Each
    // lands in the family whose ancestry made its class a model.
    for (const [family, types] of schemaColumnReturnTypes) {
      this.mergeIntoFamily(this.structuredReturnTypesByFamily, family, types, "structuredReturnTypes", "keep");
    }
    // Interprocedural PARAMETER typing, Increment 1 (bd tea-rags-mcp-bvalc): only
    // here is the method-definition index complete, so call-site candidates can be
    // gated against real defs. The fold consumes NO resolution result, which is
    // what lets it run before pass-2 instead of needing a fixpoint with it.
    // A candidate no indexed def answers is re-addressed first (bd
    // tea-rags-mcp-m99j1.1.42) — a re-exported class, an inherited constructor —
    // by its language's locator, over maps this barrier has just completed.
    this.barrierDerivedClassFieldUnionTypes = createIdentifierRecord();
    this.derivedClassFieldUnionTypes = this.barrierDerivedClassFieldUnionTypes;
    if (this.knownTargetCallArgs.size > 0) {
      const locators = await this.buildKnownTargetCalleeLocators(resolveSymbolTable);
      const redirected = redirectKnownTargetCallArgs(this.knownTargetCallArgs.values(), this.paramNames, (record) => {
        const language = this.knownTargetCallArgsLanguage.get(knownTargetCallArgsKey(record));
        return language === undefined ? undefined : locators.get(language);
      });
      this.paramTypes = foldKnownTargetParamTypes(redirected.records, redirected.paramNames);
      const inherited = redirected.inheritedConstructors;
      this.barrierDerivedClassFieldTypes = deriveClassFieldTypesFromParams(
        inheritConstructorFieldLinks(this.classFieldParamLinks, inherited),
        this.paramTypes,
        inheritTypedFields(this.typedClassFields, inherited),
        this.barrierDerivedClassFieldUnionTypes,
      );
      this.derivedClassFieldTypes = this.barrierDerivedClassFieldTypes;
      this.overlayDerivedClassKeyedFieldTypes(inherited);
    }
  }

  /** Union a walker's (or a slice's) resolved instantiations into the direct set and the RTA set. */
  private addDirectInstantiatedTypes(types: readonly string[] | undefined): void {
    for (const type of types ?? []) {
      this.directInstantiatedTypes.add(type);
      this.instantiatedTypes.add(type);
    }
  }

  /** Union one file's unresolved instantiation sites, deduped by language and site identity. */
  private addInstantiationSites(language: string, sites: readonly RubyInstantiationSite[] | undefined): void {
    for (const site of sites ?? []) {
      const key = `${language}\u0000${rubyInstantiationSiteKey(site)}`;
      if (!this.rubyInstantiationSites.has(key)) this.rubyInstantiationSites.set(key, { language, site });
    }
  }

  /** Drop every instantiation fact: the RTA set, its direct half and the unresolved sites. */
  private clearInstantiations(): void {
    this.instantiatedTypes.clear();
    this.directInstantiatedTypes.clear();
    this.rubyInstantiationSites.clear();
  }

  /**
   * Rebuild the RTA set as the direct instantiations plus every site resolved by
   * its language's resolver against the run's existence oracle — the same one
   * the service-entry derivation reads: the symbol table declares it, or some
   * family's ancestry keys it (bd tea-rags-mcp-0qaht.65). Rebuilt rather than
   * added to, so a site an earlier seal resolved differently never lingers, and
   * a full and an incremental run derive one set. A language with no resolver
   * enters its sites as written; no site ⇒ no symbol-table acquire.
   */
  private async resolveInstantiationSites(resolveSymbolTable: () => Promise<GlobalSymbolTable>): Promise<void> {
    this.instantiatedTypes.clear();
    for (const type of this.directInstantiatedTypes) this.instantiatedTypes.add(type);
    if (this.rubyInstantiationSites.size === 0) return;
    const symbolTable = await resolveSymbolTable();
    const isDeclared = (typeName: string): boolean =>
      symbolTable.lookup(typeName).length > 0 || this.ancestorsByFamily.hasInAnyFamily(typeName);
    for (const { language, site } of this.rubyInstantiationSites.values()) {
      const resolve = this.instantiationSiteResolvers.get(language);
      this.instantiatedTypes.add(resolve === undefined ? site.name : resolve(site, isDeclared));
    }
  }

  /**
   * One run's callee locator per language that offers one AND emitted a
   * known-target record (bd tea-rags-mcp-m99j1.1.42). Built at the barrier,
   * where the symbol table, the re-export map and the family's ancestry are
   * complete for walked and hydrated files alike. No such language ⇒ an empty
   * map and no symbol-table acquire.
   */
  private async buildKnownTargetCalleeLocators(
    resolveSymbolTable: () => Promise<GlobalSymbolTable>,
  ): Promise<Map<string, KnownTargetCalleeLocator>> {
    const locators = new Map<string, KnownTargetCalleeLocator>();
    const languages = new Set(this.knownTargetCallArgsLanguage.values());
    for (const language of languages) {
      const factory = this.knownTargetCalleeLocators.get(language);
      if (factory === undefined) continue;
      locators.set(
        language,
        factory({
          symbolTable: await resolveSymbolTable(),
          moduleReexports: this.moduleReexports,
          classAncestors: this.ancestorsFor(language),
        }),
      );
    }
    return locators;
  }

  /** The link accumulator whose derived fields land on `fieldChannel`. */
  private classFieldParamLinksOn(
    fieldChannel: ParamFamilyFieldChannel,
  ): Record<string, Record<string, ClassFieldParamLink>> {
    return fieldChannel === "perFile" ? this.classFieldParamLinks : this.classKeyedFieldParamLinks;
  }

  /**
   * Derive the class-keyed family's fields and overlay them UNDER the run-global
   * `classFieldTypesByClassKey` (bd tea-rags-mcp-m99j1.1.17). That map is
   * complete here — walked and hydrated alike — so its own coordinates are the
   * typed-field gate, and a coordinate the walker typed always keeps its type.
   * No links ⇒ the map is untouched.
   */
  private overlayDerivedClassKeyedFieldTypes(inherited: ReadonlyMap<string, InheritedConstructor>): void {
    const links = inheritConstructorFieldLinks(this.classKeyedFieldParamLinks, inherited);
    const linkedClasses = Object.keys(links);
    if (linkedClasses.length === 0) return;
    const typed = new Set<string>();
    for (const classKey of linkedClasses) {
      for (const field of Object.keys(identifierEntry(this.classFieldTypesByClassKey, classKey) ?? {})) {
        typed.add(`${classKey}|${field}`);
      }
      // An inherited field the DEFINING class's walker typed stays its type:
      // the MRO read finds the instance class's key first, so a derived entry
      // there would shadow it.
      const defining = inherited.get(classKey)?.definingClassKey;
      if (defining === undefined) continue;
      for (const field of Object.keys(identifierEntry(this.classFieldTypesByClassKey, defining) ?? {})) {
        typed.add(`${classKey}|${field}`);
      }
    }
    const derived = deriveClassFieldTypesFromParams(links, this.paramTypes, typed);
    for (const [classKey, fields] of Object.entries(derived)) {
      this.classFieldTypesByClassKey[classKey] = {
        ...fields,
        ...identifierEntry(this.classFieldTypesByClassKey, classKey),
      };
    }
  }

  /**
   * Clear the interprocedural parameter-typing run state (bd tea-rags-mcp-bvalc) —
   * accumulators AND barrier products — in one place, so a field added later
   * cannot be forgotten at one reset seam and leak into the next run.
   */
  private resetInterprocParamState(): void {
    this.knownTargetCallArgs.clear();
    this.knownTargetCallArgsLanguage.clear();
    this.paramNames = createIdentifierRecord();
    this.classFieldParamLinks = createIdentifierRecord();
    this.classKeyedFieldParamLinks = createIdentifierRecord();
    this.typedClassFields.clear();
    this.paramTypes = createIdentifierRecord();
    this.derivedClassFieldTypes = createIdentifierRecord();
    this.barrierDerivedClassFieldTypes = createIdentifierRecord();
    this.derivedClassFieldUnionTypes = createIdentifierRecord();
    this.barrierDerivedClassFieldUnionTypes = createIdentifierRecord();
    this.callerParamTypes = createIdentifierRecord();
    this.callerParamEvidence = createIdentifierRecord();
  }

  /**
   * Read-and-clear the per-run counters for
   * `EnrichmentMetrics.byProvider["codegraph.symbols"]`. Returning the snapshot
   * resets internal state so the next enrichment cycle starts at zero;
   * CompletionRunner calls this once per cycle.
   *
   * An empty run (no files extracted, no edges) performs the WIDE reset and
   * reports `undefined`; a real run resets only the tally plus the ancestor /
   * gemfile inputs. The asymmetry is inherited from the pre-split provider and
   * is pinned by `provider-run-reset-seams.test.ts`.
   */
  drainMetrics(): ProviderRunMetrics | undefined {
    const {
      extractedFiles,
      fileEdgeCount,
      methodEdgeCount,
      callsAttempted,
      callsResolved,
      callsExternalSkipped,
      callsUnresolvable,
      callsNoInProjectDef,
      callsCoreAmbiguous,
    } = this.stats;
    if (extractedFiles === 0 && fileEdgeCount === 0 && methodEdgeCount === 0) {
      this.stats = createEmptyRunStats();
      this.ancestorsByFamily = new LanguageFamilyRecord();
      this.compactClasses = new Set();
      this.unresolvedMixinClasses = new Set();
      this.unresolvedMixinClasses = new Set();
      this.declaredDependencies = NO_DECLARED_DEPENDENCIES;
      this.declaredDependenciesLoaded = false;
      this.projectRoot = undefined;
      this.prependedAncestorsByFamily = new LanguageFamilyRecord();
      this.classExtendsByFamily = new LanguageFamilyRecord();
      this.schemaTables = createIdentifierRecord();
      this.schemaSnapshots = createIdentifierRecord();
      this.schemaSnapshotsLoaded = false;
      this.returnTypesByFamily = new LanguageFamilyRecord();
      this.clearInstantiations();
      this.extendedHookMixins = createIdentifierRecord();
      this.attributeCastReturnTypes = createIdentifierRecord();
      this.relationReaderChains = createIdentifierRecord();
      this.ivarTypes = createIdentifierRecord();
      this.classFieldTypesByClassKey = createIdentifierRecord();
      this.classFieldCallResults = createIdentifierRecord();
      this.moduleReexports = createIdentifierRecord();
      this.moduleValueTypes = createIdentifierRecord();
      this.callableArgSources = createIdentifierRecord();
      this.buildConstraintsByFile = createIdentifierRecord();
      this.typeDeclarations = createIdentifierRecord();
      this.rustMacroUseCratesByFile = createIdentifierRecord();
      this.rustUseImportsByFile = createIdentifierRecord();
      this.packageDeclarationsByFile = createIdentifierRecord();
      this.structuralContracts = createIdentifierRecord();
      this.structuralRowsByFamily = new Map();
      this.structuredReturnTypesByFamily = new LanguageFamilyRecord();
      this.pendingDeclarationReturns.clear();
      this.materializedDeclarationReturns.clear();
      this.dispatchTables = createIdentifierRecord();
      this.callbackParams = createIdentifierRecord();
      this.inheritanceRowsByFamily = new Map();
      this.hierarchyByFamily = undefined;
      this.selfDispatchMethods = [];
      this.selfDispatchTemplates = createIdentifierRecord();
      this.selfInstantiatingClassMethods = [];
      this.selfDispatchArgTemplates = createIdentifierRecord();
      this.resetInterprocParamState();
      // The wide reset emptied every run-global map, so every flag goes with it.
      this.clearContributed();
      this.beginRunScope();
      return undefined;
    }
    // tea-rags-mcp-ykj7 + cai0.2 (Option A) — the denominator excludes external,
    // dynamic-undeterminable, no-in-project-def and core-ambiguous calls: none can
    // resolve to an in-project symbol, so the rate equals inProjectEdgeRecall by
    // construction. An empty denominator (nothing attempted, or every attempted
    // call excluded) is `null` — nothing was scored, which is neither 1 nor 0;
    // the former `max(1, …)` guard reported it as 0 (bd tea-rags-mcp-stpvj).
    const internalAttempted =
      callsAttempted - callsExternalSkipped - callsUnresolvable - callsNoInProjectDef - callsCoreAmbiguous;
    const resolveSuccessRate = internalAttempted <= 0 ? null : callsResolved / internalAttempted;
    // inProjectEdgeRecall — graph completeness: only residual misses WITH an
    // in-project def are true recall holes (no-in-project-def and core homonyms
    // through an untyped receiver, bd 83cl7, are excluded).
    const missWithInProjectDef = Math.max(
      0,
      callsAttempted -
        callsResolved -
        callsExternalSkipped -
        callsUnresolvable -
        callsNoInProjectDef -
        callsCoreAmbiguous,
    );
    const recallDenominator = callsResolved + missWithInProjectDef;
    const inProjectEdgeRecall = recallDenominator === 0 ? null : callsResolved / recallDenominator;
    const byReceiverKind = aggregateReceiverKinds(this.stats);
    // The raw per-bucket `rate` is resolved / attempted (a j431 diagnostic, not
    // the excluded metric); a bucket with no attempted call has nothing to score.
    const resolveByReceiverKind = Object.fromEntries(
      RECEIVER_KINDS.map((kind) => {
        const t = byReceiverKind[kind];
        return [
          kind,
          { attempted: t.attempted, resolved: t.resolved, rate: t.attempted === 0 ? null : t.resolved / t.attempted },
        ];
      }),
    );
    // One-line per-idiom diagnostic (bd tea-rags-mcp-j431), once per enrichment
    // cycle, unconditional like the other `[codegraph]` diagnostics.
    if (callsAttempted > 0) {
      const summary = RECEIVER_KINDS.map((kind) => {
        const t = byReceiverKind[kind];
        return `${kind} ${t.resolved}/${t.attempted}`;
      }).join(", ");
      process.stderr.write(
        `[codegraph] resolve by receiver-kind (rate ${formatResolveRate(resolveSuccessRate, (r) => r.toFixed(2))}, ` +
          `${callsExternalSkipped}/${callsAttempted} external-skipped, ` +
          `${callsUnresolvable} unresolvable): ${summary}\n`,
      );
    }
    this.stats = createEmptyRunStats();
    this.ancestorsByFamily = new LanguageFamilyRecord();
    this.compactClasses = new Set();
    this.unresolvedMixinClasses = new Set();
    this.declaredDependencies = NO_DECLARED_DEPENDENCIES;
    this.declaredDependenciesLoaded = false;
    this.projectRoot = undefined;
    this.schemaSnapshots = createIdentifierRecord();
    this.schemaSnapshotsLoaded = false;
    this.prependedAncestorsByFamily = new LanguageFamilyRecord();
    // ONLY these two: the real-run branch deliberately leaves classExtends,
    // returnTypes, ivarTypes and structuredReturnTypes standing, and clearing
    // their flags here would send pass-2 to the per-file fallback while the
    // run-global maps still hold facts. The asymmetry is inherited from the
    // pre-split provider and pinned by provider-run-reset-seams.test.ts.
    this.clearContributed(["ancestors", "prependedAncestors"]);
    this.beginRunScope();
    return {
      extractedFiles,
      fileEdgeCount,
      methodEdgeCount,
      resolveSuccessRate,
      inProjectEdgeRecall,
      callsResolved,
      callsExternalSkipped,
      callsUnresolvable,
      callsNoInProjectDef,
      callsCoreAmbiguous,
      resolveByReceiverKind,
    };
  }

  /**
   * Map the in-memory per-(language, receiver-kind) tally (bd
   * tea-rags-mcp-cnqrg, extends j431) to persistable rows. The client replaces
   * each named language's `cg_run_stats` rows so stale prior-run cells never
   * leak; a language absent from this run simply has no rows. The tally is NOT
   * reset here — `drainMetrics` owns read-and-clear.
   */
  toResolveRunStatsRows(): ResolveRunStatsRow[] {
    const rows: ResolveRunStatsRow[] = [];
    for (const [language, kinds] of this.stats.byLanguageKind) {
      for (const kind of RECEIVER_KINDS) {
        const t = kinds[kind];
        rows.push({
          language,
          receiverKind: kind,
          attempted: t.attempted,
          resolved: t.resolved,
          externalSkipped: t.externalSkipped,
          unresolvable: t.unresolvable,
          noInProjectDef: t.noInProjectDef,
          coreAmbiguous: t.coreAmbiguous,
          ambiguousFanout: t.ambiguousFanout,
          unnarrowedTemplate: t.unnarrowedTemplate,
          narrowed: t.narrowed,
          narrowEmpty: t.narrowEmpty,
          paramTyped: t.paramTyped,
          schemaAttribute: t.schemaAttribute,
        });
      }
    }
    return rows;
  }

  /**
   * The per-file tally as `cg_file_resolve_stats` entries (bd
   * tea-rags-mcp-xpmwg): one per file this run resolved, with a row per receiver
   * kind the file tallied a call under — none for a file without call sites.
   * Like {@link toResolveRunStatsRows}, reads without resetting.
   */
  toFileResolveStatsEntries(): FileResolveStatsEntry[] {
    return [...this.stats.byFile].map(([relPath, file]) => ({
      relPath,
      language: file.language,
      rows: [...file.kinds].map(([receiverKind, t]) => ({
        receiverKind,
        attempted: t.attempted,
        resolved: t.resolved,
        externalSkipped: t.externalSkipped,
        unresolvable: t.unresolvable,
        noInProjectDef: t.noInProjectDef,
        coreAmbiguous: t.coreAmbiguous,
        ambiguousFanout: t.ambiguousFanout,
        unnarrowedTemplate: t.unnarrowedTemplate,
        narrowed: t.narrowed,
        narrowEmpty: t.narrowEmpty,
        paramTyped: t.paramTyped,
        schemaAttribute: t.schemaAttribute,
      })),
    }));
  }

  /**
   * Zero the per-run resolve tally at a run-START seam. The provider instance is
   * cached and reused, so every run-start path must zero it, or a prior run whose
   * `drainMetrics` never fired leaks into this one (bd tea-rags-mcp-svhqp).
   */
  resetTally(): void {
    this.stats = createEmptyRunStats();
  }

  /**
   * Release per-run extraction state after finalize: reset the run-global
   * ancestor / extends / return-type / dispatch maps. Unlike `drainMetrics`
   * this also clears `includedBy` and leaves the resolve tally intact —
   * `drainMetrics` owns read-and-clear of the tally.
   */
  clearForNextRun(): void {
    this.ancestorsByFamily = new LanguageFamilyRecord();
    this.extractedFilesByLanguage.clear();
    this.extractedRelPathsByLanguage.clear();
    this.extractedCallSitesByRelPath.clear();
    this.mirroredRelPaths.clear();
    this.compactClasses = new Set();
    this.unresolvedMixinClasses = new Set();
    this.declaredDependencies = NO_DECLARED_DEPENDENCIES;
    this.declaredDependenciesLoaded = false;
    this.projectRoot = undefined;
    // bd tea-rags-mcp-weno4 — injected for ONE run against ONE collection.
    this.injectedPass1Aggregates = undefined;
    this.beginRunScope();
    this.prependedAncestorsByFamily = new LanguageFamilyRecord();
    this.includedByFamily = new LanguageFamilyRecord();
    this.classExtendsByFamily = new LanguageFamilyRecord();
    this.schemaTables = createIdentifierRecord();
    this.schemaSnapshots = createIdentifierRecord();
    this.schemaSnapshotsLoaded = false;
    this.returnTypesByFamily = new LanguageFamilyRecord();
    this.clearInstantiations();
    this.extendedHookMixins = createIdentifierRecord();
    this.attributeCastReturnTypes = createIdentifierRecord();
    this.relationReaderChains = createIdentifierRecord();
    this.ivarTypes = createIdentifierRecord();
    this.classFieldTypesByClassKey = createIdentifierRecord();
    this.classFieldCallResults = createIdentifierRecord();
    this.moduleReexports = createIdentifierRecord();
    this.moduleValueTypes = createIdentifierRecord();
    this.callableArgSources = createIdentifierRecord();
    this.buildConstraintsByFile = createIdentifierRecord();
    this.typeDeclarations = createIdentifierRecord();
    this.rustMacroUseCratesByFile = createIdentifierRecord();
    this.rustUseImportsByFile = createIdentifierRecord();
    this.packageDeclarationsByFile = createIdentifierRecord();
    this.structuralContracts = createIdentifierRecord();
    this.structuralRowsByFamily = new Map();
    this.structuredReturnTypesByFamily = new LanguageFamilyRecord();
    this.pendingDeclarationReturns.clear();
    this.materializedDeclarationReturns.clear();
    this.dispatchTables = createIdentifierRecord();
    this.callbackParams = createIdentifierRecord();
    this.inheritanceRowsByFamily = new Map();
    this.hierarchyByFamily = undefined;
    this.selfDispatchMethods = [];
    this.selfDispatchTemplates = createIdentifierRecord();
    this.selfInstantiatingClassMethods = [];
    this.selfDispatchArgTemplates = createIdentifierRecord();
    this.resetInterprocParamState();
    this.clearContributed();
  }

  /**
   * Worker-pool release: drop every run-global aggregate. Mirrors
   * `clearForNextRun` minus `includedBy` and minus the tally — both inherited
   * verbatim from the pre-split `onRelease` and pinned by
   * `provider-run-reset-seams.test.ts`.
   */
  clearAll(): void {
    this.ancestorsByFamily = new LanguageFamilyRecord();
    this.extractedFilesByLanguage.clear();
    this.extractedRelPathsByLanguage.clear();
    this.extractedCallSitesByRelPath.clear();
    this.mirroredRelPaths.clear();
    this.compactClasses = new Set();
    this.unresolvedMixinClasses = new Set();
    this.declaredDependencies = NO_DECLARED_DEPENDENCIES;
    this.declaredDependenciesLoaded = false;
    this.projectRoot = undefined;
    // bd tea-rags-mcp-weno4 — injected for ONE run against ONE collection.
    this.injectedPass1Aggregates = undefined;
    this.beginRunScope();
    this.prependedAncestorsByFamily = new LanguageFamilyRecord();
    this.classExtendsByFamily = new LanguageFamilyRecord();
    this.schemaTables = createIdentifierRecord();
    this.schemaSnapshots = createIdentifierRecord();
    this.schemaSnapshotsLoaded = false;
    this.returnTypesByFamily = new LanguageFamilyRecord();
    this.clearInstantiations();
    this.extendedHookMixins = createIdentifierRecord();
    this.attributeCastReturnTypes = createIdentifierRecord();
    this.relationReaderChains = createIdentifierRecord();
    this.ivarTypes = createIdentifierRecord();
    this.classFieldTypesByClassKey = createIdentifierRecord();
    this.classFieldCallResults = createIdentifierRecord();
    this.moduleReexports = createIdentifierRecord();
    this.moduleValueTypes = createIdentifierRecord();
    this.callableArgSources = createIdentifierRecord();
    this.buildConstraintsByFile = createIdentifierRecord();
    this.typeDeclarations = createIdentifierRecord();
    this.rustMacroUseCratesByFile = createIdentifierRecord();
    this.rustUseImportsByFile = createIdentifierRecord();
    this.packageDeclarationsByFile = createIdentifierRecord();
    this.structuralContracts = createIdentifierRecord();
    this.structuralRowsByFamily = new Map();
    this.structuredReturnTypesByFamily = new LanguageFamilyRecord();
    this.pendingDeclarationReturns.clear();
    this.materializedDeclarationReturns.clear();
    this.dispatchTables = createIdentifierRecord();
    this.callbackParams = createIdentifierRecord();
    this.inheritanceRowsByFamily = new Map();
    this.hierarchyByFamily = undefined;
    this.selfDispatchMethods = [];
    this.selfDispatchTemplates = createIdentifierRecord();
    this.selfInstantiatingClassMethods = [];
    this.selfDispatchArgTemplates = createIdentifierRecord();
    this.resetInterprocParamState();
    this.clearContributed();
  }

  /**
   * Count a file pass-2 will resolve for THIS partition: the per-language file
   * count and path list the resolvers are primed with, and its call sites. The
   * defensive empty extraction carries `language: ""` and is not a file any
   * resolver will be handed.
   */
  private countOwnedExtraction(extraction: FileExtraction): void {
    if (extraction.language === "") return;
    this.extractedFilesByLanguage.set(
      extraction.language,
      (this.extractedFilesByLanguage.get(extraction.language) ?? 0) + 1,
    );
    const relPaths = this.extractedRelPathsByLanguage.get(extraction.language);
    if (relPaths === undefined) this.extractedRelPathsByLanguage.set(extraction.language, [extraction.relPath]);
    else relPaths.push(extraction.relPath);
    let callSites = 0;
    for (const chunk of extraction.chunks) callSites += chunk.calls.length;
    if (callSites > 0) this.extractedCallSitesByRelPath.set(extraction.relPath, callSites);
  }

  /**
   * Admit an UNCHANGED file to this run's pass-2 because its recorded cone
   * moved (bd tea-rags-mcp-7t2ee), after the barrier. It is counted like a
   * walked file — pass-2 primes and resolves it — but merges nothing: its
   * pass-1 facts were hydrated at `seal` from its persisted slice, which
   * describes exactly this content, and the barrier's products are frozen.
   */
  admitReresolvedFile(extraction: FileExtraction): void {
    this.countOwnedExtraction(extraction);
  }

  /**
   * Merge one file's pass-1 aggregates into the run-global maps. Called by the
   * extraction sink's `write` for every file walked in pass-1. Last-write-wins
   * on duplicate keys — same-class declarations across files are rare, and when
   * they happen the later definition is what the runtime would see too.
   *
   * A `mirror` file (bd tea-rags-mcp-sgo8v) merges exactly the same aggregates —
   * in the same absorb order, which is what keeps the last-write-wins keys equal
   * to a single worker's — but is recorded as walked-elsewhere rather than
   * counted as this partition's extraction.
   */
  absorb(
    extraction: FileExtraction,
    selfDispatchMethods: SelfDispatchMethod[],
    role: FileExtractionAbsorbRole = "own",
  ): void {
    // Counted here, not beside `stats.extractedFiles` in the sink, because this is
    // a run-global aggregate the barrier reads. The defensive empty extraction
    // carries `language: ""` and is not a file any resolver will be handed.
    if (role === "mirror") {
      this.mirroredRelPaths.add(extraction.relPath);
    } else {
      this.countOwnedExtraction(extraction);
    }
    // Class-name maps land in the file's language FAMILY (bd tea-rags-mcp-nbf8q).
    // An OPEN-class language folds every reopening instead of letting the last
    // absorbed file win (bd tea-rags-mcp-89k7k.35.30) — see `mergeClassHeritage`.
    const { language } = extraction;
    const openClasses = declaresOpenClasses(language);
    if (openClasses) this.mergeClassHeritage(extraction, "ancestors");
    else this.mergeIntoFamily(this.ancestorsByFamily, language, extraction.classAncestors, "ancestors", "overwrite");
    if (extraction.compactDeclaredClasses) {
      for (const fq of extraction.compactDeclaredClasses) this.compactClasses.add(fq);
    }
    for (const fq of extraction.unresolvedMixinClasses ?? []) this.unresolvedMixinClasses.add(fq);
    if (openClasses) {
      this.mergeClassHeritage(extraction, "prependedAncestors");
      this.mergeClassHeritage(extraction, "classExtends");
    } else {
      this.mergeIntoFamily(
        this.prependedAncestorsByFamily,
        language,
        extraction.classPrependedAncestors,
        "prependedAncestors",
        "overwrite",
      );
      this.mergeIntoFamily(this.classExtendsByFamily, language, extraction.classExtends, "classExtends", "overwrite");
    }
    // Explicit ORM table overrides (`self.table_name`), run-global so the barrier's
    // schema-column pre-pass sees every declaration (bd tea-rags-mcp-8l5fo).
    if (extraction.classSchemaTables) {
      for (const [k, v] of Object.entries(extraction.classSchemaTables)) {
        this.schemaTables[k] = v;
      }
    }
    // Function return types run-global, keyed by function name within the
    // file's language family (bd tea-rags-mcp-6g9c, qea83). A same-family name
    // collision is settled by declaring file, not by absorb order; the
    // resolver's symbol-table existence gate suppresses a wrong type that
    // survives it.
    this.mergeReturnTypes(language, extraction.functionReturnTypes, extraction.relPath);
    for (const [key, value] of Object.entries(extraction.attributeCastReturnTypes ?? {})) {
      this.attributeCastReturnTypes[key] = value;
      this.markContributed("attributeCastReturnTypes");
    }
    for (const [key, value] of Object.entries(extraction.relationReaderChains ?? {})) {
      this.relationReaderChains[key] = value;
      this.markContributed("relationReaderChains");
    }
    // The Ruby type-source PRECISE maps, run-global and keyed by class, so the
    // precise `@ivar.method()` / structured-return paths see types regardless of
    // the declaring file. Last-write-wins, mirroring functionReturnTypes.
    if (extraction.ivarTypes) {
      for (const [k, v] of Object.entries(extraction.ivarTypes)) {
        this.ivarTypes[k] = v;
        this.markContributed("ivarTypes");
      }
    }
    // `Cls#m` is spelled alike by Ruby, Python and Swift — per family (bd
    // tea-rags-mcp-qea83).
    this.mergeStructuredReturnTypes(language, withAssociationDeclarationScopes(extraction), "overwrite");
    // The class-key-addressed field channel, run-global (bd tea-rags-mcp-f0xaa).
    // The key already names the declaring file, so a union across files cannot
    // conflate two same-named classes and no language gate is needed — a walker
    // that never writes the channel contributes nothing.
    if (extraction.classFieldTypesByClassKey) {
      for (const [classKey, fields] of Object.entries(extraction.classFieldTypesByClassKey)) {
        this.classFieldTypesByClassKey[classKey] = {
          ...identifierEntry(this.classFieldTypesByClassKey, classKey),
          ...fields,
        };
      }
    }
    // Its call-assigned sibling (bd tea-rags-mcp-w205u, E4.6c) — same key, same
    // union, and the same reason no language gate is needed.
    if (extraction.classFieldCallResults) {
      for (const [classKey, fields] of Object.entries(extraction.classFieldCallResults)) {
        this.classFieldCallResults[classKey] = { ...identifierEntry(this.classFieldCallResults, classKey), ...fields };
      }
    }
    // The file's `from` statements, verbatim under its own path (bd
    // tea-rags-mcp-xpl83.3). Assignment rather than union: a re-walk must not
    // resurrect a statement the file no longer has.
    if (extraction.moduleReexports) {
      this.moduleReexports[extraction.relPath] = extraction.moduleReexports;
    }
    // Module-scope values (P4): keys already carry the declaring relPath.
    if (extraction.moduleValueTypes) Object.assign(this.moduleValueTypes, extraction.moduleValueTypes);
    // Callable-value sources (P2): keys already carry the passing relPath.
    if (extraction.callableArgSources) Object.assign(this.callableArgSources, extraction.callableArgSources);
    // The file's build constraint under its own path (bd tea-rags-mcp-e6xx):
    // replaced on a re-walk, and dropped when the file no longer declares one.
    if (extraction.buildConstraint !== undefined) {
      this.buildConstraintsByFile[extraction.relPath] = extraction.buildConstraint;
    } else if (extraction.relPath in this.buildConstraintsByFile) {
      delete this.buildConstraintsByFile[extraction.relPath];
    }
    // The file's type declarations under its own path (bd tea-rags-mcp-y99pg.1):
    // replaced on a re-walk, and dropped when the file no longer declares a type.
    // Only a language whose resolver reads the channel enters it (bd
    // tea-rags-mcp-vi0wx): another language's facts serve the naming lexicon.
    if (
      extraction.typeDeclarations !== undefined &&
      extraction.typeDeclarations.length > 0 &&
      this.readsTypeDeclarations(extraction.language)
    ) {
      this.typeDeclarations[extraction.relPath] = extraction.typeDeclarations;
    } else if (extraction.relPath in this.typeDeclarations) {
      delete this.typeDeclarations[extraction.relPath];
    }
    // A Rust crate root's macro_use crates under its own path (bd
    // tea-rags-mcp-s3i8m.4 B2), same replace-or-drop lifecycle.
    if (extraction.rustMacroUseCrates !== undefined && extraction.rustMacroUseCrates.length > 0) {
      this.rustMacroUseCratesByFile[extraction.relPath] = extraction.rustMacroUseCrates;
    } else if (extraction.relPath in this.rustMacroUseCratesByFile) {
      delete this.rustMacroUseCratesByFile[extraction.relPath];
    }
    // A Rust file's use import texts under its own path (bd
    // tea-rags-mcp-s3i8m letCall S4a), same replace-or-drop lifecycle.
    if (extraction.rustUseImports !== undefined && extraction.rustUseImports.length > 0) {
      this.rustUseImportsByFile[extraction.relPath] = extraction.rustUseImports;
    } else if (extraction.relPath in this.rustUseImportsByFile) {
      delete this.rustUseImportsByFile[extraction.relPath];
    }
    // A JVM file's package and package-level names under its own path (bd
    // tea-rags-mcp-d9z2r.2), same replace-or-drop lifecycle.
    if (extraction.packageDeclaration !== undefined) {
      this.packageDeclarationsByFile[extraction.relPath] = extraction.packageDeclaration;
    } else if (extraction.relPath in this.packageDeclarationsByFile) {
      delete this.packageDeclarationsByFile[extraction.relPath];
    }
    // The file's structural contracts under its own path (bd
    // tea-rags-mcp-39xca.14), same replace-or-drop lifecycle.
    if (extraction.structuralContracts !== undefined && extraction.structuralContracts.length > 0) {
      this.structuralContracts[extraction.relPath] = { language, contracts: extraction.structuralContracts };
    } else if (extraction.relPath in this.structuralContracts) {
      delete this.structuralContracts[extraction.relPath];
    }
    // Program-wide instantiation set for the cone resolver's RTA pruning (bd
    // tea-rags-mcp-pffv), regardless of which file instantiates the type.
    this.addDirectInstantiatedTypes(extraction.instantiatedTypes);
    // Ruby's sites stay unresolved until `seal` (bd tea-rags-mcp-0qaht.65).
    this.addInstantiationSites(extraction.language, extraction.rubyInstantiationSites);
    this.mergeExtendedHookMixins(extraction.extendedHookMixins);
    // Dispatch tables run-global by table name + defining relPath (bd
    // tea-rags-mcp-n0zj). Re-walking a file replaces its own def for that name, so
    // an incremental reindex stays idempotent.
    if (extraction.dispatchTables) {
      for (const [name, table] of Object.entries(extraction.dispatchTables)) {
        const defs = (this.dispatchTables[name] ??= []);
        const at = defs.findIndex((d) => d.relPath === extraction.relPath);
        if (at >= 0) defs[at] = { relPath: extraction.relPath, table };
        else defs.push({ relPath: extraction.relPath, table });
      }
    }
    // Merge callback-param maps run-global keyed by symbolId so the bounded
    // inter-proc join sees a callee's invoked param positions even when the call
    // site is in a different file.
    if (extraction.callbackParams) {
      for (const [symbolId, indices] of Object.entries(extraction.callbackParams)) {
        this.callbackParams[symbolId] = indices;
      }
    }
    if (selfDispatchMethods.length > 0) this.selfDispatchMethods.push(...selfDispatchMethods);
    // Interprocedural param typing, Increment 1 (bd tea-rags-mcp-bvalc): LIGHT
    // records only — deduped call-arg shapes, the positional param-name index,
    // `@ivar = <param>` links and the coordinates the walker already typed (the
    // derivation's gate). Only languages in the family, read through the SAME
    // `paramFamilyFactsOf` the persisted slice is built from (bd
    // tea-rags-mcp-m99j1.1.17), so a hydrated run admits exactly these facts.
    const paramFamily = paramFamilyFactsOf(extraction);
    if (paramFamily !== undefined) {
      for (const record of paramFamily.knownTargetCallArgs ?? []) {
        const key = knownTargetCallArgsKey(record);
        this.knownTargetCallArgs.set(key, record);
        this.knownTargetCallArgsLanguage.set(key, extraction.language);
      }
      for (const [coordinate, names] of Object.entries(paramFamily.methodParamNames)) {
        this.paramNames[coordinate] = names;
      }
      const links = this.classFieldParamLinksOn(paramFamily.fieldChannel);
      for (const [classKey, fields] of Object.entries(paramFamily.classFieldParamLinks ?? {})) {
        links[classKey] = { ...identifierEntry(links, classKey), ...fields };
      }
      for (const coordinate of paramFamily.typedClassFields) this.typedClassFields.add(coordinate);
    }
  }
}
