/**
 * review_changes DTO (bd tea-rags-mcp-89k7k.1.4, F3) — every diff-scoped
 * report over ONE working-tree change, in one call. The request names the
 * change exactly as `get_naming_lexicon`'s diff mode does (the F0 reader's
 * contract: worktree addressing, merge-base semantics, the file cap); the
 * response is one envelope plus a section map keyed by section id.
 *
 * Two different absences, two different signals (owner-confirmed 2026-10-01):
 * a section NOT in the request is OMITTED from the map — absence is not
 * not-built; a section IN the request whose substrate is missing appears with
 * `built: false` and its reason. An unknown section id fails loud at the
 * boundary (the enum is derived from the live provider registry), so an agent
 * asking for a section never has to guess whether it ran.
 */

import type { ArchitectureFindingKeyFamily } from "../../../contracts/types/architecture-finding-key.js";
import type {
  ArchitectureViolationImpactTier,
  CochangeSignificanceSummary,
} from "../../../contracts/types/architecture-report.js";
import type { DocReferenceKind } from "../../../contracts/types/codegraph-storage.js";
import type { DiffDetectorFinding, DiffDetectorStatus } from "../../../contracts/types/diff-detector-finding.js";
import type { TemporalCohesionReport } from "../../../contracts/types/temporal-cohesion.js";
import type { UndocumentedEnvVariableRow } from "./doc-drift.js";
import type { CollectionRef } from "./explore.js";
import type { NamingReviewResult } from "./naming-lexicon.js";
import type { WorkingTreeMarker } from "./working-tree.js";

/**
 * Section ids the review knows. The MCP enum is NOT this union — it is derived
 * from the live provider registry (`reviewSectionIds`) — so the two lists stay
 * in step by construction, not by hand.
 */
export type ReviewSectionId =
  | "naming"
  | "incompleteChange"
  | "cohesion"
  | "architecture"
  | "norms"
  | "docReferences"
  | "recipeTriggers"
  | "recipeReview";

/** The change to review: the base to diff against, or an explicit list of files. */
export interface ReviewChangesRequest extends CollectionRef {
  /**
   * Review the working tree's change (spec §6): `base` resolved to its
   * merge-base with HEAD — what THIS branch changed — untracked files
   * included. Default `HEAD` (uncommitted work).
   */
  changes?: { base?: string };
  /** Review these files only, against `changes.base` the same way; a listed file with no diff is reviewed whole. */
  files?: string[];
  /**
   * ALLOWLIST of section ids, default every registered section —
   * `recipeTriggers` and `recipeReview` only for a project with a recipes collection. Allowlist
   * only — no exclude form; "all but X" is spelled out. Unknown id = error.
   */
  sections?: ReviewSectionId[];
}

/** One file a section did not judge, and why — absence, never a zero. */
export interface ReviewSectionNotJudgedEntry {
  relPath: string;
  reason: string;
  detail?: string;
}

/**
 * Files some section did not judge, each listed ONCE at review level and
 * grouped by the sections' reasons (bd tea-rags-mcp-56fax): the same unjudged
 * files used to repeat in every section's own list. `reasons` = section id →
 * why that section skipped every file in `relPaths`.
 */
export interface ReviewNotJudgedFiles {
  reasons: Partial<Record<ReviewSectionId, string>>;
  details?: Partial<Record<ReviewSectionId, string>>;
  relPaths: string[];
  /** The sub-collection that left these files unjudged — present only when the review spans several (`collections`). */
  collection?: string;
}

/** The uniform envelope every section result carries beside its own payload. */
export interface ReviewSectionEnvelope {
  built: boolean;
  /** When not built: the substrate that was missing or failed. */
  reason?: string;
  /**
   * Files this section did not judge. A provider answers the entries; the
   * review answer keeps their COUNT here and lists the files once in
   * `ReviewChangesReviewBlock.notJudged`.
   */
  notJudged?: number | readonly ReviewSectionNotJudgedEntry[];
}

/**
 * `naming` payload: the `get_naming_lexicon` diff review (`NamingReviewResult`)
 * verbatim — findings, checked, conforming, novel, notJudgedBy, notJudgedNames
 * — field parity for free until the lexicon endpoint's own diff mode
 * is removed after F4.
 */
export type NamingSectionResult = ReviewSectionEnvelope & NamingReviewResult;

