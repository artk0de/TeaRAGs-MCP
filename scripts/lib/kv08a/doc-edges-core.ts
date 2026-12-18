/**
 * Pure parts of the kv08a.1 doc→code edge spike (bd tea-rags-mcp-kv08a.1): the
 * yield summary, the labelled-sample score and the gate rescore. Mention
 * extraction, resolution and the acceptance gates live in the production module
 * `src/core/domains/trajectory/codegraph/doc-references/` and are re-exported
 * here, so the spike scripts and the indexer share one implementation. No I/O
 * here — the script (`scripts/kv08a-doc-edges.ts`) feeds it.
 */
import type { DocReferenceResolution } from "../../../src/core/contracts/types/codegraph-storage.js";
import {
  acceptDocReference as acceptGateInput,
  extractSymbolMentions,
  type DocReferenceContext,
  type DocReferenceVerdict,
  type LinkTargetKind,
  type SymbolMentionIndex,
  type SymbolMentionShape,
} from "../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

export {
  createRepoFileSet,
  docLocalityRoot,
  extractLinkMentions,
  extractSymbolMentions,
  resolveLinkTarget,
  stripBreadcrumb,
  SymbolMentionIndex,
  type DocReferenceContext,
  type DocReferenceVerdict,
  type LinkMention,
  type LinkMentionForm,
  type LinkResolution,
  type LinkTargetKind,
  type LinkTargetMatch,
  type RepoFileSet,
  type SymbolMention,
  type SymbolMentionContext,
  type SymbolMentionResolution,
  type SymbolMentionShape,
} from "../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

/** Genre proxy: the doc's first two directories (`(root)` for a top-level file). */
export function genreOf(relativePath: string): string {
  const dirs = relativePath.split("/").slice(0, -1);
  return dirs.length === 0 ? "(root)" : dirs.slice(0, 2).join("/");
}

// ---------------------------------------------------------------------------
// Symbol resolution
// ---------------------------------------------------------------------------

export interface CodegraphSymbolRow {
  symbolId: string;
  shortName: string;
  relPath: string;
  startLine: number;
  endLine: number;
}

export type SymbolEdgeResolution = DocReferenceResolution;

// ---------------------------------------------------------------------------
// Edges, yield, funnel
// ---------------------------------------------------------------------------

export type DocEdgeKind = "link" | "symbol";

export interface DocEdge {
  kind: DocEdgeKind;
  sourcePointId: string;
  sourcePath: string;
  sourceHeading: string;
  mention: string;
  targetKind: LinkTargetKind | "symbol";
  target: string;
  candidates: number;
  resolution: SymbolEdgeResolution;
  [extra: string]: unknown;
}

/** Per edge kind: how many mentions reached each outcome. */
export type DocEdgeFunnel = Record<string, Record<string, number>>;

export function bumpFunnel(funnel: DocEdgeFunnel, kind: string, outcome: string): void {
  const row = (funnel[kind] ??= { mentions: 0 });
  row.mentions = (row.mentions ?? 0) + 1;
  row[outcome] = (row[outcome] ?? 0) + 1;
}

export interface DocYieldCell {
  files: number;
  sections: number;
  filesPct: number;
  sectionsPct: number;
}

export interface DocGenreYield {
  files: number;
  filesWithEdge: number;
  filesWithCodeEdge: number;
  sections: number;
  sectionsWithEdge: number;
  sectionsWithCodeEdge: number;
}

export interface DocEdgeYieldReport {
  totals: { files: number; sections: number };
  /** ≥1 edge of any kind (doc→doc links included). */
  any: DocYieldCell;
  /** ≥1 doc→CODE edge: a symbol edge or a link to a non-doc file / directory. */
  code: DocYieldCell;
  byKind: Record<string, DocYieldCell>;
  byGenre: Record<string, DocGenreYield>;
  funnel: DocEdgeFunnel;
}

