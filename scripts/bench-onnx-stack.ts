/**
 * ONNX stack benchmark: correctness, latency and cold start of one
 * (device, dtype) cell, driven through the REAL embedding worker so the session
 * options, pooling and warm-up are the production ones. Written to compare two
 * installed ONNX stacks (bd tea-rags-mcp-4pxft): run the same cells before and
 * after an upgrade, then `compare` the JSON files.
 *
 * The text set is fixed: literal queries plus slices of files pinned to one
 * commit, so two runs embed byte-identical inputs whatever is checked out.
 *
 * Usage (needs `npm run build`; set HF_CACHE_DIR to a model cache you own):
 *   npx tsx scripts/bench-onnx-stack.ts run --device webgpu --dtype fp16 --out a.json
 *       [--batches 4,8,16,32] [--runs 30] [--skip-latency]
 *   npx tsx scripts/bench-onnx-stack.ts cold --device webgpu --dtype fp16
 *   npx tsx scripts/bench-onnx-stack.ts calibrate --device webgpu --dtype fp16
 *   npx tsx scripts/bench-onnx-stack.ts load --device cpu --dtype fp16 --opt all --out b.json
 *   npx tsx scripts/bench-onnx-stack.ts tokens
 *   npx tsx scripts/bench-onnx-stack.ts compare reference.json candidate.json
 *
 * TEA_RAGS_DATA_DIR is always pointed at a throwaway directory: the worker
 * writes its calibration cache there, and the live one must not move.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Worker } from "node:worker_threads";

import type { WorkerRequest, WorkerResponse } from "../src/core/adapters/embeddings/onnx/worker-types.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORKER_PATH = join(REPO_ROOT, "build/core/adapters/embeddings/onnx/worker.js");
const BASE_MODEL = "jinaai/jina-embeddings-v2-base-code";

// --- Fixed text set ---------------------------------------------------------

const QUERIES = [
  "where is the embedding batch size calibrated",
  "retry with exponential backoff on network errors",
  "how does incremental reindex detect deleted files",
  "class that resolves ruby constant receivers to their definitions",
  "normalize git churn signals before reranking",
  "parse JWT token and extract user claims",
  "Qdrant collection alias switch after a full reindex",
  "handle worker thread crash and requeue the batch",
  "function that merges overlapping line ranges",
  "why would find_symbol return an empty result for a known method",
  "tree-sitter grammar loading for swift",
  "read configuration from environment variables with defaults",
  "deduplicate search results by file path keeping the best score",
  "compute p95 percentile over a list of numbers",
  "error thrown when the embedding dimensions do not match the collection",
  "unix socket daemon heartbeat and idle shutdown",
  "SELECT orders joined with users filtered by created_at",
  "validate zod schema for tool parameters and strip unknown keys",
  "где обрабатывается ошибка подключения к базе данных",
  "сортировка результатов поиска по дате последнего изменения",
];

/** Commit every slice below is read from (v1.54.0). */
const CORPUS_COMMIT = "d2550c26b98d559ae79c68d0a5c8410169bc00db";

/** [path, first line, minimum characters]: whole lines from there until the minimum is reached. */
type CorpusSlice = readonly [path: string, startLine: number, minChars: number];