/**
 * What the missing partner IS — the finding's tier, not its evidence (bd
 * tea-rags-mcp-89k7k.1.12). A missing TEST update is the first-class signal
 * (top tier); a documentation partner is a separate low tier; a generated
 * artefact is never a finding at all.
 */
export type IncompleteChangePartnerKind = "test" | "source" | "documentation";

/**
 * One incomplete-change finding (the review half of bd tea-rags-mcp-3kykc):
 * history says `file` and `missingPartner` change together; this diff touches
 * `file` and not the partner — the change may be missing its other half. The
 * finding has cleared the co-change significance gate (bd
 * tea-rags-mcp-89k7k.1.14) and the Wilson strength cut over the corpus (bd
 * tea-rags-mcp-89k7k.1.12): what raw
 * support used to surface is now only the evidence, never the ranking.
 */
export interface IncompleteChangePartner {
  file: string;
  missingPartner: string;
  /** {@link IncompleteChangePartnerKind} of `missingPartner`. */
  partnerKind: IncompleteChangePartnerKind;
  /** Admitted bundles that touched both files. */
  support: number;
  /** P(missingPartner changes | file changes). */
  confidence: number;
  /**
   * How sure the history is the pair moves together — the larger direction's
   * Wilson lower bound, the same `cochangeStrength` silent coupling ranks by.
   */
  strength: number;
  /** support·N/(changes(A)·changes(B)); above 1 = the pair beats chance. */
  lift: number;
  /**
   * The structural graph joins the two files (an import/call/re-export edge,
   * either direction) — the diff run's file-granular codegraph fact, ranking
   * the partner above one that only co-changed historically.
   */
  structurallyLinked: boolean;
  /** Unix seconds of the newest bundle that touched both. */
  lastCoChangeAt: number;
}

/**
 * A missing test partner the change covers another way (bd
 * tea-rags-mcp-89k7k.34): a test the change touches has the source as its
 * SUBJECT — the leading identifier of its top-level scope names a symbol the
 * source declares — and imports the source, both read from the working tree.
 * A note, not a finding: a test that only REACHES the source (a test of
 * another component calling it as a sub-step) never covers it.
 */
export interface IncompleteChangeCoveredPartner {
  file: string;
  missingPartner: string;
  /** The touched test whose subject is `file`. */
  coveredBy: string;
  /** The symbol `file` declares that the covering test's top scope names. */
  subject: string;
}

export interface IncompleteChangeSectionPayload {
  partners: readonly IncompleteChangePartner[];
  /**
   * Missing test partners demoted to notes — a touched test's subject is the
   * source ({@link IncompleteChangeCoveredPartner}). Absent when none.
   */
  coveredPartners?: readonly IncompleteChangeCoveredPartner[];
  /**
   * The strength cut every listed finding cleared: Otsu's over the corpus's
   * candidate strengths when that population is bimodal enough, the strict
   * 0.5 majority floor otherwise — `strengthThresholdMethod` says which, so a
   * `majority` cut is read as the corpus refusing to draw one, not as 0.5
   * being special (bd tea-rags-mcp-r8hme.46's gate, consumed honestly).
   */
  strengthThreshold: number;
  strengthThresholdMethod: "otsu" | "majority";
  /** η of the Otsu cut — its evidence, or the rejection evidence under `majority`. */
  strengthSeparability?: number;
  /**
   * The pair admission gate every finding cleared before the strength cut (bd
   * tea-rags-mcp-89k7k.1.14): the query family of pairs touching the diff,
   * judged against the history minus the diff's own commits. Absent when the
   * co-change read carried no bundle membership (lift > 1 then admits).
   */
  cochangeSignificance?: CochangeSignificanceSummary;
  /** Diff-touching partner pairs the significance gate did not admit. */
  notSignificant?: number;
  /**
   * Diff-touching pairs with a version manifest on either side (package
   * manifest, lockfile, version pin, `.claude-plugin/` `plugin.json`) —
   * version-bump history, excluded before the gates. Absent when none.
   */
  versionManifestPairs?: number;
  /** Findings past the cap of 50 — counted, not listed. */
  truncated?: number;
}

export type IncompleteChangeSectionResult = ReviewSectionEnvelope & IncompleteChangeSectionPayload;

/**
 * `cohesion` payload: per changed file, the A3 behavioral-cohesion analysis
 * over the persisted per-symbol commit sets (S1, bd tea-rags-mcp-3gz4f) —
 * clusters, cohesion share, split candidates.
 */
