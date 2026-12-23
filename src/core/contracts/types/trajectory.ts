/**
 * Trajectory type system — payload signal descriptors, stats, and extraction context.
 */

import type { FilterPresetDef } from "./filter-preset.js";
import type { EnrichmentProvider, FilterDescriptor, FilterLevel } from "./provider.js";
import type { RecipeCollectionStats } from "./recipe.js";
import type { DerivedSignalDescriptor, RerankPreset, SignalLevel } from "./reranker.js";
import type { StatsAccumulatorDescriptor } from "./stats-accumulator.js";

/**
 * Narrow capability contract for explore-side filter construction. The full
 * `TrajectoryRegistry` class in `domains/trajectory/` structurally implements
 * this interface; explore strategies receive it as a DI parameter typed against
 * the contract, never the concrete registry — that keeps the domain boundary
 * (`explore` does not import `trajectory`).
 */
export interface TrajectoryFilterBuilder {
  buildMergedFilter: (
    typedParams: Record<string, unknown>,
    rawFilter?: Record<string, unknown>,
    level?: FilterLevel,
    /** The request's history clock, unix seconds — `FilterDescriptor.toCondition`'s `nowSec`. */
    nowSec?: number,
  ) => Record<string, unknown> | undefined;
  /**
   * Filter-preset DATA accessors (read-only contract — ISP). The registry owns
   * the definitions; CSV resolution + merge + unknown/empty errors live in the
   * api layer (ExploreOps), keeping the trajectory→explore boundary intact.
   * Population (`setFilterPresets`) is a concrete-class concern of
   * `TrajectoryRegistry`, called only by the composition root — it is
   * deliberately absent from this read-side contract so no read consumer can
   * mutate the preset table through the interface.
   */
  getFilterPresetDef: (name: string) => FilterPresetDef | undefined;
  filterPresetNames: () => string[];
}