const CHUNK_SLICES: CorpusSlice[] = [
  ["src/cli/commands/llama-server-pools.ts", 40, 800],
  ["src/cli/commands/llama-server-pools.ts", 140, 1600],
  ["src/cli/commands/projects-format.ts", 60, 1200],
  ["src/core/adapters/embeddings/onnx.ts", 60, 2400],
  ["src/core/adapters/embeddings/onnx.ts", 220, 1000],
  ["src/core/adapters/embeddings/onnx/daemon.ts", 100, 2000],
  ["src/core/adapters/embeddings/onnx/daemon.ts", 300, 1400],
  ["src/core/api/internal/ops/diff-scope-reader.ts", 80, 900],
  ["src/core/api/internal/ops/review-sections/doc-references-section.ts", 200, 2200],
  ["src/core/api/public/index.ts", 100, 1500],
  ["src/core/api/tools/code/register-status-tools.ts", 50, 2600],
  ["src/core/domains/explore/working-tree/dense-floor.ts", 150, 1100],
  ["src/core/domains/explore/reranker.ts", 100, 1800],
  ["src/core/domains/explore/reranker.ts", 250, 2500],
  ["src/core/domains/ingest/pipeline/infra/debug-log/debug-logger.ts", 60, 800],
  ["src/core/domains/language/ruby/resolver/strategies/type-propagation.ts", 200, 2000],
  ["src/core/domains/language/ruby/resolver/strategies/type-propagation.ts", 500, 1300],
  ["src/core/domains/language/rust/resolver/rust-type-member-lookup.ts", 60, 1700],
  ["src/core/domains/language/rust/walker/passes/identifier-declarations.ts", 90, 900],
  ["src/core/domains/trajectory/codegraph/doc-references/member-surface.ts", 120, 2300],
  ["src/core/domains/trajectory/codegraph/doc-references/target-body-hash.ts", 200, 1200],
  ["src/core/domains/trajectory/codegraph/symbols/call-arg-param-types.ts", 100, 1900],
  ["src/core/domains/trajectory/codegraph/symbols/payload-signals.ts", 40, 2100],
  ["src/core/domains/trajectory/codegraph/symbols/dependency-norms/dependency-norms.ts", 300, 1000],
  ["tests/__fixtures__/sample-swift/Invoice.swift", 1, 1500],
  ["tests/__fixtures__/sample-swift/Ledger.swift", 1, 1300],
  ["tests/core/domains/language/python/walker/__fixtures__/type-declarations.py", 1, 1000],
  ["tests/__fixtures__/sample-py/calculator.py", 1, 800],
  ["website/docs/api/tools.md", 60, 1800],
  ["website/docs/operations/failure-model.md", 30, 2400],
  ["website/docs/usage/indexing-repositories.md", 120, 1400],
  ["website/docs/usage/advanced/project-registry.md", 200, 2600],
  ["package.json", 20, 1600],
  ["tsconfig.json", 1, 800],
];

const LONG_SLICES: CorpusSlice[] = [
  ["src/core/domains/explore/reranker.ts", 1, 7000],
  ["src/core/domains/language/ruby/resolver/strategies/type-propagation.ts", 1, 8000],
  ["src/core/domains/trajectory/codegraph/symbols/dependency-norms/dependency-norms.ts", 1, 7500],
  ["src/core/api/internal/ops/review-sections/doc-references-section.ts", 1, 7000],
  ["website/docs/usage/advanced/project-registry.md", 1, 7500],
  ["docs/superpowers/plans/2026-05-27-streaming-file-enrichment.md", 1, 7000],
];

function readSlice([path, startLine, minChars]: CorpusSlice): string {
  const source = execFileSync("git", ["show", `${CORPUS_COMMIT}:${path}`], { cwd: REPO_ROOT, encoding: "utf-8" });
  const lines = source.split("\n").slice(startLine - 1);
  let text = "";
  for (const line of lines) {
    text += `${line}\n`;
    if (text.length >= minChars) break;
  }
  if (text.trim().length === 0) throw new Error(`Empty corpus slice: ${path}:${startLine}`);
  return text;
}

const CHUNKS = CHUNK_SLICES.map(readSlice);
const LONGS = LONG_SLICES.map(readSlice);
const TEXTS = [...QUERIES, ...CHUNKS, ...LONGS];

// --- Worker client ----------------------------------------------------------

class StackBenchWorker {
  private readonly worker = new Worker(WORKER_PATH);
  private readonly pending = new Map<
    number,
    { resolve: (embeddings: number[][]) => void; reject: (err: Error) => void }
  >();
  private nextId = 0;
  private onReady: (() => void) | null = null;
  private onInitFailed: ((err: Error) => void) | null = null;
  private onCalibrated: ((batchSize: number) => void) | null = null;
  private readonly calibrated = new Promise<number>((resolve) => {
    this.onCalibrated = resolve;
  });