export interface CohesionSectionPayload {
  reports: readonly TemporalCohesionReport[];
  /** Files whose read produced a report (counted before the cap). */
  analyzedFiles: number;
  /** Files with no report — listed in the envelope's `notJudged` as `noCohesionData`. */
  nullReports: number;
  /** Reports past the cap of 50 — counted, not listed. */
  truncated?: number;
}

export type CohesionSectionResult = ReviewSectionEnvelope & CohesionSectionPayload;

/**
 * `architecture` payload (bd tea-rags-mcp-89k7k.1.4, F3 slice 2): the diff's
 * edges judged by the detector run — findings in the whole-repo report's
 * detector kinds (plus `cycles`), per-family statuses with `splitCandidates`
 * honestly unbuilt until A5/c3v6o lands.
 */
export interface ArchitectureSectionPayload {
  /**
   * Detector findings over the diff's overlay edges, listed under the
   * family-aware cap of 100 (bd tea-rags-mcp-35v4v): every family keeps at
   * least one slot, and each family's cut is counted on its own detector row —
   * never silently dropped. `foundationTerminal`, `preExisting` and the
   * dry-run-verified `remedy` (bd tea-rags-mcp-89k7k.1.19.6) ride these rows
   * (see {@link DiffDetectorFinding}).
   */
  findings: readonly DiffDetectorFinding[];
  /**
   * Per-detector verdict row — the `splitCandidates` family is `built: false`
   * until its substrate ships. Rows carry the family's own `truncated` count
   * and exclusion counters; the per-field semantics live on
   * {@link DiffDetectorStatus} — this envelope does not restate them.
   */
  detectors: readonly DiffDetectorStatus[];
  /**
   * SECTION-level total past the cap of 100 — counted, not listed. The
   * per-family cuts live on the detector rows' `truncated` (bd
   * tea-rags-mcp-35v4v); `findingCount` on a row stays the family's FULL
   * total, so row and section reconcile independently.
   */
  truncated?: number;
  /**
   * What the change does to the repository's violations (bd
   * tea-rags-mcp-89k7k.1.7): the full detector set over the index and over
   * the index with the tree's edges overlaid, compared by stable key.
   * `findings` keeps only the introduced ones plus pre-existing ones carrying
   * a `remedy`; the rest are listed here, compact, without evidence.
   */
  change?: ArchitectureChangeBlock;
}

/** One violation named compactly: its identity family and its reviewer-facing subject. */
export interface ArchitectureChangeSubject {
  family: ArchitectureFindingKeyFamily;
  subject: string;
  /** The violation's impact tier (bd tea-rags-mcp-r8hme.53); absent when not tierable or no co-change history. */
  tier?: ArchitectureViolationImpactTier;
}

/** A persisting violation the diff touches that carries live cascading change. */
export interface ArchitectureTouchedActiveSubject extends ArchitectureChangeSubject {
  tier: "active" | "critical";
}

/** The architecture section's `change` block — see {@link ArchitectureSectionPayload.change}. */
export interface ArchitectureChangeBlock {
  /** Distinct violations the change introduced — listed in `findings`, or in `nonLocal`. */
  introducedCount: number;
  /** Introduced violations no finding carries: effects away from the diff's own edges. */
  nonLocal: readonly ArchitectureChangeSubject[];
  /** Violations the index holds and the overlaid tree no longer does. */
  resolved: readonly ArchitectureChangeSubject[];
  /**
   * Findings collapsed out of `findings`: held before the change, history-driven
   * (silent coupling), or not confirmed as introduced by the full detector run.
   */
  persisting: readonly ArchitectureChangeSubject[];
  /**
   * Persisting violations the diff touches (a changed file sits on a carrying
   * edge, or a finding names it) whose tier is active or critical (bd
   * tea-rags-mcp-r8hme.53): the edit lands on a live cascade, so they are not
   * collapsed into `persisting`.
   */
  touchedActive: readonly ArchitectureTouchedActiveSubject[];
  /** The index (the base of the comparison) lags the tree. */
  indexLag?: { indexedCommit: string; treeCommit: string };
  /** The index lacks commits the merge-base holds, so an introduced violation may already be committed. */
  maybeAlreadyCommitted?: true;
}

export type ArchitectureSectionResult = ReviewSectionEnvelope & ArchitectureSectionPayload;