/** What statistics to compute for this signal at collection level. */
export interface SignalStatsRequest {
  /**
   * Percentile-to-label mapping. Keys are pNN (e.g. p25, p50, p75, p95).
   * Percentiles to collect are derived from keys.
   * Labels are used in ranking overlay and get_index_metrics labelMap.
   */
  labels?: Record<string, string>;
  /**
   * Which end of a run of bands sharing one threshold a value belongs to.
   *
   * Percentiles are non-decreasing, so an atomic distribution puts several
   * labels on the same number and the bands between them vanish. Which of the
   * surviving names is right is a property of the SIGNAL, not of the data, and
   * nothing about the numbers reveals it:
   *
   *   • `blameDominantAuthorPct` ties at 100 because most files have one
   *     author. 100% dominance IS a deep silo, so the tie reads `"upper"`.
   *   • `blameContributorCount` ties at 1 because most chunks have one author.
   *     One contributor is `solo` and never `team`, so it reads `"lower"`.
   *   • `codegraph.chunk.fanIn` ties at 1 the same way, but one caller is
   *     `typical`, not `unused` — `"upper"` again, on an identical shape.
   *
   * Defaults to `"upper"`, which is what the resolver does anyway (it keeps the
   * last band the value reaches). Declare `"lower"` only where a measured tie
   * produces a name that is wrong about the code.
   */
  bandTieBreak?: "lower" | "upper";
  /**
   * Extra percentiles to compute at index time beyond those declared via
   * `labels` keys. Required when OTHER descriptors reference this signal via
   * `confidence.support` and need percentiles not part of this signal's own
   * labelMap. Example: `git.file.commitCount` declares p25/p50/p75/p95 in
   * labels but must add p10 here because `bugFixRate.confidence` references
   * "p10" of commitCount as a label clamp threshold.
   *
   * Validation: `validateSignalDependencies` (collection-stats.ts) throws at
   * descriptor-load time if any signal references a percentile that's not
   * declared in EITHER labels keys OR percentilesToCompute on the support.
   */
  percentilesToCompute?: number[];
  /**
   * Optional confidence declaration — when this signal is a ratio or aggregate
   * whose reliability depends on a sibling support signal (e.g. bugFixRate
   * depends on commitCount), declare the support + how score-side dampening
   * and label-side clamp consume it. See SignalConfidence for shape.
   */
  confidence?: SignalConfidence;
  /** Compute arithmetic mean */
  mean?: boolean;
  /** Compute standard deviation */
  stddev?: boolean;
  /**
   * Only sample points whose `payload.chunkType` is this value, or one of these
   * values. A list is what a per-SCOPE signal needs: scope detection routes
   * `function` chunks to the source bucket and `test` chunks to the test one, so
   * a single value can only ever populate one of the two and the other bucket's
   * distribution silently disappears — visible today as the missing `test` entry
   * on `methodLines` / `methodDensity` / every `codegraph.chunk.*`.
   */
  chunkTypeFilter?: string | readonly string[];
  /**
   * The signal's distribution is only meaningful over source code, so the test
   * bucket is neither sampled nor published — a test-scope point keeps the bare
   * number instead of a label.
   *
   * Distinct from `chunkTypeFilter`, which narrows WHICH chunks are sampled and
   * empties the test bucket only as a side effect of the chunk types it happens
   * to name. This says the emptiness is the POINT: `git.*.bugFixRate` measures
   * how much of a file's history was spent fixing it, and a test file's fix rate
   * tracks the code under test, not the test. Grading a spec against other specs
   * on that axis answers a question nobody asked.
   *
   * Declaring it changes what the stats file SAMPLES, so it is part of
   * `describeStatsSamplingContract` — an index built before the flip keeps its
   * stale test-scope percentiles until the stats-contract drift axis reports
   * them.
   */
  sourceScopeOnly?: boolean;
  /**
   * Treat the signal as file-scoped: contribute at most one value per distinct
   * `relativePath` to each stats bucket (global, per-language, per-scope).
   *
   * Set it whenever the same value is stamped on every chunk of a file (e.g.
   * `moduleMethodCount`). Without it the distribution describes chunks, not
   * files, and a many-chunk file dominates its own percentiles.
   */
  dedupeByFile?: boolean;
  /**
   * Sample this signal only from units the collection observed WELL ENOUGH: a
   * unit contributes its value to a stats bucket only when its support value is
   * at or above this percentile of the SUPPORT signal's own distribution in the
   * same bucket. The support is whichever sibling `stats.confidence.support`
   * already names — there is no second way to declare it.
   *
   * The floor is a percentile and never a constant, because what counts as
   * "observed well enough" is a property of the corpus. Measured on this
   * project's own index, typescript source, comparing the raw rate's observed
   * variance against the pure-binomial floor `mean_i[p(1-p)/n_i]` — a ratio at
   * or below 1 means the spread is indistinguishable from sampling noise:
   *
   *   git.chunk.bugFixRate   n>=1 → 0.94   n>=3 → 1.44   n>=10 → 1.99
   *   git.file.bugFixRate    n>=1 → 0.82   n>=3 → 1.75   n>=10 → 3.00
   *
   * At the bottom of the support distribution the only attainable rates are 0
   * and 100, so the whole population manufactures both tails: p95 sits ON the
   * 100 atom and the `critical` band grades nothing. Excluding that
   * subpopulation both restores real dispersion and moves p95 off the atom. The
   * support's OWN p75 is where it happens — 3 commits per chunk and 4 per file
   * on this index — which is a corpus-relative quantity, so the declaration
   * names the percentile and lets the sampler resolve the number.
   *
   * Distinct from `sourceScopeOnly` and `chunkTypeFilter`, which select a
   * population by KIND — what a unit IS (a test, a callable). This one selects
   * by how well each unit was OBSERVED, which is a property of the measurement
   * rather than of the unit, and is therefore not knowable until the support's
   * own distribution exists. The sampler consequently resolves it at finalize
   * time and persists the resolved number as `SignalStats.supportFloor`, so the
   * label path excludes exactly the units the bands were computed without.
   *
   * Declaring it changes what the stats file SAMPLES, so it is part of
   * `describeStatsSamplingContract`.
   */
  minSupportPercentile?: number;
  /**
   * Declare that 0 is a real measurement of this signal, not the absence of
   * one, so a zero-valued point joins the percentile sample.
   *
   * The sampler drops zeros by default because for most signals a 0 means the
   * producer never reached the file — `run-finalize.ts` falls back to
   * `ZERO_FILE_METRICS` for a path its metrics map has no row for. Ratios are
   * the opposite case: a file with eight commits and no
   * fix among them MEASURED `bugFixRate: 0`. Leave those out and the
   * percentiles describe P(x | x > 0) — "files that had at least one fix" —
   * so every bucket boundary sits above where the population actually is, and
   * on a corpus whose survivors are mostly one-commit chunks the whole labelMap
   * collapses onto a single value.
   *
   * Set it per signal, never as a sweep: whether 0 means "measured none" or
   * "never measured" is a fact about that signal's producer.
   */
  zeroIsValidObservation?: boolean;
  /**
   * Values the signal takes for a whole structural CLASS of units, regardless
   * of how well any unit was observed. A point whose value equals one of them
   * contributes nothing to any stats bucket (global, per-language, per-scope).
   *
   * Martin instability `fanOut / (fanIn + fanOut)` reads exactly 1 for every
   * file with `fanIn` 0 and exactly 0 for every file with `fanOut` 0, at any
   * support: pure source and pure sink are memberships, not positions on the
   * scale. Left in the sample they decide where the bands sit. Measured on this
   * project's own index, typescript source, 1158 files (427 at 0, 53 at 1): the
   * support-floored sample reads p95 = 1.000 over 306 files, so the top band
   * `unstable` holds a single value; interior only (0 < I < 1) gives p95 0.889
   * over 678, and interior plus the p75 support floor gives p75 0.833, p90
   * 0.889, p95 0.909 over 289.
   *
   * Atoms leave the SAMPLE only. They are still graded against the bands the
   * interior produced, which is the point: I == 1 lands above the interior p95
   * and reads `unstable`, I == 0 lands below p50 and reads `stable` — exactly
   * Martin's reading of the two classes. The label path therefore needs no
   * counterpart of this field, unlike `minSupportPercentile`.
   *
   * Distinct from `zeroIsValidObservation`, which answers whether a 0 was
   * MEASURED at all; an atom was measured perfectly well and is excluded
   * because its value is class membership. An atom wins over that flag: a
   * declared atom 0 leaves the sample even when zeros are valid observations.
   * Distinct from `minSupportPercentile`, which selects by observation quality:
   * no support floor removes an atom, because a 33-edge entry point reads 1 as
   * surely as a one-edge one. The two compose — the floor is resolved from the
   * SUPPORT's distribution, which atoms of this signal do not touch, and the
   * atom rule then drops the atoms the floor would have admitted.
   *
   * Declaring it changes what the stats file SAMPLES, so it is part of
   * `describeStatsSamplingContract`.
   */
  structuralAtoms?: readonly number[];
  /**
   * A class of units named by a SIBLING signal: a unit whose co-signal equals
   * `equals` belongs to it, leaves every stats bucket (global, per-language,
   * per-scope), and reads `label` on the read path with no percentile lookup.
   *
   * `git.file.recentDominantAuthorPct` over a file whose recent history has
   * one author reads 100 by construction. Measured on this project's own
   * index, 72% of files sat on that value and every published threshold
   * (p25/p50/p75/p95) was 100 — one reachable name, so the ladder graded
   * nothing (bd tea-rags-mcp-od098). The co-signal answers the question the
   * percentile could not: one recent contributor is `solo`, and the ladder is
   * cut over the files where dominance is a position rather than a class.
   *
   * Distinct from `structuralAtoms`, which names class VALUES of the signal
   * itself and grades them on the interior ladder: declaring the atom 100 here
   * would sample the same files but label a solo file `silo` — above the
   * interior p95 — which reads as a bus-factor finding about a file that
   * simply has one recent author. The class is named by the co-signal because
   * that is what defines it, and it earns its own label instead of a band.
   * Distinct from
   * `minSupportPercentile`, which selects by how WELL a unit was observed and
   * leaves the excluded units unlabeled; a class member was observed perfectly
   * well and is labeled.
   *
   * The co-signal is a bare name resolved at the signal's own namespace and
   * scope, the way `confidence.support` is. A unit whose co-signal is missing
   * cannot be shown to belong to the class and is sampled as before.
   *
   * Declaring it changes what the stats file SAMPLES, so `coSignal` and
   * `equals` are part of `describeStatsSamplingContract`; `label` is a
   * read-side name and is not.
   */
  coSignalClass?: CoSignalClass;
  /**
   * Display hint for consumers rendering this signal's thresholds (prime digest,
   * get_index_metrics labelMap). The stored labelMap / threshold value always
   * stays RAW — this is a render-time hint only, never a value transform.
   *
   * - `"percent"` — value is a fraction ∈ [0,1]; render ×100 with a `%` suffix.
   *   Use for normalized signals whose meaningful percentiles live at 1e-4..1e-1
   *   (e.g. `codegraph.chunk.pageRank`) and otherwise round to "≤0".
   * - `"percent100"` — value is ALREADY a percentage ∈ [0,100]; append a `%`
   *   suffix WITHOUT scaling. Use for signals stored on the 0–100 scale
   *   (e.g. `git.*.bugFixRate`).
   */
  format?: "percent" | "percent100";
}