  constructor() {
    this.worker.on("message", (msg: WorkerResponse) => {
      this.dispatch(msg);
    });
    this.worker.on("error", (err) => {
      this.onInitFailed?.(err);
      for (const request of this.pending.values()) request.reject(err);
    });
  }

  async init(model: string, device: string): Promise<void> {
    const ready = new Promise<void>((resolve, reject) => {
      this.onReady = resolve;
      this.onInitFailed = reject;
    });
    this.send({ type: "init", model, device });
    await ready;
  }

  async embed(texts: string[]): Promise<number[][]> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ type: "embed", id, texts });
    });
  }

  async calibratedBatchSize(): Promise<number> {
    return this.calibrated;
  }

  async terminate(): Promise<void> {
    await this.worker.terminate();
  }

  private send(msg: WorkerRequest): void {
    this.worker.postMessage(msg);
  }

  private dispatch(msg: WorkerResponse): void {
    if (msg.type === "ready") this.onReady?.();
    else if (msg.type === "calibrated") this.onCalibrated?.(msg.batchSize);
    else if (msg.type === "initFailed") this.onInitFailed?.(new Error(msg.message));
    else if (msg.type === "result") this.settle(msg.id)?.resolve(msg.embeddings);
    else if (msg.type === "error") this.settle(msg.id)?.reject(new Error(msg.message));
  }

  private settle(id: number): { resolve: (embeddings: number[][]) => void; reject: (err: Error) => void } | undefined {
    const request = this.pending.get(id);
    this.pending.delete(id);
    return request;
  }
}

// --- Statistics -------------------------------------------------------------

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / Math.sqrt(normA * normB);
}

interface LatencySummary {
  runs: number;
  p50Ms: number;
  p95Ms: number;
  textsPerSec: number;
  /** Process CPU time over wall time: tells GPU execution from a silent CPU fallback. */
  cpuCores: number;
}

async function measureLatency(runs: number, batchSize: number, run: (i: number) => Promise<unknown>) {
  const times: number[] = [];
  const cpuStart = process.cpuUsage();
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    await run(i);
    times.push(performance.now() - start);
  }
  const cpu = process.cpuUsage(cpuStart);
  const wallMs = times.reduce((sum, t) => sum + t, 0);
  const summary: LatencySummary = {
    runs,
    p50Ms: Number(percentile(times, 0.5).toFixed(2)),
    p95Ms: Number(percentile(times, 0.95).toFixed(2)),
    textsPerSec: Number(((runs * batchSize * 1000) / wallMs).toFixed(2)),
    cpuCores: Number(((cpu.user + cpu.system) / 1000 / wallMs).toFixed(2)),
  };
  return summary;
}

/** Neighbours are close in length, so a window over this order carries little padding. */
const CHUNKS_BY_LENGTH = [...CHUNKS].sort((a, b) => a.length - b.length);

/** A window of `size` chunks starting at a different chunk each run, wrapping around. */
function chunkBatch(run: number, size: number, chunks = CHUNKS): string[] {
  return Array.from({ length: size }, (_, i) => chunks[(run * 5 + i) % chunks.length]);
}

/** Prefix lengths (characters) for the single-text sweep that locates the cpu/webgpu crossover. */
const PREFIX_CHARS = [100, 200, 400, 800];

// --- Commands ---------------------------------------------------------------

interface StackBenchReport {
  stack: { transformers: string; onnxruntime: string };
  device: string;
  dtype: string;
  coldStartMs?: number;
  /** One text per call, index-aligned with TEXTS. */
  single: number[][];
  /** The same texts, eight per call in set order, so padding is exercised. */
  batched?: number[][];
  latency?: Record<string, LatencySummary>;
}

function installedStack(): StackBenchReport["stack"] {
  const version = (path: string) =>
    (JSON.parse(readFileSync(join(REPO_ROOT, "node_modules", path, "package.json"), "utf-8")) as { version: string })
      .version;
  const nested = "@huggingface/transformers/node_modules/onnxruntime-node";
  let onnxruntime: string;
  try {
    onnxruntime = version(nested);
  } catch {
    onnxruntime = version("onnxruntime-node");
  }
  return { transformers: version("@huggingface/transformers"), onnxruntime };
}