const isCodeEdge = (edge: DocEdge): boolean => edge.kind === "symbol" || edge.targetKind !== "doc";

export function summarizeDocEdgeYield(
  sections: readonly { pointId: string; relativePath: string }[],
  edges: readonly DocEdge[],
  funnel: DocEdgeFunnel,
): DocEdgeYieldReport {
  const files = new Set(sections.map((s) => s.relativePath));
  const cell = (pick: (edge: DocEdge) => boolean): DocYieldCell => {
    const hitSections = new Set<string>();
    const hitFiles = new Set<string>();
    for (const edge of edges) {
      if (!pick(edge)) continue;
      hitSections.add(edge.sourcePointId);
      hitFiles.add(edge.sourcePath);
    }
    return {
      files: hitFiles.size,
      sections: hitSections.size,
      filesPct: files.size === 0 ? 0 : hitFiles.size / files.size,
      sectionsPct: sections.length === 0 ? 0 : hitSections.size / sections.length,
    };
  };
  const byKind: Record<string, DocYieldCell> = {};
  for (const kind of new Set(edges.map((e) => e.kind))) byKind[kind] = cell((e) => e.kind === kind);

  const sectionsWithEdge = new Set(edges.map((e) => e.sourcePointId));
  const sectionsWithCode = new Set(edges.filter(isCodeEdge).map((e) => e.sourcePointId));
  const filesWithEdge = new Set(edges.map((e) => e.sourcePath));
  const filesWithCode = new Set(edges.filter(isCodeEdge).map((e) => e.sourcePath));
  const byGenre: Record<string, DocGenreYield> = {};
  const seenFiles = new Set<string>();
  for (const section of sections) {
    const genre = (byGenre[genreOf(section.relativePath)] ??= {
      files: 0,
      filesWithEdge: 0,
      filesWithCodeEdge: 0,
      sections: 0,
      sectionsWithEdge: 0,
      sectionsWithCodeEdge: 0,
    });
    genre.sections++;
    if (sectionsWithEdge.has(section.pointId)) genre.sectionsWithEdge++;
    if (sectionsWithCode.has(section.pointId)) genre.sectionsWithCodeEdge++;
    if (seenFiles.has(section.relativePath)) continue;
    seenFiles.add(section.relativePath);
    genre.files++;
    if (filesWithEdge.has(section.relativePath)) genre.filesWithEdge++;
    if (filesWithCode.has(section.relativePath)) genre.filesWithCodeEdge++;
  }
  return {
    totals: { files: files.size, sections: sections.length },
    any: cell(() => true),
    code: cell(isCodeEdge),
    byKind,
    byGenre,
    funnel,
  };
}

/** Sampling stratum: edge kind × resolution. */
export const docEdgeStratum = (edge: Pick<DocEdge, "kind" | "resolution">): string => `${edge.kind}|${edge.resolution}`;

// ---------------------------------------------------------------------------
// Score
// ---------------------------------------------------------------------------

export type DocEdgeLabel = "correct" | "wrong" | "unsure";

export interface LabelledDocEdgeRow {
  stratum: string;
  kind: string;
  resolution: string;
  label: DocEdgeLabel | null;
}

export interface DocEdgePrecisionCell {
  n: number;
  correct: number;
  wrong: number;
  unsure: number;
  /** correct / (correct + wrong). */
  precision: number;
  /** [unsure counted wrong, unsure counted correct]. */
  unsureInterval: [number, number];
}

export interface DocEdgeScore {
  labelled: number;
  overall: DocEdgePrecisionCell;
  byKind: Record<string, DocEdgePrecisionCell>;
  byStratum: Record<string, DocEdgePrecisionCell>;
  /** Precision re-weighted to the pool's stratum shares; null without a pool. */
  weighted: { precision: number; poolCoverage: number; byKind: Record<string, number> } | null;
}

export interface DocEdgePool {
  total: number;
  byStratum: Record<string, number>;
}