/** `SignalStatsRequest.coSignalClass` — see there for the semantics. */
export interface CoSignalClass {
  /** Bare sibling name at the signal's own namespace and scope (e.g. `recentContributorCount`). */
  coSignal: string;
  /** Co-signal value that makes a unit a class member. */
  equals: number;
  /** Label every class member reads, with no percentile lookup. */
  label: string;
}

/**
 * One label-clamp rule: when the support sibling's value is at or below
 * `whenSupportAtOrBelow`, the signal's overlay label is capped at `ceiling`.
 * `ceiling` MUST be one of the values in the descriptor's `labels` map;
 * runtime resolver enforces this and throws on misconfiguration.
 *
 * The comparison INCLUDES the threshold, and the field is named for it. A `pN`
 * threshold resolves to `percentiles[N]` — the value AT the Nth percentile —
 * and supports are typically discrete counts, so the entire bottom-N% mass can
 * sit ON that one value. A strict `<` then excludes exactly the population the
 * rule exists to catch: `git.file.commitCount` has p10 = p25 = 1 and a minimum
 * of 1 on this project's own index, which made both `bugFixRate` rules
 * unsatisfiable and the clamp dead for every point.
 *
 * `whenSupportAtOrBelow` accepts two forms:
 *   • `number` — static threshold, used as-is.
 *   • `"pN"` — adaptive percentile of the SUPPORT signal (e.g. "p25" reads
 *     p25 of `git.{scope}.{confidence.support}` from collection stats).
 *     Reranker pre-resolves the string to a number before applying.
 *
 * `fallback` is the static threshold used when `whenSupportAtOrBelow` is a
 * percentile string AND collection stats are unavailable (or the support
 * signal has no recorded percentile). Required when `whenSupportAtOrBelow` is
 * a string; ignored when it's a number.
 */