/** A calibration entry for this cell stops the worker's background probe from sharing the device with the bench. */
function seedCalibration(dataDir: string, model: string, device: string): void {
  writeFileSync(join(dataDir, "onnx-calibration.json"), JSON.stringify({ model, device, batchSize: 8 }));
}

async function startCell(model: string, device: string): Promise<{ worker: StackBenchWorker; coldStartMs: number }> {
  const start = performance.now();
  const worker = new StackBenchWorker();
  await worker.init(model, device);
  await worker.embed([QUERIES[0]]);
  return { worker, coldStartMs: Number((performance.now() - start).toFixed(0)) };
}

async function embedAll(embed: (texts: string[]) => Promise<number[][]>, size: number): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let i = 0; i < TEXTS.length; i += size) vectors.push(...(await embed(TEXTS.slice(i, i + size))));
  return vectors;
}

async function runCell(device: string, dtype: string, batches: number[], runs: number, skipLatency: boolean) {
  const { worker, coldStartMs } = await startCell(`${BASE_MODEL}-${dtype}`, device);
  const embed = async (texts: string[]) => worker.embed(texts);
  const report: StackBenchReport = {
    stack: installedStack(),
    device,
    dtype,
    coldStartMs,
    single: await embedAll(embed, 1),
    batched: await embedAll(embed, 8),
  };
  if (!skipLatency) {
    report.latency = {};
    // The correctness pass above already visited every single-text shape, so these runs are warm.
    report.latency.query = await measureLatency(QUERIES.length * 3, 1, async (i) =>
      embed([QUERIES[i % QUERIES.length]]),
    );
    report.latency.chunk1 = await measureLatency(CHUNKS.length, 1, async (i) => embed([CHUNKS[i]]));
    report.latency.long1 = await measureLatency(LONGS.length * 5, 1, async (i) => embed([LONGS[i % LONGS.length]]));
    for (const chars of PREFIX_CHARS) {
      const prefixes = CHUNKS.map((chunk) => chunk.slice(0, chars));
      await embed([prefixes[0]]);
      report.latency[`prefix${chars}`] = await measureLatency(CHUNKS.length, 1, async (i) => embed([prefixes[i]]));
    }
    for (const size of batches) {
      for (let i = 0; i < 3; i++) await embed(chunkBatch(i, size));
      report.latency[`batch${size}`] = await measureLatency(runs, size, async (i) => embed(chunkBatch(i, size)));
      report.latency[`sorted${size}`] = await measureLatency(runs, size, async (i) =>
        embed(chunkBatch(i, size, CHUNKS_BY_LENGTH)),
      );
    }
  }
  await worker.terminate();
  return report;
}

interface LoadedPipeline {
  (texts: string[], options: Record<string, unknown>): Promise<{ tolist: () => number[][] }>;
}
interface TransformersModule {
  pipeline: (task: string, model: string, options: Record<string, unknown>) => Promise<LoadedPipeline>;
  AutoTokenizer: { from_pretrained: (model: string) => Promise<{ encode: (text: string) => number[] }> };
  env: { cacheDir: string };
}

async function importTransformers(): Promise<TransformersModule> {
  const transformers = (await import("@huggingface/transformers")) as unknown as TransformersModule;
  if (process.env.HF_CACHE_DIR) transformers.env.cacheDir = process.env.HF_CACHE_DIR;
  return transformers;
}

/** Bypasses the worker to load at an explicit graph-optimization level, which the worker does not let a caller pick. */
async function loadAtLevel(device: string, dtype: string, graphOptimizationLevel: string): Promise<StackBenchReport> {
  const { pipeline } = await importTransformers();
  const extractor = await pipeline("feature-extraction", BASE_MODEL, {
    dtype,
    device,
    session_options: {
      graphOptimizationLevel,
      enableCpuMemArena: true,
      enableMemPattern: true,
      ...(device === "webgpu" ? { enableGraphCapture: true } : {}),
      extra: { optimization: { enable_gelu_approximation: "1" }, session: { set_denormal_as_zero: "1" } },
    },
  });
  const embed = async (texts: string[]) => (await extractor(texts, { pooling: "mean", normalize: true })).tolist();
  const single = await embedAll(embed, 1);
  const query = await measureLatency(QUERIES.length * 3, 1, async (i) => embed([QUERIES[i % QUERIES.length]]));
  return { stack: installedStack(), device, dtype, single, latency: { query } };
}

