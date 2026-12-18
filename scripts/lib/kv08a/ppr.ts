/**
 * Personalized PageRank for the kv08a associative-retrieval spike
 * (bd tea-rags-mcp-kv08a.1): a graph over doc sections ranked by PPR seeded
 * from vector hits.
 *
 * The iteration shape follows the production weighted PageRank
 * (`src/core/primitives/graph/page-rank.ts`: per-source out-weight
 * normalisation, dangling-mass redistribution, L1 convergence) with one
 * change: both the teleport term and the dangling mass go to the normalised
 * SEED vector instead of uniformly over N. With empty seeds the seed vector is
 * uniform and the result equals plain PageRank.
 *
 * Standalone and pure on purpose — the production change is a later phase.
 */

export interface WeightedEdge {
  from: string;
  to: string;
  weight: number;
}

export interface PprOptions {
  /** Probability of following an edge (vs teleporting to the seeds). Default 0.85. */
  damping?: number;
  /** L1 change between iterations below which the run counts as converged. Default 1e-6. */
  tolerance?: number;
  /** Iteration cap. Default 50. */
  maxIterations?: number;
}

export interface PprResult {
  /** One score per node in `nodes`; scores sum to 1. */
  scores: Map<string, number>;
  iterations: number;
  converged: boolean;
}

const DEFAULT_DAMPING = 0.85;
const DEFAULT_TOLERANCE = 1e-6;
const DEFAULT_MAX_ITERATIONS = 50;

/**
 * Rank `nodes` by Personalized PageRank.
 *
 * - Edge weights are normalised per source (out-weight sum). Edges with an
 *   unknown endpoint or a non-positive / non-finite weight are ignored. For an
 *   undirected graph pass both directions.
 * - Teleport and dangling mass both go to the normalised seed vector.
 * - Seeds naming unknown nodes, and non-positive / non-finite seed weights,
 *   are ignored. If no usable seed remains (empty or all-zero), the seed
 *   vector falls back to uniform and the result is plain PageRank.
 */
export function personalizedPageRank(
  nodes: readonly string[],
  edges: readonly WeightedEdge[],
  seeds: ReadonlyMap<string, number>,
  opts: PprOptions = {},
): PprResult {
  const damping = opts.damping ?? DEFAULT_DAMPING;
  const tolerance = opts.tolerance ?? DEFAULT_TOLERANCE;
  const maxIterations = opts.maxIterations ?? DEFAULT_MAX_ITERATIONS;

  const index = new Map<string, number>();
  const ids: string[] = [];
  for (const node of nodes) {
    if (index.has(node)) continue;
    index.set(node, ids.length);
    ids.push(node);
  }
  const n = ids.length;
  if (n === 0) return { scores: new Map(), iterations: 0, converged: true };

  // In-edges as index-aligned arrays per target; out-weight per source.
  const inSources: number[][] = Array.from({ length: n }, () => []);
  const inWeights: number[][] = Array.from({ length: n }, () => []);
  const outWeight = new Float64Array(n);
  for (const { from, to, weight } of edges) {
    const s = index.get(from);
    const t = index.get(to);
    if (s === undefined || t === undefined || !Number.isFinite(weight) || weight <= 0) continue;
    inSources[t].push(s);
    inWeights[t].push(weight);
    outWeight[s] += weight;
  }

  const seedVector = normalisedSeedVector(index, n, seeds);

  let current = Float64Array.from(seedVector);
  for (let iter = 1; iter <= maxIterations; iter++) {
    let danglingMass = 0;
    for (let i = 0; i < n; i++) if (outWeight[i] === 0) danglingMass += current[i];
    // Teleport (1-d) and dangling redistribution (d * danglingMass) share the
    // seed vector as their destination distribution.
    const restart = 1 - damping + damping * danglingMass;

    const next = new Float64Array(n);
    let delta = 0;
    for (let v = 0; v < n; v++) {
      let incoming = 0;
      const sources = inSources[v];
      const weights = inWeights[v];
      for (let k = 0; k < sources.length; k++) {
        const s = sources[k];
        incoming += (current[s] * weights[k]) / outWeight[s];
      }
      const rank = restart * seedVector[v] + damping * incoming;
      next[v] = rank;
      delta += Math.abs(rank - current[v]);
    }

    current = next;
    if (delta < tolerance) return { scores: toScores(ids, current), iterations: iter, converged: true };
  }
  return { scores: toScores(ids, current), iterations: maxIterations, converged: false };
}

function normalisedSeedVector(
  index: ReadonlyMap<string, number>,
  n: number,
  seeds: ReadonlyMap<string, number>,
): Float64Array {
  const vector = new Float64Array(n);
  let total = 0;
  for (const [node, weight] of seeds) {
    const i = index.get(node);
    if (i === undefined || !Number.isFinite(weight) || weight <= 0) continue;
    vector[i] += weight;
    total += weight;
  }
  if (total === 0) return vector.fill(1 / n);
  for (let i = 0; i < n; i++) vector[i] /= total;
  return vector;
}

function toScores(ids: readonly string[], values: Float64Array): Map<string, number> {
  const scores = new Map<string, number>();
  for (let i = 0; i < ids.length; i++) scores.set(ids[i], values[i]);
  return scores;
}