export interface ConfidenceClampRule {
  whenSupportAtOrBelow: number | `p${number}`;
  fallback?: number;
  ceiling: string;
}

/**
 * Unified confidence declaration for a raw payload signal.
 *
 * Lives on `PayloadSignalDescriptor.stats.confidence`. Drives two consumers
 * that share one source of truth:
 * 1. Score-side: `confidenceDampening(supportValue, score.threshold)` in
 *    derived-signal extraction. Replaces per-signal-class `dampeningSource` +
 *    `FALLBACK_THRESHOLD` constants.
 * 2. Label-side: walks `label.rules` to cap overlay labels at low-support
 *    bins. Raw value is preserved; only the bin shifts.
 *
 * `support` is a bare sibling signal name resolved at the SAME scope as the
 * signal being labeled — file-scope descriptors read file-scope siblings,
 * chunk-scope read chunk-scope. Cross-scope reads are out of scope.
 */
export interface SignalConfidence {
  /** Bare sibling name (e.g. "commitCount"). Same-scope resolution only. */
  support: string;
  /**
   * Optional continuous dampening parameters for score path. The reranker
   * resolves `k = max(adaptive, threshold)` — a genuine floor, not a fallback.
   *   • `threshold` — STATIC floor. It applies whenever the adaptive value
   *     comes out below it, and stands alone when collection stats are
   *     unavailable or `adaptivePercentile` resolves to nothing.
   *   • `adaptivePercentile` — percentile of the support sibling read from
   *     collection stats as the adaptive `k` for `confidenceDampening`. The
   *     reranker passes the resolved value via
   *     `ExtractContext.dampeningThreshold`; absent, it looks up p25 for
   *     backwards compatibility with the legacy `GIT_FILE_DAMPENING`
   *     convention.
   *
   * Taking the max is what keeps the mechanism alive on an atomic support
   * distribution: `confidenceDampening` returns 1 for every `n >= k`, so an
   * adaptive percentile that collapses onto the support's minimum disables
   * dampening for the whole corpus. Measured on this index — `commitCount`
   * p25 = 1 — which is the bug `tea-rags-mcp-1lyui` records.
   */
  score?: { threshold: number; adaptivePercentile?: number };
  /** Optional categorical clamp rules for label path. */
  label?: { rules: ConfidenceClampRule[] };
}