function precisionCell(rows: readonly LabelledDocEdgeRow[]): DocEdgePrecisionCell {
  const correct = rows.filter((r) => r.label === "correct").length;
  const wrong = rows.filter((r) => r.label === "wrong").length;
  const unsure = rows.filter((r) => r.label === "unsure").length;
  const n = correct + wrong + unsure;
  const ratio = (a: number, b: number): number => (b === 0 ? 0 : a / b);
  return {
    n,
    correct,
    wrong,
    unsure,
    precision: ratio(correct, correct + wrong),
    unsureInterval: [ratio(correct, n), ratio(correct + unsure, n)],
  };
}

function cellsBy(
  rows: readonly LabelledDocEdgeRow[],
  keyOf: (row: LabelledDocEdgeRow) => string,
): Record<string, DocEdgePrecisionCell> {
  const groups = new Map<string, LabelledDocEdgeRow[]>();
  for (const row of rows) groups.set(keyOf(row), [...(groups.get(keyOf(row)) ?? []), row]);
  return Object.fromEntries([...groups].sort(([a], [b]) => a.localeCompare(b)).map(([k, g]) => [k, precisionCell(g)]));
}

export function scoreLabelledDocEdges(rows: readonly LabelledDocEdgeRow[], pool?: DocEdgePool): DocEdgeScore {
  const labelled = rows.filter((r) => r.label !== null && r.label !== undefined);
  const byStratum = cellsBy(labelled, (r) => r.stratum);
  let weighted: DocEdgeScore["weighted"] = null;
  if (pool !== undefined) {
    const sum = (pick: (stratum: string) => boolean): { value: number; mass: number } => {
      let value = 0;
      let mass = 0;
      for (const [stratum, size] of Object.entries(pool.byStratum)) {
        const c = byStratum[stratum];
        if (!pick(stratum) || c === undefined || c.correct + c.wrong === 0) continue;
        value += size * c.precision;
        mass += size;
      }
      return { value: mass === 0 ? 0 : value / mass, mass };
    };
    const all = sum(() => true);
    const kinds = new Set(Object.keys(pool.byStratum).map((s) => s.split("|")[0] ?? ""));
    weighted = {
      precision: all.value,
      poolCoverage: pool.total === 0 ? 0 : all.mass / pool.total,
      byKind: Object.fromEntries([...kinds].map((k) => [k, sum((s) => s.startsWith(`${k}|`)).value])),
    };
  }
  return {
    labelled: labelled.length,
    overall: precisionCell(labelled),
    byKind: cellsBy(labelled, (r) => r.kind),
    byStratum,
    weighted,
  };
}

// ---------------------------------------------------------------------------
// Acceptance gates (bd tea-rags-mcp-kv08a)
// ---------------------------------------------------------------------------

const MENTION_SHAPES = new Set<unknown>(["qualified", "member", "camel", "lowerCamel", "snake", "dotted-tail"]);
const isMentionShape = (value: unknown): value is SymbolMentionShape => MENTION_SHAPES.has(value);

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/**
 * The production gates (`acceptDocReference` in `doc-references/acceptance.ts`,
 * whose JSDoc lists every rule) applied to a spike edge record. A spike record
 * carries the candidate count but not every candidate path, so the ambiguous
 * locality gates judge the chosen candidate alone, as GATES.md describes; a
 * record re-resolved by {@link reresolveSymbolEdge} carries `candidatePaths`
 * and is judged as production judges it. A record marked `unresolved` (its
 * mention no longer resolves) is dropped by `symbol:unresolved`.
 */