/**
 * An added edge's dependency-norm verdict (bd tea-rags-mcp-xb669.3): CONFORMS
 * along a direction the indexed ledger holds, MISFIT against its role pair's
 * established direction, NEW_PATTERN for a direction nobody wrote in a pair
 * with no established one, UNJUDGED when no ledger can judge the edge.
 */
export type NormsAddedEdgeVerdictKind = "CONFORMS" | "MISFIT" | "NEW_PATTERN" | "UNJUDGED";

/**
 * The exclusion classes the whole-repo norms report applies before judging an
 * edge. An added edge carries no call data, so a class the review could not
 * evaluate is listed on the row as `exclusionsUnchecked`.
 */
export type NormsEdgeExclusionClass =
  | "inheritance"
  | "uncalled"
  | "frameworkRouted"
  | "constantReference"
  | "displacedRole";

/**
 * Why an added edge is UNJUDGED: an endpoint absent from the indexed
 * production graph (a new file), an untyped or weak (suffix-only) role,
 * endpoints in different language families, or an evaluated exclusion class.
 */
export type NormsUnjudgedReason = "notIndexed" | "untypedRole" | "weakRole" | "crossLanguage" | NormsEdgeExclusionClass;

/** Which endpoint of an added edge carries the weak (suffix-only) role. */
export type NormsWeakSide = "source" | "target" | "both";

/** One added file edge and its verdict. */
export interface NormsAddedEdgeVerdict {
  source: string;
  target: string;
  verdict: NormsAddedEdgeVerdictKind;
  roleSrc?: string;
  roleDst?: string;
  /** Indexed edges roleSrc → roleDst, localities pooled. */
  pairSupport?: number;
  /** The role pair's two-sided sign-test p. */
  pValue?: number;
  /** MISFIT only: the direction the project established for the pair, with its support. */
  expectedPath?: { roleSrc: string; roleDst: string; support: number };
  /** UNJUDGED only. */
  reason?: NormsUnjudgedReason;
  /** `reason: "weakRole"` only: the endpoint whose role is weak, the other is strong. */
  weakSide?: NormsWeakSide;
  /** Judged rows only: exclusion classes not evaluated for this edge. */
  exclusionsUnchecked?: readonly NormsEdgeExclusionClass[];
}

/**
 * `norms` payload (bd tea-rags-mcp-xb669.3): every file edge the change ADDS
 * (absent at the diff base, else in the index) judged against dependency-norm
 * ledgers built over the INDEXED graph — the change's own edges are never
 * their own precedent. Read-time only.
 */
export interface NormsSectionPayload {
  /** MISFIT first, then NEW_PATTERN, CONFORMS, UNJUDGED; capped at 100. */
  addedEdgeVerdicts: readonly NormsAddedEdgeVerdict[];
  /** Every added edge's verdict, counted before the cap. */
  verdictCounts: Record<NormsAddedEdgeVerdictKind, number>;
  /** UNJUDGED edges per reason, counted before the cap; only reasons that occur. */
  unjudgedReasonCounts: Partial<Record<NormsUnjudgedReason, number>>;
  /** Edges the change removed — counted, never judged. */
  removedEdgeCount: number;
  /** Added edges touching a non-production file (tests, tooling) — not judged. */
  nonProductionEdgeCount?: number;
  /** Verdicts past the cap — counted, not listed. */
  truncated?: number;
}

export type NormsSectionResult = ReviewSectionEnvelope & NormsSectionPayload;

/** How the diff touches a doc reference's target: edited in place, or gone from the tree. */
export type DocReferenceChange = "changed" | "removed";

/** One doc section whose indexed reference targets a file or symbol the change edits or removes. */
export interface DocReferencingSectionRow {
  docRelPath: string;
  headingPath: string[];
  startLine: number;
  endLine: number;
  /**
   * The section's stored ordinal among the doc's sections with the same
   * heading path — the `ordinal` `review_docs` rows carry and
   * `acknowledge_doc_sections` takes (bd tea-rags-mcp-lg9o5). Absent when the
   * doc's tree text is not the text the index stored.
   */
  ordinal?: number;
  /** The mention as the doc spells it. */
  mention: string;
  /** The referenced symbol id, or the referenced file for a link. */
  target: string;
  change: DocReferenceChange;
  /** The doc itself is part of the change — it may already be updated; re-read it before editing. */
  docInDiff?: true;
  /**
   * Set when the section cites a directory (`target`) the change adds a file
   * to or deletes one from — its membership changed, not a cited file (bd
   * tea-rags-mcp-bwilt). `"member surface"`: the section cites a type whose
   * member surface the change moved — a member header, the member set — not
   * only a member body (bd tea-rags-mcp-bwilt.2).
   */
  via?: "directory membership" | "member surface";
}