/** Raw Qdrant payload field descriptor — key + type + description. */
export interface PayloadSignalDescriptor {
  /** Full Qdrant payload path (e.g. "git.file.commitCount") */
  key: string;
  /** Data type */
  type: "string" | "number" | "boolean" | "string[]" | "timestamp";
  /** Human-readable description */
  description: string;
  /** Optional: declare what collection-level stats to compute for this signal */
  stats?: SignalStatsRequest;
  /** Include in metaOnly results even without overlay mask. Default: false. */
  essential?: boolean;
  /**
   * Granularity the value describes — meaningful for FLAT keys only; a nested
   * key names its level in its path (`git.file.*`, `git.chunk.*`). `"file"`
   * marks a property of the whole file, identical on every chunk of it
   * (`language`, `imports`, `moduleLines`). `level: "file"` search results
   * keep only these flat keys: a file hit is one representative chunk, and
   * everything else on it describes that chunk, not the file. Default: chunk.
   */
  level?: SignalLevel;
  /**
   * What the value depends on beyond the indexed commit — and so how a row of
   * a working tree that differs from it (a dirty or linked tree) gets it
   * (bd tea-rags-mcp-39xca.20). REQUIRED: a new signal cannot compile without
   * deciding it, so it never inherits a stale base value by accident. The
   * overlay applies it generically; see {@link PayloadSignalTreeDependence}.
   */
  treeDependence: PayloadSignalTreeDependence;
}

/**
 * How a payload signal depends on the working tree (bd tea-rags-mcp-39xca.20).
 *
 * - `history-only` — a function of commit history alone. An uncommitted edit
 *   has no history of its own, so a tree row inherits the base point's value.
 * - `line-count` — commit history over the CURRENT line count of the file or
 *   chunk. A tree row inherits the history and the owning trajectory's
 *   {@link PayloadSignalLineCountFormula} recomputes the value over the tree's
 *   line count.
 * - `tree-content` — a function of the tree file's content. Chunker-produced
 *   values come fresh with the tree row; an enrichment-produced one (blame over
 *   the live-line set) is inherited and knowingly stale until the edit is
 *   committed and reindexed.
 * - `tree-graph` — read from the tree's code graph when it is built, else
 *   inherited from the base point.
 */
export type PayloadSignalTreeDependence = "history-only" | "line-count" | "tree-content" | "tree-graph";

/** What a `line-count` signal is recomputed from, for one inherited payload block. */
export interface PayloadSignalLineCountInput {
  /** The inherited block the signal's key sits in (e.g. the base point's `git.chunk`). */
  readonly block: Readonly<Record<string, unknown>>;
  /** Lines the inherited value was computed over; `undefined` when the base does not tell. */
  readonly baseLineCount: number | undefined;
  /** Lines the tree's file (file block) or row (chunk block) spans. */
  readonly treeLineCount: number;
}

/**
 * The owning trajectory's formula for one `line-count` signal: its value over
 * `treeLineCount`, from the inherited block. `undefined` → the inputs do not
 * determine it, and the inherited value stands.
 */
export type PayloadSignalLineCountFormula = (input: PayloadSignalLineCountInput) => number | undefined;

/** Everything the working-tree overlay needs to apply each signal's tree dependence. */
export interface PayloadSignalTreeRecompute {
  readonly descriptors: readonly PayloadSignalDescriptor[];
  /** The `line-count` formulas, by descriptor key — one per `line-count` descriptor. */
  readonly lineCountFormulas: ReadonlyMap<string, PayloadSignalLineCountFormula>;
}

/**
 * A payload key together with the trajectory that declares it.
 *
 * Every payload key already knows its owner at the point the registry
 * aggregates descriptors — the attribution is lost only because the
 * aggregation flattens to `descriptor.key`. Carrying it instead lets schema
 * drift name the exact recompute scope rather than guessing from the key's
 * string prefix, which would break the first time a provider's key and its
 * payload namespace diverge (`codegraph.symbols` already writes `codegraph.*`).
 */