export function acceptDocReference(edge: DocEdge, context: DocReferenceContext): DocReferenceVerdict {
  if (edge.unresolved === true) return { accepted: false, rule: `${edge.kind}:unresolved` };
  return acceptGateInput(
    {
      kind: edge.kind,
      sourcePath: edge.sourcePath,
      mention: edge.mention,
      targetKind: edge.targetKind,
      target: edge.target,
      targetPath: typeof edge.targetPath === "string" ? edge.targetPath : undefined,
      resolution: edge.resolution,
      shape: isMentionShape(edge.shape) ? edge.shape : undefined,
      matchedPart: edge.matchedPart === "owner" || edge.matchedPart === "full" ? edge.matchedPart : undefined,
      ...(isStringList(edge.candidatePaths) ? { candidatePaths: edge.candidatePaths } : {}),
    },
    context,
  );
}

export type DocEdgeReresolutionOutcome = "same" | "reclassified" | "retargeted" | "unresolved" | "no-section";

/**
 * A spike symbol edge resolved again, by the production resolver, against
 * `symbols` — the mention re-read from the section text so its shape and
 * normalised name are the extractor's. `edge: null` when the mention no longer
 * resolves; the record unchanged (`no-section`) when the section text or the
 * mention in it is missing. Link edges pass through untouched.
 */
export function reresolveSymbolEdge(
  edge: DocEdge,
  sectionText: string | undefined,
  symbols: SymbolMentionIndex,
): { outcome: DocEdgeReresolutionOutcome; edge: DocEdge | null } {
  if (edge.kind !== "symbol") return { outcome: "same", edge };
  const mention =
    sectionText === undefined ? undefined : extractSymbolMentions(sectionText).find((m) => m.raw === edge.mention);
  if (mention === undefined) return { outcome: "no-section", edge };
  const verdict = symbols.resolve(mention.mention, mention.shape, edge.sourcePath);
  if (verdict === null) return { outcome: "unresolved", edge: null };
  // A symbol id is unique per file only: the same id in another file is another target.
  const retargeted = verdict.target !== edge.target || verdict.targetPath !== edge.targetPath;
  const outcome: DocEdgeReresolutionOutcome = retargeted
    ? "retargeted"
    : verdict.resolution !== edge.resolution
      ? "reclassified"
      : "same";
  return {
    outcome,
    edge: {
      ...edge,
      shape: mention.shape,
      target: verdict.target,
      targetPath: verdict.targetPath,
      targetLine: verdict.targetLine,
      candidates: verdict.candidates,
      resolution: verdict.resolution,
      matchedPart: verdict.matchedPart,
      candidatePaths: verdict.candidatePaths,
    },
  };
}

// ---------------------------------------------------------------------------
// Rescore: the gates applied to a labelled sample and to the full edge pool
// ---------------------------------------------------------------------------

export interface DocReferenceRuleTally {
  accepted: boolean;
  /** Doc→code edges of the full pool the rule decided. */
  pool: number;
  correct: number;
  wrong: number;
  unsure: number;
}

export interface DocReferenceRescoreInput {
  labelled: readonly { edge: DocEdge; label: DocEdgeLabel | null }[];
  edges: readonly DocEdge[];
  /** Doc sections per genre (`genreOf`) — the yield denominator. */
  sections: Record<string, number>;
  context: DocReferenceContext;
}

export interface DocReferenceGenreYield {
  sections: number;
  /** Sections with ≥1 doc→code edge before / after the gates. */
  before: number;
  after: number;
}

export interface DocReferenceRescore {
  byRule: Record<string, DocReferenceRuleTally>;
  /** Labelled doc→code rows, split by the gates' verdict. */
  labelled: { kept: DocEdgePrecisionCell; dropped: DocEdgePrecisionCell };
  keptByStratum: Record<string, DocEdgePrecisionCell>;
  droppedByStratum: Record<string, DocEdgePrecisionCell>;
  pool: { codeBefore: number; codeKept: number; keptByStratum: Record<string, number> };
  /**
   * Kept precision re-weighted to the KEPT pool's stratum shares, the unsure
   * rows as an interval; coverage = share of the kept pool whose stratum has
   * kept labelled rows.
   */
  weighted: { precision: number; unsureInterval: [number, number]; coverage: number };
  yield: {
    sectionsBefore: number;
    sectionsAfter: number;
    filesBefore: number;
    filesAfter: number;
    byGenre: Record<string, DocReferenceGenreYield>;
  };
}