/**
 * Why a reference is broken after the change and was not in the index:
 * `docEdited` — a changed doc now mentions a target that resolves to nothing;
 * `targetRemoved` — an indexed reference whose target the change removes.
 */
export type DocBrokenIntroducedCause = "docEdited" | "targetRemoved";

/** One mention broken after the change that the index did not record as broken. */
export interface DocBrokenIntroducedRow {
  docRelPath: string;
  headingPath: string[];
  startLine: number;
  endLine: number;
  /** The section's ordinal among same-heading sections, as its row was read (see {@link DocReferencingSectionRow.ordinal}). */
  ordinal?: number;
  kind: DocReferenceKind;
  mention: string;
  cause: DocBrokenIntroducedCause;
  /** The removed target (`targetRemoved` only). */
  target?: string;
}

/**
 * `docReferences` payload (bd tea-rags-mcp-kv08a): the markdown doc sections
 * the change makes stale — sections referencing what it edits or removes — and
 * the broken references it introduces, judged against the index's stored doc
 * references. Read-time only; each list capped at 50.
 */
export interface DocReferencesSectionPayload {
  /** Doc sections referencing a changed or removed target; `removed` first. */
  referencing: readonly DocReferencingSectionRow[];
  /** Mentions broken after the change and not broken in the index. */
  brokenIntroduced: readonly DocBrokenIntroducedRow[];
  /**
   * Env variables the change starts reading that no live doc mentions and no
   * env sample declares in the working tree (bd tea-rags-mcp-rgogz).
   */
  undocumentedEnv: readonly UndocumentedEnvVariableRow[];
  counts: {
    /** Referencing rows before the cap. */
    referencing: number;
    /** Broken-introduced rows before the cap. */
    brokenIntroduced: number;
    /** Undocumented env rows before the cap. */
    undocumentedEnv: number;
    /** Indexed symbols whose lines the change edits. */
    changedSymbols: number;
    /** Indexed symbols the change removes (deleted file, or no longer declared in the tree). */
    removedSymbols: number;
    /** Changed markdown files re-extracted from the tree. */
    reextractedDocs: number;
    /** Archive doc sections (plans, specs) left out of both lists (bd tea-rags-mcp-ltqx3). */
    archived: number;
  };
  /** Rows past the caps — counted, not listed. */
  truncated?: number;
}

export type DocReferencesSectionResult = ReviewSectionEnvelope & DocReferencesSectionPayload;

/**
 * What a trigger says about the recipe: `unchecked` — the recipe's
 * `check` literal is absent from the file after the change; `unverifiable` —
 * the recipe declares no `check`. A trigger whose `check` is present is no row.
 */
export type RecipeTriggerKind = "unchecked" | "unverifiable";

/** One trigger of one recipe in one changed file, at the first added line holding it. */
export interface RecipeTriggerRow {
  relativePath: string;
  /** 1-based, in the file after the change. */
  line: number;
  /** The code literal; `regex: <pattern>` for a trigger the recipe declares as a pattern. */
  trigger: string;
  kind: RecipeTriggerKind;
  /** The recipe file. */
  recipe: string;
  /** The recipe's rule in one sentence. */
  what: string;
}

/**
 * `recipeTriggers` payload (bd tea-rags-mcp-hyp8y.1.10): the project recipes
 * the added lines suggest. A match is a hint, never a violation. The
 * section judges the whole change at once, so its rows carry no `collection`.
 */
export interface RecipeTriggersSectionPayload {
  /** By path, then line. */
  rows: readonly RecipeTriggerRow[];
}

export type RecipeTriggersSectionResult = ReviewSectionEnvelope & RecipeTriggersSectionPayload;

/** One recipe the change has to be checked against, whichever of its files called for it. */
export interface RecipeReviewRow {
  /** The recipe file. */
  recipe: string;
  /** What a diff shows when the rule must be checked: one true line is enough. The rule itself is in the recipe file. */
  whenOnReview: readonly string[];
  /** The changed files the recipe governs. */
  fileCount: number;
  /** Their paths, absent when there are more than three. */
  files?: readonly string[];
}

