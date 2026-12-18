#!/usr/bin/env tsx
/**
 * PPR-expansion recall eval (bd tea-rags-mcp-kv08a.1): does Personalized
 * PageRank over a doc-section graph, seeded from vector hits, recover a
 * held-out doc→doc link target better than the vector baseline?
 *
 * Offline and read-only. Sections: `readDocSections` (index payload). Vectors:
 * `QdrantManager#retrieveDenseVectors` on the project's own collection (read
 * only). Edges: the `kv08a-doc-edges.ts extract` JSONL. Nothing is written to
 * Qdrant or DuckDB.
 *
 * Graph (kinds kept apart, see `combineDocGraphEdgeKinds`): hierarchy,
 * doc→doc link, shared code target, kNN over stored vectors (exact cosine in
 * memory).
 *
 * Eval: per sampled doc link S→T, drop every link edge between S and T's file;
 * query = S's STORED vector (no live embedding — see `queryVector` in the
 * summary); baseline = cosine rank over all sections minus S; PPR seeds =
 * baseline top-k weighted by cosine; PPR rank ties broken by cosine.
 *
 * Usage:
 *   npx tsx scripts/kv08a-ppr-eval.ts --project tea-rags [--edges <edges.jsonl>] [--out-dir <dir>]
 *     [--n 300] [--seed 1] [--seeds 10] [--knn-k 5] [--knn-threshold 0.8] [--max-df 50] [--tag <suffix>]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";

import { QdrantManager } from "../src/core/adapters/qdrant/client.js";
import { resolveQdrantUrl } from "../src/core/api/public/index.js";
import type { DocEdge } from "./lib/kv08a/doc-edges-core.js";
import { lookupDocProject, readDocSections, type DocSection } from "./lib/kv08a/doc-sections.js";
import {
  bootstrapMeanCI,
  buildDocLinkGraph,
  buildHierarchyEdges,
  buildKnnEdges,
  buildSharedCodeEdges,
  combineDocGraphEdgeKinds,
  cosineRow,
  dropHeldOutLinkEdges,
  normaliseVector,
  rankAll,
  retrievalMetrics,
  seededSample,
  type DocGraphEdgeKind,
  type MeanConfidenceInterval,
  type RetrievalMetrics,
} from "./lib/kv08a/ppr-eval-core.js";
import { personalizedPageRank, type WeightedEdge } from "./lib/kv08a/ppr.js";

const SPIKE_DIR = "research/kv08a-spike-2026-12-18";

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index === -1 ? undefined : process.argv[index + 1];
}
const num = (flag: string, fallback: number): number => Number(argValue(flag) ?? fallback);

const CONFIGS: Record<string, Partial<Record<DocGraphEdgeKind, number>>> = {
  all: { hierarchy: 1, link: 1, sharedCode: 1, knn: 1 },
  noKnn: { hierarchy: 1, link: 1, sharedCode: 1 },
  noHierarchy: { link: 1, sharedCode: 1, knn: 1 },
  noSharedCode: { hierarchy: 1, link: 1, knn: 1 },
  // The held-out edge's own kind: how much of the gain is the rest of the link graph.
  noLink: { hierarchy: 1, sharedCode: 1, knn: 1 },
};
const DAMPINGS = [0.85, 0.5];

async function readSectionVectors(
  collectionName: string,
  sections: readonly DocSection[],
): Promise<Map<string, number[]>> {
  const qdrant = await resolveQdrantUrl();
  try {
    const manager = new QdrantManager(qdrant.url);
    const out = new Map<string, number[]>();
    const BATCH = 256;
    for (let i = 0; i < sections.length; i += BATCH) {
      const ids = sections.slice(i, i + BATCH).map((s) => s.pointId);
      for (const point of await manager.retrieveDenseVectors(collectionName, ids, [])) {
        if (Array.isArray(point.vector) && point.vector.length > 0) out.set(String(point.id), point.vector);
      }
    }
    return out;
  } finally {
    if (qdrant.mode === "embedded") qdrant.release();
  }
}

function readEdges(path: string): DocEdge[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as DocEdge);
}

const quantile = (sorted: readonly number[], q: number): number =>
  sorted.length === 0 ? Number.NaN : (sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? Number.NaN);

interface VariantRow extends RetrievalMetrics {
  rank: number | null;
  fileRank: number | null;
}

interface QueryRow {
  source: string;
  target: string;
  sourcePath: string;
  targetPath: string;
  baseline: VariantRow;
  ppr: Record<string, VariantRow>;
}

function variantRow(ranks: ReadonlyMap<string, number>, target: string, targetFileIds: readonly string[]): VariantRow {
  const rank = ranks.get(target) ?? null;
  let fileRank: number | null = null;
  for (const id of targetFileIds) {
    const r = ranks.get(id);
    if (r !== undefined && (fileRank === null || r < fileRank)) fileRank = r;
  }
  return { rank, fileRank, ...retrievalMetrics(rank) };
}

async function main(): Promise<void> {
  const project = argValue("--project");
  if (project === undefined) {
    throw new Error("usage: kv08a-ppr-eval.ts --project <alias> [--edges <path>] [--out-dir <dir>]");
  }
  const outDir = argValue("--out-dir") ?? join(SPIKE_DIR, project);
  const edgesPath = argValue("--edges") ?? join(outDir, "edges.jsonl");
  const n = num("--n", 300);
  const seed = num("--seed", 1);
  const seedCount = num("--seeds", 10);
  const knnK = num("--knn-k", 5);
  const knnThreshold = num("--knn-threshold", 0.8);
  const maxDf = num("--max-df", 50);
  const tag = argValue("--tag");
  const stem = tag === undefined ? "ppr-eval" : `ppr-eval.${tag}`;
  const t0 = Date.now();
  const log = (msg: string): boolean => process.stderr.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}\n`);

  const { collectionName } = lookupDocProject(project);
  const allSections = await readDocSections(project);
  const vectors = await readSectionVectors(collectionName, allSections);
  // Only sections with a stored vector are nodes: the baseline cannot see the rest.
  const sections = allSections.filter((s) => vectors.has(s.pointId));
  const ids = sections.map((s) => s.pointId);
  const rows = ids.map((id) => normaliseVector(vectors.get(id) ?? []));
  const dim = rows[0]?.length ?? 0;
  log(`${project}: ${allSections.length} doc sections, ${sections.length} with vectors (dim ${dim})`);

  const known = new Set(ids);
  const docEdgesRaw = readEdges(edgesPath);
  const docEdges = docEdgesRaw.filter((e) => known.has(e.sourcePointId));
  log(`edges: ${docEdgesRaw.length} extracted, ${docEdges.length} from a current section`);

  const hierarchy = buildHierarchyEdges(sections);
  const linkGraph = buildDocLinkGraph(sections, docEdges);
  const sharedCode = buildSharedCodeEdges(docEdges, { maxDocFrequency: maxDf, includeAmbiguous: false });
  const knn = buildKnnEdges(ids, rows, { k: knnK, threshold: knnThreshold });
  log("graph built");

  // kNN-threshold context: the distribution of each node's best neighbour cosine (sampled).
  const top1 = seededSample(rows, 500, seed)
    .map((r) => {
      const cos = cosineRow(r, rows);
      let best = -1;
      for (const c of cos) if (c < 0.99999 && c > best) best = c;
      return best;
    })
    .sort((a, b) => a - b);

  const graphSizes = {
    nodes: ids.length,
    hierarchy: hierarchy.length / 2,
    link: linkGraph.edges.length / 2,
    linkPairsDirected: linkGraph.pairs.length,
    sharedCode: sharedCode.length / 2,
    knn: knn.length / 2,
  };
  log(`undirected edges: ${JSON.stringify(graphSizes)}`);

  const sectionById = new Map(sections.map((s) => [s.pointId, s]));
  const idsByFile = new Map<string, string[]>();
  for (const s of sections) {
    const held = idsByFile.get(s.relativePath);
    if (held === undefined) idsByFile.set(s.relativePath, [s.pointId]);
    else held.push(s.pointId);
  }
  const indexOf = new Map(ids.map((id, i) => [id, i]));

  const nonLink: Record<string, WeightedEdge[]> = {};
  for (const [name, weights] of Object.entries(CONFIGS)) {
    nonLink[name] = combineDocGraphEdgeKinds({ hierarchy, sharedCode, knn }, weights);
  }

  const sample = seededSample(linkGraph.pairs, n, seed);
  const queryRows: QueryRow[] = [];
  for (const [qi, pair] of sample.entries()) {
    const source = sectionById.get(pair.source);
    const target = sectionById.get(pair.target);
    const sourceIndex = indexOf.get(pair.source);
    if (source === undefined || target === undefined || sourceIndex === undefined) continue;
    const targetFileIds = idsByFile.get(target.relativePath) ?? [];
    const exclude = new Set([pair.source]);

    const cos = cosineRow(rows[sourceIndex], rows);
    const cosine = new Map(ids.map((id, i) => [id, cos[i] ?? 0]));
    const baselineRanks = rankAll(ids, cosine, new Map(), exclude);
    const seeds = new Map<string, number>();
    for (const [id, rank] of baselineRanks) {
      if (rank <= seedCount) seeds.set(id, Math.max(cosine.get(id) ?? 0, 1e-9));
    }

    const links = dropHeldOutLinkEdges(linkGraph.edges, pair.source, new Set(targetFileIds));
    const row: QueryRow = {
      source: pair.source,
      target: pair.target,
      sourcePath: source.relativePath,
      targetPath: target.relativePath,
      baseline: variantRow(baselineRanks, pair.target, targetFileIds),
      ppr: {},
    };
    for (const [name, weights] of Object.entries(CONFIGS)) {
      const edges = (nonLink[name] ?? []).concat(combineDocGraphEdgeKinds({ link: links }, weights));
      for (const damping of DAMPINGS) {
        const { scores } = personalizedPageRank(ids, edges, seeds, { damping });
        row.ppr[`${name}@${damping}`] = variantRow(rankAll(ids, scores, cosine, exclude), pair.target, targetFileIds);
      }
    }
    queryRows.push(row);
    if ((qi + 1) % 50 === 0) log(`queries ${qi + 1}/${sample.length}`);
  }

  const metricKeys = ["recallAt5", "recallAt10", "reciprocalRank"] as const;
  const fileHit = (r: VariantRow, k: number): number => (r.fileRank !== null && r.fileRank <= k ? 1 : 0);
  const mean = (xs: readonly number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
  const baselineSummary = {
    recallAt5: mean(queryRows.map((r) => r.baseline.recallAt5)),
    recallAt10: mean(queryRows.map((r) => r.baseline.recallAt10)),
    reciprocalRank: mean(queryRows.map((r) => r.baseline.reciprocalRank)),
    fileRecallAt5: mean(queryRows.map((r) => fileHit(r.baseline, 5))),
    fileRecallAt10: mean(queryRows.map((r) => fileHit(r.baseline, 10))),
  };
  const variants: Record<string, Record<string, number | MeanConfidenceInterval>> = {};
  for (const name of Object.keys(queryRows[0]?.ppr ?? {})) {
    const v: Record<string, number | MeanConfidenceInterval> = {};
    for (const k of metricKeys) {
      v[k] = mean(queryRows.map((r) => r.ppr[name]?.[k] ?? 0));
      v[`delta_${k}`] = bootstrapMeanCI(
        queryRows.map((r) => (r.ppr[name]?.[k] ?? 0) - r.baseline[k]),
        2000,
        seed,
      );
    }
    for (const k of [5, 10]) {
      v[`fileRecallAt${k}`] = mean(queryRows.map((r) => fileHit(r.ppr[name], k)));
      v[`delta_fileRecallAt${k}`] = bootstrapMeanCI(
        queryRows.map((r) => fileHit(r.ppr[name], k) - fileHit(r.baseline, k)),
        2000,
        seed,
      );
    }
    variants[name] = v;
  }

  const summary = {
    project,
    generatedAt: new Date().toISOString(),
    queryVector: "stored section vector (live query embedding unavailable: llama-server endpoints unreachable)",
    params: { n, seed, seedCount, knnK, knnThreshold, maxDf, dampings: DAMPINGS, configs: CONFIGS, bootstrap: 2000 },
    sections: { total: allSections.length, withVector: sections.length, dim },
    edgesExtracted: docEdgesRaw.length,
    edgesFromCurrentSections: docEdges.length,
    graph: graphSizes,
    knnTop1CosineQuantiles: Object.fromEntries(
      [0.1, 0.25, 0.5, 0.75, 0.9].map((q) => [`p${q * 100}`, quantile(top1, q)]),
    ),
    linkPairsTotal: linkGraph.pairs.length,
    evaluated: queryRows.length,
    baseline: baselineSummary,
    ppr: variants,
    seconds: (Date.now() - t0) / 1000,
  };
  writeFileSync(join(outDir, `${stem}.summary.json`), `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(join(outDir, `${stem}.rows.jsonl`), `${queryRows.map((r) => JSON.stringify(r)).join("\n")}\n`);

  const f = (x: number): string => x.toFixed(3);
  const ci = (c: MeanConfidenceInterval): string => `${c.mean >= 0 ? "+" : ""}${f(c.mean)} [${f(c.lo)}, ${f(c.hi)}]`;
  log(
    `n=${queryRows.length} baseline r@5 ${f(baselineSummary.recallAt5)} r@10 ${f(baselineSummary.recallAt10)} MRR ${f(baselineSummary.reciprocalRank)}`,
  );
  for (const [name, v] of Object.entries(variants)) {
    log(
      `${name.padEnd(18)} r@5 ${f(v.recallAt5 as number)} Δ${ci(v.delta_recallAt5 as MeanConfidenceInterval)} · ` +
        `r@10 ${f(v.recallAt10 as number)} Δ${ci(v.delta_recallAt10 as MeanConfidenceInterval)} · ` +
        `MRR ${f(v.reciprocalRank as number)} Δ${ci(v.delta_reciprocalRank as MeanConfidenceInterval)}`,
    );
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(sep).pop() ?? "")) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exit(1);
  });
}