export function summarizeDocReferenceRescore(input: DocReferenceRescoreInput): DocReferenceRescore {
  const byRule: Record<string, DocReferenceRuleTally> = {};
  const tally = (verdict: DocReferenceVerdict): DocReferenceRuleTally =>
    (byRule[verdict.rule] ??= { accepted: verdict.accepted, pool: 0, correct: 0, wrong: 0, unsure: 0 });

  const keptPool: Record<string, number> = {};
  const before = { sections: new Set<string>(), files: new Set<string>() };
  const after = { sections: new Set<string>(), files: new Set<string>() };
  const genreSections: Record<string, { before: Set<string>; after: Set<string> }> = {};
  let codeBefore = 0;
  let codeKept = 0;
  for (const edge of input.edges) {
    if (!isCodeEdge(edge)) continue;
    codeBefore++;
    const verdict = acceptDocReference(edge, input.context);
    tally(verdict).pool++;
    const genre = (genreSections[genreOf(edge.sourcePath)] ??= { before: new Set(), after: new Set() });
    before.sections.add(edge.sourcePointId);
    before.files.add(edge.sourcePath);
    genre.before.add(edge.sourcePointId);
    if (!verdict.accepted) continue;
    codeKept++;
    keptPool[docEdgeStratum(edge)] = (keptPool[docEdgeStratum(edge)] ?? 0) + 1;
    after.sections.add(edge.sourcePointId);
    after.files.add(edge.sourcePath);
    genre.after.add(edge.sourcePointId);
  }

  const kept: LabelledDocEdgeRow[] = [];
  const dropped: LabelledDocEdgeRow[] = [];
  for (const { edge, label } of input.labelled) {
    if (label === null || !isCodeEdge(edge)) continue;
    const verdict = acceptDocReference(edge, input.context);
    tally(verdict)[label]++;
    const row: LabelledDocEdgeRow = {
      stratum: docEdgeStratum(edge),
      kind: edge.kind,
      resolution: edge.resolution,
      label,
    };
    (verdict.accepted ? kept : dropped).push(row);
  }
  const keptByStratum = cellsBy(kept, (r) => r.stratum);

  let value = 0;
  let decided = 0;
  let low = 0;
  let high = 0;
  let covered = 0;
  for (const [stratum, size] of Object.entries(keptPool)) {
    const cell = keptByStratum[stratum];
    if (cell === undefined || cell.n === 0) continue;
    covered += size;
    low += size * cell.unsureInterval[0];
    high += size * cell.unsureInterval[1];
    if (cell.correct + cell.wrong === 0) continue;
    value += size * cell.precision;
    decided += size;
  }

  const byGenre: Record<string, DocReferenceGenreYield> = {};
  for (const [genre, sections] of Object.entries(input.sections)) {
    byGenre[genre] = {
      sections,
      before: genreSections[genre]?.before.size ?? 0,
      after: genreSections[genre]?.after.size ?? 0,
    };
  }
  return {
    byRule,
    labelled: { kept: precisionCell(kept), dropped: precisionCell(dropped) },
    keptByStratum,
    droppedByStratum: cellsBy(dropped, (r) => r.stratum),
    pool: { codeBefore, codeKept, keptByStratum: keptPool },
    weighted: {
      precision: decided === 0 ? 0 : value / decided,
      unsureInterval: covered === 0 ? [0, 0] : [low / covered, high / covered],
      coverage: codeKept === 0 ? 0 : covered / codeKept,
    },
    yield: {
      sectionsBefore: before.sections.size,
      sectionsAfter: after.sections.size,
      filesBefore: before.files.size,
      filesAfter: after.files.size,
      byGenre,
    },
  };
}
