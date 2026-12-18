/**
 * Pure parts of the kv08a PPR-expansion recall eval (bd tea-rags-mcp-kv08a.1):
 * the four doc-section edge kinds, held-out link removal, ranking metrics,
 * seeded sampling and the bootstrap CI. I/O lives in `scripts/kv08a-ppr-eval.ts`.
 *
 * Every edge kind is emitted as directed pairs in both directions; the kinds
 * stay separate until `combineDocGraphEdgeKinds` so each can be ablated.
 */
import type { DocEdge } from "./doc-edges-core.js";
import type { DocSection } from "./doc-sections.js";
import type { WeightedEdge } from "./ppr.js";

export type DocGraphEdgeKind = "hierarchy" | "link" | "sharedCode" | "knn";

const both = (a: string, b: string, weight: number): WeightedEdge[] => [
  { from: a, to: b, weight },
  { from: b, to: a, weight },
];

/** GitHub-style heading anchor: lowercase, punctuation dropped, each space → `-`. */
export function headingSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/gu, "-");
}

const pathKey = (headingPath: readonly string[]): string => headingPath.join("\u0000");

function groupByFile(sections: readonly DocSection[]): Map<string, DocSection[]> {
  const byFile = new Map<string, DocSection[]>();
  for (const s of sections) {
    const held = byFile.get(s.relativePath);
    if (held === undefined) byFile.set(s.relativePath, [s]);
    else held.push(s);
  }
  for (const list of byFile.values()) list.sort((a, b) => a.startLine - b.startLine);
  return byFile;
}

/**
 * Same-file structure: each section ↔ its nearest existing ancestor (longest
 * proper headingPath prefix that has a section; the preamble `[]` is the file
 * root), and each section ↔ the next section sharing its parent.
 */
export function buildHierarchyEdges(sections: readonly DocSection[]): WeightedEdge[] {
  const edges: WeightedEdge[] = [];
  for (const list of groupByFile(sections).values()) {
    const byPath = new Map<string, DocSection>();
    for (const s of list) if (!byPath.has(pathKey(s.headingPath))) byPath.set(pathKey(s.headingPath), s);
    const lastChildOf = new Map<string, DocSection>();
    for (const s of list) {
      let parent: DocSection | undefined;
      for (let len = s.headingPath.length - 1; len >= 0 && parent === undefined; len--) {
        const candidate = byPath.get(pathKey(s.headingPath.slice(0, len)));
        if (candidate !== undefined && candidate !== s) parent = candidate;
      }
      if (parent === undefined) continue;
      edges.push(...both(parent.pointId, s.pointId, 1));
      const sibling = lastChildOf.get(parent.pointId);
      if (sibling !== undefined) edges.push(...both(sibling.pointId, s.pointId, 1));
      lastChildOf.set(parent.pointId, s);
    }
  }
  return edges;
}

export interface DocLinkPair {
  source: string;
  target: string;
}

export interface DocLinkGraph {
  /** Unique (source section, target section) doc→doc links. */
  pairs: DocLinkPair[];
  /** The pairs as undirected weight-1 edges. */
  edges: WeightedEdge[];
}

/** The target section of a doc link: anchor slug match against the heading path, else the file's first section. */
function resolveDocLinkSection(byFile: ReadonlyMap<string, DocSection[]>, target: string): DocSection | undefined {
  const hash = target.indexOf("#");
  const path = hash === -1 ? target : target.slice(0, hash);
  const anchor = hash === -1 ? null : target.slice(hash + 1).toLowerCase();
  const list = byFile.get(path);
  if (list === undefined || list.length === 0) return undefined;
  if (anchor !== null) {
    // Deepest heading match first: a heading that is the section's own beats an ancestor's.
    let best: { section: DocSection; depth: number } | undefined;
    for (const s of list) {
      for (let d = s.headingPath.length - 1; d >= 0; d--) {
        if (headingSlug(s.headingPath[d] ?? "") !== anchor) continue;
        if (best === undefined || d > best.depth || (d === best.depth && s.startLine < best.section.startLine)) {
          best = { section: s, depth: d };
        }
        break;
      }
    }
    if (best !== undefined) return best.section;
  }
  return list[0];
}