export interface PayloadKeyOwner {
  key: string;
  /**
   * Trajectory key that declares this payload key. Absent for keys written
   * outside any trajectory — `navigation` is produced by the chunker.
   */
  trajectory?: string;
  /**
   * True when the owning trajectory carries an `EnrichmentProvider`, so
   * re-running enrichment repopulates the key. False for payload written
   * during chunking, which only a full reindex can rebuild.
   */
  recomputable: boolean;
}

/**
 * Smallest value a label may resolve at, regardless of what the collection's
 * own percentile says — `threshold = max(percentile, floor)`.
 *
 * Keyed signal key → label name → floor. A percentile answers "large FOR THIS
 * PROJECT", which on a clean codebase always nominates something as the worst
 * 5% and on a legacy monolith reads a 400-line file as small. The floor is the
 * absolute half of that verdict, carried from published linter limits (ESLint
 * `max-lines`, RuboCop `Metrics/ClassLength`, pylint `max-module-lines`, Sonar
 * S1448), so it is per-LANGUAGE: `domains/language/<lang>/signal-floors.ts`
 * owns the numbers, `LanguageFactoryDescriptor.signalFloors()` aggregates them.
 *
 * Floors are a Metrics-layer concern, never a Stats-layer one: the cached
 * distribution stays raw and a floor change takes effect on the next query.
 */
export type SignalFloors = Readonly<Record<string, Readonly<Record<string, number>>>>;

/** Computed statistics for a single signal across the collection. */
export interface SignalStats {
  count: number;
  min: number;
  max: number;
  /** Keyed by percentile number: { 25: 4.2, 50: 8.1, 75: 15.3, 95: 42.0 } */
  percentiles: Record<number, number>;
  mean?: number;
  stddev?: number;
  /**
   * Support value a unit had to reach to enter this sample, for a signal
   * declaring `stats.minSupportPercentile`. The sampler resolves it from the
   * support signal's distribution in THIS bucket and persists it here so the
   * label path uses the identical number instead of re-deriving one; absent for
   * an ungated signal, and absent on any file sampled before the declaration —
   * where the bands were computed over everything, so grading everything
   * against them stays the consistent reading until the `statsContract` drift
   * axis repairs the file.
   */
  supportFloor?: number;
}

/** Signal stats split by scope (source code vs test code). */
export interface ScopedSignalStats {
  source: SignalStats;
  test?: SignalStats;
}

/** Time range covered by git enrichment data at a specific level. */
export interface LevelTimeRange {
  /** Earliest timestamp (file: firstCreatedAt, chunk: lastModifiedAt). */
  oldest: number;
  /** Latest lastModifiedAt timestamp. */
  newest: number;
  /** Configured time window for this level (months). */
  configTimePeriodMonths?: number;
}

/** Time range covered by git enrichment data, separated by signal level. */
export interface EnrichmentTimeRange {
  /** File-level: min firstCreatedAt → max lastModifiedAt. */
  file: LevelTimeRange;
  /** Chunk-level: min lastModifiedAt → max lastModifiedAt. */
  chunk?: LevelTimeRange;
  /** Number of distinct files that have git enrichment data. */
  filesWithGitData: number;
}

/** Distribution breakdowns across the collection. */
export interface Distributions {
  totalFiles: number;
  language: Record<string, number>;
  chunkType: Record<string, number>;
  documentation: { docs: number; code: number };
  /** Top dominant authors by commit-based attribution (recentDominantAuthor). */
  topAuthors: { name: string; chunks: number }[];
  /** Top dominant authors by line-based attribution (blameDominantAuthor from `git blame HEAD`). */
  topBlameAuthors: { name: string; chunks: number }[];
  othersCount: number;
  /** Top-level dirs by distinct file count (max 5; "." = root files). Optional: stats files predating it omit it. */
  topDirs?: { dir: string; files: number }[];
  /** Time range of git enrichment data. Undefined when no git data present. */
  enrichmentTimeRange?: EnrichmentTimeRange;
}

/**
 * Similarity scale of one collection: cosine between random pairs of stored
 * vectors. Search confidence reads a result set as a z-score against it, so
 * that no absolute score threshold — a property of the embedding model — ever
 * enters the mechanism. Sampled at index time by `computeScoreBackground`.
 */
export interface ScoreBackground {
  mean: number;
  stddev: number;
  /** Number of vector PAIRS the background was measured over. */
  sampleCount: number;
}