/**
 * `recipeReview` payload (epic bd tea-rags-mcp-hyp8y): the recipes a reviewer
 * must check, picked by area and kind of change alone. Like `recipeTriggers` it
 * judges the whole change at once, so its rows carry no `collection`.
 */
export interface RecipeReviewSectionPayload {
  /** The narrowest area first, then by recipe path. */
  rows: readonly RecipeReviewRow[];
  /** Recipes to check. More than `rows` = the response budget cut the list: the rest is unchecked. */
  total: number;
  /** Recipes that govern a changed file and have no condition for a reviewer, so no row names them. */
  withoutReviewCondition: number;
}

export type RecipeReviewSectionResult = ReviewSectionEnvelope & RecipeReviewSectionPayload;

/** One section's answer: the envelope plus that section's own payload fields. */
export type ReviewSectionResult =
  | NamingSectionResult
  | IncompleteChangeSectionResult
  | CohesionSectionResult
  | ArchitectureSectionResult
  | NormsSectionResult
  | DocReferencesSectionResult
  | RecipeTriggersSectionResult
  | RecipeReviewSectionResult
  | ReviewSectionEnvelope;

/** One sub-collection's share of a whole-project review (bd tea-rags-mcp-bp46g.1). */
export interface ReviewCollectionChangedFiles {
  /** `main` for the parent, the child's declared name otherwise — what `collection` addresses. */
  collection: string;
  /** The changed files this collection owns and judged. */
  changedFiles: number;
}

/** Changed files a collection-addressed review left to the collection that owns them. */
export interface ReviewFilesInOtherCollection {
  collection: string;
  relPaths: string[];
}

/** A broken `.tea-rags/` file (bd tea-rags-mcp-15kmz): non-blocking, but the agent must tell the user. */
export interface ReviewConfigError {
  /** The section that answered without the file. */
  section: ReviewSectionId;
  /** Names the file and what is wrong in it. */
  message: string;
  /** What the review lost, what to tell the user and how to fix the file. */
  hint: string;
}

/** What one read of the change says about itself, beside the sections' answers. */
export interface ReviewChangesReviewBlock {
  /** The working tree the change was read from: `path` beside `project`, else the addressed tree. */
  workTree: string;
  /** The ref the request named (`HEAD` when none). */
  base: string;
  /** The commit the change was read against: `base`'s merge-base with HEAD. */
  mergeBase: string;
  /** Files that differ from what the change was read against, untracked included; with `files`, those of the listed ones. */
  changedFiles: number;
  /** The evidence corpus's lag behind the tree the answer is about; absent when they agree or either is unknown. */
  indexLag?: { indexedCommit: string; treeCommit: string };
  /** Non-fatal observations — an empty diff is one, never a bare `changedFiles: 0`. */
  notices?: string[];
  /** `.tea-rags/` files a requested section could not read; the review stands without them. Absent when all were read. */
  configErrors?: ReviewConfigError[];
  /** Every file a section did not judge, once, with each section's reason; absent when every section judged every file. */
  notJudged?: ReviewNotJudgedFiles[];
  /**
   * A whole-project review of a project with sub-collections (bd
   * tea-rags-mcp-bp46g.1): each changed file was judged against the collection
   * that owns it, one review per collection, merged into `sections` — every
   * merged finding row carries `collection`, the rows of the recipe sections aside.
   * Absent on a project without
   * sub-collections and on a review addressed to one `collection`.
   */
  collections?: ReviewCollectionChangedFiles[];
  /**
   * A review addressed to one `collection` judges only the changed files that
   * collection owns; the rest are named here per owning collection — review
   * them with that `collection`, or omit `collection` to review the whole
   * project. Absent when the addressed collection owns every changed file.
   */
  filesInOtherCollections?: ReviewFilesInOtherCollection[];
  /** Keyed by section id; a section not requested is OMITTED — absence is not not-built. */
  sections: Partial<Record<ReviewSectionId, ReviewSectionResult>>;
}

export interface ReviewChangesResult {
  review: ReviewChangesReviewBlock;
  /** How far the caller's tree is from the index this answer read (bd tea-rags-mcp-xi2r9); absent only when no overlay is wired. */
  workingTree?: WorkingTreeMarker;
}