export function buildDocLinkGraph(sections: readonly DocSection[], docEdges: readonly DocEdge[]): DocLinkGraph {
  const byFile = groupByFile(sections);
  const known = new Set(sections.map((s) => s.pointId));
  const seen = new Set<string>();
  const pairs: DocLinkPair[] = [];
  for (const edge of docEdges) {
    if (edge.kind !== "link" || edge.targetKind !== "doc" || !known.has(edge.sourcePointId)) continue;
    const target = resolveDocLinkSection(byFile, edge.target);
    if (target === undefined || target.pointId === edge.sourcePointId) continue;
    const key = `${edge.sourcePointId}\u0000${target.pointId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({ source: edge.sourcePointId, target: target.pointId });
  }
  const undirected = new Set<string>();
  const edges: WeightedEdge[] = [];
  for (const { source, target } of pairs) {
    const key = source < target ? `${source}\u0000${target}` : `${target}\u0000${source}`;
    if (undirected.has(key)) continue;
    undirected.add(key);
    edges.push(...both(source, target, 1));
  }
  return { pairs, edges };
}

export interface SharedCodeEdgeOptions {
  /** Code targets hit by more sections than this are hubs and contribute nothing. */
  maxDocFrequency: number;
  includeAmbiguous: boolean;
}

/** The code target an edge hits: a symbol id, or a code file / dir path (anchor dropped). */
function codeTargetKey(edge: DocEdge): string | null {
  if (edge.kind === "symbol") return `sym:${edge.target}`;
  if (edge.targetKind === "file" || edge.targetKind === "dir") {
    const hash = edge.target.indexOf("#");
    return `${edge.targetKind}:${hash === -1 ? edge.target : edge.target.slice(0, hash)}`;
  }
  return null;
}

/**
 * Two sections hitting the same code target ↔ an association edge. A target
 * hit by `df` sections adds `1/(df-1)` per pair, so each target gives a section
 * a total weight of 1 however many co-citers it has; weights over shared
 * targets add up.
 */
export function buildSharedCodeEdges(docEdges: readonly DocEdge[], opts: SharedCodeEdgeOptions): WeightedEdge[] {
  const sectionsByTarget = new Map<string, Set<string>>();
  for (const edge of docEdges) {
    if (!opts.includeAmbiguous && edge.resolution === "ambiguous") continue;
    const key = codeTargetKey(edge);
    if (key === null) continue;
    const held = sectionsByTarget.get(key);
    if (held === undefined) sectionsByTarget.set(key, new Set([edge.sourcePointId]));
    else held.add(edge.sourcePointId);
  }
  const weights = new Map<string, number>();
  for (const members of sectionsByTarget.values()) {
    const df = members.size;
    if (df < 2 || df > opts.maxDocFrequency) continue;
    const ids = [...members].sort();
    const w = 1 / (df - 1);
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const key = `${ids[i]}\u0000${ids[j]}`;
        weights.set(key, (weights.get(key) ?? 0) + w);
      }
    }
  }
  const edges: WeightedEdge[] = [];
  for (const [key, w] of weights) {
    const [a = "", b = ""] = key.split("\u0000");
    edges.push(...both(a, b, w));
  }
  return edges;
}

export function normaliseVector(vector: readonly number[]): Float32Array {
  let norm = 0;
  for (const v of vector) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  return Float32Array.from(vector, (v) => v / norm);
}

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** Cosine of `query` against every row; rows and query must be unit-normalised. */
export function cosineRow(query: Float32Array, rows: readonly Float32Array[]): Float64Array {
  const out = new Float64Array(rows.length);
  for (let i = 0; i < rows.length; i++) out[i] = dot(query, rows[i]);
  return out;
}

export interface KnnEdgeOptions {
  k: number;
  threshold: number;
}

/** Each node's top-k cosine neighbours at or above `threshold`, symmetrised, weight = cosine. */
export function buildKnnEdges(
  ids: readonly string[],
  vectors: readonly (readonly number[] | Float32Array)[],
  opts: KnnEdgeOptions,
): WeightedEdge[] {
  const rows = vectors.map((v) => (v instanceof Float32Array ? v : normaliseVector(v)));
  const pairs = new Map<string, number>();
  for (let i = 0; i < rows.length; i++) {
    const top: { j: number; cos: number }[] = [];
    for (let j = 0; j < rows.length; j++) {
      if (j === i) continue;
      const cos = dot(rows[i], rows[j]);
      if (cos < opts.threshold) continue;
      if (top.length < opts.k) {
        top.push({ j, cos });
        top.sort((a, b) => b.cos - a.cos);
      } else if (cos > (top[top.length - 1]?.cos ?? -Infinity)) {
        top[top.length - 1] = { j, cos };
        top.sort((a, b) => b.cos - a.cos);
      }
    }
    for (const { j, cos } of top) {
      const key = i < j ? `${i}\u0000${j}` : `${j}\u0000${i}`;
      pairs.set(key, cos);
    }
  }
  const edges: WeightedEdge[] = [];
  for (const [key, cos] of pairs) {
    const [i = 0, j = 0] = key.split("\u0000").map(Number);
    edges.push(...both(ids[i] ?? "", ids[j] ?? "", Math.min(1, cos)));
  }
  return edges;
}

/**
 * Merge the edge kinds: within each kind a source's out-weights are normalised
 * to sum to that kind's weight, so a dense kind cannot drown a sparse one. A
 * kind with weight 0 (or absent) is dropped — that is the ablation switch.
 */
export function combineDocGraphEdgeKinds(
  kinds: Partial<Record<DocGraphEdgeKind, readonly WeightedEdge[]>>,
  kindWeights: Partial<Record<DocGraphEdgeKind, number>>,
): WeightedEdge[] {
  const out: WeightedEdge[] = [];
  for (const [kind, edges] of Object.entries(kinds) as [DocGraphEdgeKind, readonly WeightedEdge[]][]) {
    const kindWeight = kindWeights[kind] ?? 0;
    if (kindWeight <= 0) continue;
    const outSum = new Map<string, number>();
    for (const e of edges) outSum.set(e.from, (outSum.get(e.from) ?? 0) + e.weight);
    for (const e of edges) {
      const total = outSum.get(e.from) ?? 0;
      if (total > 0 && e.weight > 0) out.push({ from: e.from, to: e.to, weight: (kindWeight * e.weight) / total });
    }
  }
  return out;
}

/** Link edges minus every edge between `source` and any of `heldOutTargets`, either direction. */
export function dropHeldOutLinkEdges(
  linkEdges: readonly WeightedEdge[],
  source: string,
  heldOutTargets: ReadonlySet<string>,
): WeightedEdge[] {
  return linkEdges.filter(
    (e) => !((e.from === source && heldOutTargets.has(e.to)) || (e.to === source && heldOutTargets.has(e.from))),
  );
}

/**
 * 1-based rank of `target` among `ids` minus `exclude`, ordered by `primary`
 * desc then `secondary` desc then id. `null` when the target is excluded or absent.
 */
export function rankOfTarget(
  ids: readonly string[],
  primary: ReadonlyMap<string, number>,
  secondary: ReadonlyMap<string, number>,
  target: string,
  exclude: ReadonlySet<string>,
): number | null {
  if (exclude.has(target) || !ids.includes(target)) return null;
  const tp = primary.get(target) ?? 0;
  const ts = secondary.get(target) ?? 0;
  let rank = 1;
  for (const id of ids) {
    if (id === target || exclude.has(id)) continue;
    const p = primary.get(id) ?? 0;
    if (p > tp) rank++;
    else if (p === tp) {
      const s = secondary.get(id) ?? 0;
      if (s > ts || (s === ts && id < target)) rank++;
    }
  }
  return rank;
}

/** Every non-excluded id's 1-based rank, same order as `rankOfTarget`. */
export function rankAll(
  ids: readonly string[],
  primary: ReadonlyMap<string, number>,
  secondary: ReadonlyMap<string, number>,
  exclude: ReadonlySet<string>,
): Map<string, number> {
  const kept = ids.filter((id) => !exclude.has(id));
  kept.sort(
    (a, b) =>
      (primary.get(b) ?? 0) - (primary.get(a) ?? 0) ||
      (secondary.get(b) ?? 0) - (secondary.get(a) ?? 0) ||
      (a < b ? -1 : a > b ? 1 : 0),
  );
  return new Map(kept.map((id, i) => [id, i + 1]));
}

export interface RetrievalMetrics {
  recallAt5: number;
  recallAt10: number;
  reciprocalRank: number;
}

export function retrievalMetrics(rank: number | null): RetrievalMetrics {
  if (rank === null) return { recallAt5: 0, recallAt10: 0, reciprocalRank: 0 };
  return { recallAt5: rank <= 5 ? 1 : 0, recallAt10: rank <= 10 ? 1 : 0, reciprocalRank: 1 / rank };
}

/** mulberry32 — small, seedable, good enough for sampling and bootstrap. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seeded partial Fisher-Yates: `min(n, items.length)` distinct items. */
export function seededSample<T>(items: readonly T[], n: number, seed: number): T[] {
  const pool = [...items];
  const rand = seededRandom(seed);
  const take = Math.min(n, pool.length);
  for (let i = 0; i < take; i++) {
    const j = i + Math.floor(rand() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, take);
}

export interface MeanConfidenceInterval {
  mean: number;
  lo: number;
  hi: number;
}

/** Percentile bootstrap (2.5 / 97.5) of the mean. */
export function bootstrapMeanCI(values: readonly number[], resamples: number, seed: number): MeanConfidenceInterval {
  const n = values.length;
  if (n === 0) return { mean: 0, lo: 0, hi: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const rand = seededRandom(seed);
  const means = new Float64Array(resamples);
  for (let r = 0; r < resamples; r++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += values[Math.floor(rand() * n)] ?? 0;
    means[r] = s / n;
  }
  means.sort();
  const at = (q: number): number => means[Math.min(resamples - 1, Math.max(0, Math.floor(q * resamples)))] ?? mean;
  return { mean, lo: at(0.025), hi: at(0.975) };
}