/** Collection-wide signal statistics, cached between reindexes. */
export interface CollectionSignalStats {
  perSignal: Map<string, SignalStats>;
  /** Per-language signal stats, split by scope. Key = language name, value = signal → scoped stats. */
  perLanguage: Map<string, Map<string, ScopedSignalStats>>;
  distributions: Distributions;
  computedAt: number;
  /**
   * Similarity scale of this collection. Absent on indexes built before the
   * background was introduced — search confidence is omitted rather than
   * guessed when it is missing, and a reindex fills it in.
   */
  scoreBackground?: ScoreBackground;
  /**
   * The sampling procedure these numbers were produced under, one entry per
   * signal (`describeStatsSamplingContract`). Emitted by the computation rather
   * than supplied by its caller, so the stamp cannot describe a different
   * sample than the one beside it.
   *
   * Absent on every stats file written before the stamp existed. That absence
   * is not "no drift" — it is "unstamped", and the drift monitor says so.
   */
  samplingContract?: Record<string, string>;
  /** What an index run of a `recipes` collection adds; absent for every other type. */
  recipes?: RecipeCollectionStats;
  /** Digest of what `recipes.calibration` and `recipes.whenVectors` were computed from; present exactly when they are. */
  recipeCalibrationDigest?: string;
}

/** Context passed to DerivedSignalDescriptor.extract() for adaptive normalization. */
export interface ExtractContext {
  /** Per-source adaptive bounds keyed by source name (e.g. "file.ageDays" → 365) */
  bounds?: Record<string, number>;
  /**
   * Confidence dampening threshold for the FILE scope (k_f), resolved by Reranker
   * from `file.{support}` collection stats. File-only signals read just this.
   */
  dampeningThreshold?: number;
  /**
   * Confidence dampening threshold for the CHUNK scope (k_c), resolved by Reranker
   * from `chunk.{support}` collection stats. Blended signals dampen their chunk
   * component with this so a low-N chunk inside a high-commit file is not granted
   * the file's confidence (and vice versa). Absent for file-only signals.
   */
  dampeningThresholdChunk?: number;
  /**
   * Unified confidence declaration from the raw payload signal descriptor.
   * Derived signals that previously hardcoded `dampeningSource` and a static
   * `FALLBACK_THRESHOLD` SHOULD read parameters from here:
   * `ctx.confidence?.support` + `ctx.confidence?.score?.threshold`.
   * Populated by Reranker from the raw descriptor's `stats.confidence`.
   * Coexists with `dampeningThreshold` during migration — see
   * `.claude/rules/signal-confidence.md`.
   */
  confidence?: SignalConfidence;
  /** Collection-level signal statistics for signals needing specific percentiles (p50, p25, etc.) */
  collectionStats?: CollectionSignalStats;
  /** Signal level from preset — when "file", forces alpha=0 (pure file signals). */
  signalLevel?: SignalLevel;
  /** Search query text for query-dependent signals (e.g. heading relevance). */
  query?: string;
  /**
   * Query-time reference clock, unix SECONDS — the unit of
   * `git.{file,chunk}.lastModifiedAt`. Injected by the Reranker once per rerank
   * so age-family signals (`age`, `recency`, overlay ageDays) derive their
   * value from lastModifiedAt at READ time (bd tea-rags-mcp-9ot33) and tests
   * stay deterministic. Consumers default to the current time when absent.
   */
  now?: number;
}

/**
 * Trajectory — unified entry point for a trajectory module.
 *
 * Aggregates all query-side (signals, reranking, filters, presets)
 * and ingest-side (enrichment provider) capabilities under a single key.
 */
export interface Trajectory {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  // Query-side
  readonly payloadSignals: PayloadSignalDescriptor[];
  readonly derivedSignals: DerivedSignalDescriptor[];
  readonly filters: FilterDescriptor[];
  readonly presets: RerankPreset[];
  // Collection-stats (ISP) — optional: accumulators the trajectory contributes
  // to computeCollectionStats. Reads payload fields only this trajectory owns.
  readonly statsAccumulators?: StatsAccumulatorDescriptor[];
  /**
   * The formula of each of this trajectory's `line-count` payload signals, by
   * key — the trajectory owns its arithmetic; the working-tree overlay only
   * applies it. Required whenever a payload signal declares `line-count`.
   */
  readonly lineCountFormulas?: ReadonlyMap<string, PayloadSignalLineCountFormula>;
  // Ingest-side (ISP) — optional: not all trajectories have ingest enrichment
  readonly enrichment?: EnrichmentProvider;
}