function compareReports(referencePath: string, candidatePath: string): void {
  const reference = JSON.parse(readFileSync(referencePath, "utf-8")) as StackBenchReport;
  const candidate = JSON.parse(readFileSync(candidatePath, "utf-8")) as StackBenchReport;
  const groups: [string, number, number][] = [
    ["all", 0, TEXTS.length],
    ["query", 0, QUERIES.length],
    ["chunk", QUERIES.length, QUERIES.length + CHUNKS.length],
    ["long", QUERIES.length + CHUNKS.length, TEXTS.length],
  ];
  for (const mode of ["single", "batched"] as const) {
    const vectors = candidate[mode];
    if (!vectors) continue;
    const cosines = vectors.map((vector, i) => cosine(vector, reference.single[i]));
    const bad = cosines.filter((c) => !Number.isFinite(c)).length;
    for (const [group, from, to] of groups) {
      const slice = cosines.slice(from, to);
      const cells = [0, 0.05, 0.5].map((p) => percentile(slice, p).toFixed(6)).join(" ");
      console.log(`${mode.padEnd(8)} ${group.padEnd(6)} n=${slice.length} min/p5/median ${cells} nonfinite=${bad}`);
    }
  }
}

async function printTokenCounts(): Promise<void> {
  const { AutoTokenizer } = await importTransformers();
  const tokenizer = await AutoTokenizer.from_pretrained(BASE_MODEL);
  const prefixes = Object.fromEntries(
    PREFIX_CHARS.map((chars) => [`prefix${chars}`, CHUNKS.map((c) => c.slice(0, chars))]),
  );
  for (const [name, texts] of Object.entries({ QUERIES, CHUNKS, LONGS, ...prefixes })) {
    const counts = texts.map((text) => tokenizer.encode(text).length).sort((a, b) => a - b);
    console.log(`${name} n=${counts.length} tokens: ${counts.join(" ")}`);
  }
}

// --- Main -------------------------------------------------------------------

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      device: { type: "string", default: "webgpu" },
      dtype: { type: "string", default: "fp16" },
      batches: { type: "string", default: "4,8,16,32" },
      runs: { type: "string", default: "30" },
      opt: { type: "string", default: "all" },
      out: { type: "string" },
      "skip-latency": { type: "boolean", default: false },
    },
  });
  const [command = "run", ...files] = positionals;
  if (command === "compare") {
    compareReports(files[0], files[1]);
    return;
  }

  const dataDir = mkdtempSync(join(tmpdir(), "bench-onnx-stack-"));
  process.env.TEA_RAGS_DATA_DIR = dataDir;
  const { device, dtype } = values;
  const model = `${BASE_MODEL}-${dtype}`;
  try {
    if (command === "tokens") {
      await printTokenCounts();
      return;
    }
    if (command === "calibrate") {
      const worker = new StackBenchWorker();
      await worker.init(model, device);
      console.log(`calibrated batch size: ${await worker.calibratedBatchSize()}`);
      await worker.terminate();
      return;
    }
    seedCalibration(dataDir, model, device);
    if (command === "cold") {
      const { worker, coldStartMs } = await startCell(model, device);
      console.log(`${device}+${dtype} cold ${coldStartMs}ms`);
      await worker.terminate();
      return;
    }
    const report =
      command === "load"
        ? await loadAtLevel(device, dtype, values.opt)
        : await runCell(
            device,
            dtype,
            values.batches.split(",").map(Number),
            Number(values.runs),
            values["skip-latency"],
          );
    if (values.out) writeFileSync(values.out, JSON.stringify(report));
    const { single: _single, batched: _batched, ...summary } = report;
    console.log(JSON.stringify(summary, null, 1));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}

await main();
