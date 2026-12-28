/**
 * Renders an {@link IndexStatus} as a compact multi-line block for stdout at the
 * end of an `index-codebase` run. Pure: input status + injected colorizer →
 * string. Mirrors the styling conventions of `cli/prime/format.ts`.
 */

import {
  formatEmbeddingStampHealthLine,
  formatRustcDriverLine,
  formatWorktreeSeedReport,
  type EnrichmentLevelHealth,
  type EnrichmentMetrics,
  type IndexStatus,
  type ResidualThresholdReport,
  type ResidualThresholdsByLanguage,
} from "../../core/api/public/index.js";
import type { Colorizer } from "../infra/color.js";
import type { EnrichmentOutcome } from "./ipc-protocol.js";

function levelLabel(level: EnrichmentLevelHealth): string {
  const base = level.status;
  return level.message ? `${base} (${level.message})` : base;
}

/** Format bytes as a human-readable string (B / KB / MB / GB). */
function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Map Qdrant collection status to the corresponding colorizer role. */
function qdrantStatusColor(qdrantStatus: string | undefined, colors: Colorizer): (s: string) => string {
  if (qdrantStatus === "green") return colors.ok;
  if (qdrantStatus === "yellow") return colors.warn;
  if (qdrantStatus === "red") return colors.alert;
  return colors.dim;
}

export interface FormatIndexStatusOpts {
  projectName?: string;
  path?: string;
}

export function formatIndexStatus(status: IndexStatus, colors: Colorizer, opts?: FormatIndexStatusOpts): string {
  const lines: string[] = [];
  lines.push(colors.bold("Index status"));

  // Project identification: project name takes precedence over path.
  if (opts?.projectName) {
    lines.push(`  project:    ${opts.projectName}`);
  } else if (opts?.path) {
    lines.push(`  path:       ${opts.path}`);
  }

  lines.push(`  status:     ${colors.brand(status.status)}`);
  if (status.collectionName) lines.push(`  collection: ${status.collectionName}`);
  if (status.chunksCount !== undefined) lines.push(`  chunks:     ${status.chunksCount}`);
  if (status.filesCount !== undefined) lines.push(`  files:      ${status.filesCount}`);

  // On-disk size (only when populated — embedded Qdrant path).
  const qdrant = status.infraHealth?.qdrant;
  if (qdrant?.indexSizeBytes !== undefined) {
    lines.push(`  size:       ${humanBytes(qdrant.indexSizeBytes)}`);
  }
  if (status.codegraphSizeBytes !== undefined) {
    lines.push(`  codegraph:  ${humanBytes(status.codegraphSizeBytes)}`);
  }

  if (status.languages?.length) lines.push(`  languages:  ${status.languages.join(", ")}`);
  if (status.embeddingModel) lines.push(`  embedding:  ${status.embeddingModel}`);
  if (status.infraHealth?.embeddingStamp) {
    lines.push(`  ${formatEmbeddingStampHealthLine(status.infraHealth.embeddingStamp)}`);
  }

  // Qdrant infrastructure health (with quantization mode when known).
  if (qdrant) {
    const colorFn = qdrantStatusColor(qdrant.status, colors);
    const label = qdrant.status ?? (qdrant.available ? "available" : "unavailable");
    const quant = qdrant.quantization !== undefined ? ` · ${qdrant.quantization}` : "";
    lines.push(`  qdrant:     ${colorFn(label)}${quant}`);
  }

  if (status.enrichment && Object.keys(status.enrichment).length > 0) {
    lines.push(colors.bold("Enrichment"));
    for (const [provider, health] of Object.entries(status.enrichment)) {
      lines.push(`  ${provider}: file ${levelLabel(health.file)}, chunk ${levelLabel(health.chunk)}`);
    }
  }

  // Per-run enrichment metrics (injected from IndexStats at the CLI layer).
  if (status.enrichmentMetrics) {
    const m = status.enrichmentMetrics;
    lines.push(colors.bold("Enrichment metrics"));
    lines.push(`  matched     ${m.matchedFiles}`);
    lines.push(`  missed      ${m.missedFiles}`);
    lines.push(`  total       ${m.totalDurationMs}ms`);
  }

  // Seed outcome of a first index (injected from IndexStats like the metrics above).
  const seedLines = status.worktreeSeed ? formatWorktreeSeedReport(status.worktreeSeed) : [];
  if (seedLines.length > 0) {
    lines.push(colors.bold("Worktree seed"));
    for (const line of seedLines) lines.push(`  ${line}`);
  }

  // The rustc call-site driver line (bd s3i8m T9): ON by default, so every Rust run says how it settled.
  if (status.rustcDriver) lines.push(formatRustcDriverLine(status.rustcDriver));

  // Scoped force outcome (bd tea-rags-mcp-j4oww), injected from IndexStats likewise.
  if (status.scopedRechunk) {
    const r = status.scopedRechunk;
    lines.push(colors.bold("Scoped re-chunk"));
    lines.push(`  ${r.filesRechunked} files re-chunked in place (+${r.chunksAdded} / -${r.chunksDeleted} chunks)`);
  }

  // The run's residual pass, reported by the core from this process.
  if (status.residualResolution) {
    const r = status.residualResolution;
    lines.push(colors.bold("Residual resolution"));
    lines.push(`  ${r.outcome} (${r.mode})${r.reason !== undefined ? `: ${r.reason}` : ""}`);
    lines.push(
      `  ${r.sites} sites, ${r.cacheHits} from cache, ${r.asked} asked, ${r.edgesApplied} model edges applied`,
    );
    lines.push(
      `  ${r.menuOverflow} over the menu limit, ${r.menuTooSmall} under the menu floor, ${r.sitesEdged} sites edged, ${r.externalByModel} external by model, derived metrics ${r.derived}`,
    );
    lines.push(
      `  ${r.attributeByModel} attribute by model (schema columns), ${r.externalByPropagation} external by propagation`,
    );
    lines.push(
      `  ${r.receiverGroups} receiver groups (${r.receiverGroupSites} sites): ${r.sitesEdgedByVerdict} sites edged by verdict (${r.fanoutGroups} groups fanned out, ${r.fanoutEdges} fan-out edges), ${r.sitesEdgedByPropagation} by propagation (${r.propagationConflicts} conflicts); ${r.tournamentGroups} tournaments (${r.tournamentQuestions} questions, ${r.tournamentRounds} rounds, ${r.groupsSkippedByBudget} skipped by budget, ${r.namePriorGroups} opened by name, ${r.earlyAcceptedGroups} accepted on block 1), ${r.confirmQuestions} confirm questions (${r.confirmAccepted} accepted), ${r.windowedGroups} windowed`,
    );
    if (r.thresholds !== undefined) lines.push(...formatResidualThresholds(r.thresholds).map((line) => `  ${line}`));
    lines.push(
      `  ${r.failedGroups} groups failed, ${r.requeuedGroups} requeued after a timeout, ${r.abortedGroups} aborted`,
    );
    lines.push(
      `  ${r.requests} requests (at most ${r.maxQuestionsPerRequest} questions), latency p50 ${r.requestLatencyP50Ms} ms / p95 ${r.requestLatencyP95Ms} ms, peak ${r.peakInFlight} in flight, ${r.groupCacheHits} group questions from cache`,
    );
  }

  return lines.join("\n");
}

export interface FormatIndexStatusJsonExtra {
  projectName?: string;
  path: string;
  phases?: Record<string, number>;
  overallMs?: number;
  outcome?: EnrichmentOutcome;
}

/**
 * Wire shape of the enrichment outcome in `--json` output. Distinct from the
 * supervisor-internal {@link EnrichmentOutcome}: it carries the extra bit a
 * consumer needs, namely whether the outcome was observed at all.
 *
 * A run without `--wait-enrichments` detaches before any provider reports, so
 * there is nothing to say about failures. Emitting nothing made that state
 * indistinguishable from "measured, and clean" — `outcome?.failed` reads
 * `undefined` either way. `measured` makes the difference explicit, and the
 * key is always present so absence is never a third state.
 */
export type EnrichmentOutcomeReport = { measured: false } | { measured: true; failed: string[]; degraded: string[] };

/**
 * Produce a stable, ANSI-free plain object for agent-facing `--json` output.
 * Shape is intentionally flat and versioned by field presence — callers MUST
 * NOT depend on field order.
 */
export function formatIndexStatusJson(status: IndexStatus, extra: FormatIndexStatusJsonExtra): object {
  const base: Record<string, unknown> = {
    projectName: extra.projectName ?? null,
    path: extra.path,
    status: status.status,
    collectionName: status.collectionName ?? null,
    filesCount: status.filesCount ?? null,
    chunksCount: status.chunksCount ?? null,
  };

  if (status.codegraphSizeBytes !== undefined) {
    base.codegraphSizeBytes = status.codegraphSizeBytes;
  }

  // Files the index holds no points for by design, with the worker's bounded
  // path sample — what a snapshot-vs-points check subtracts (bd 6xdwe).
  if (status.skippedFiles) {
    base.skippedFiles = status.skippedFiles;
  }
  // Snapshot files without points (bd tea-rags-mcp-muj77) — a run must not read as clean over them.
  if (status.indexHoles) {
    base.indexHoles = status.indexHoles;
  }

  if (extra.overallMs !== undefined) {
    base.overallMs = extra.overallMs;
  }

  if (extra.phases && Object.keys(extra.phases).length > 0) {
    base.phases = extra.phases;
  }

  // Always emitted — see EnrichmentOutcomeReport. A detached run says
  // `measured: false` rather than dropping the key.
  const outcomeReport: EnrichmentOutcomeReport = extra.outcome
    ? { measured: true, failed: extra.outcome.failed, degraded: extra.outcome.degraded }
    : { measured: false };
  base.outcome = outcomeReport;

  if (status.infraHealth) {
    const q = status.infraHealth.qdrant;
    base.infraHealth = {
      qdrant: {
        available: q.available,
        url: q.url,
        status: q.status ?? null,
        ...(q.indexSizeBytes !== undefined ? { indexSizeBytes: q.indexSizeBytes } : {}),
        ...(q.quantization !== undefined ? { quantization: q.quantization } : {}),
      },
      embedding: {
        available: status.infraHealth.embedding.available,
        provider: status.infraHealth.embedding.provider,
        // Endpoint state — the fields a "why is indexing slow" diagnosis
        // starts from. url is the CONFIGURED primary; activeUrl is what the
        // run actually used once failover is factored in. A run that spent
        // its whole life on the fallback says so here instead of only in a
        // debug log nobody reads mid-run.
        ...(status.infraHealth.embedding.url !== undefined ? { url: status.infraHealth.embedding.url } : {}),
        ...(status.infraHealth.embedding.activeUrl !== undefined
          ? { activeUrl: status.infraHealth.embedding.activeUrl }
          : {}),
        ...(status.infraHealth.embedding.primaryAvailable !== undefined
          ? { primaryAvailable: status.infraHealth.embedding.primaryAvailable }
          : {}),
        ...(status.infraHealth.embedding.primaryUnavailableReason !== undefined
          ? { primaryUnavailableReason: status.infraHealth.embedding.primaryUnavailableReason }
          : {}),
        ...(status.infraHealth.embedding.fallbackUrl !== undefined
          ? { fallbackUrl: status.infraHealth.embedding.fallbackUrl }
          : {}),
        ...(status.infraHealth.embedding.fallbackAvailable !== undefined
          ? { fallbackAvailable: status.infraHealth.embedding.fallbackAvailable }
          : {}),
        ...(status.infraHealth.embedding.fallbackUnavailableReason !== undefined
          ? { fallbackUnavailableReason: status.infraHealth.embedding.fallbackUnavailableReason }
          : {}),
        // The batch size and concurrency the throughput tuner settled on for
        // the active endpoint (bd tea-rags-mcp-7ju66) — the other half of
        // "why was this run fast or slow".
        ...(status.infraHealth.embedding.throughputTune !== undefined
          ? { throughputTune: status.infraHealth.embedding.throughputTune }
          : {}),
        // Whether that speed was the server's or the chunk producer's
        // (bd tea-rags-mcp-y1ynz): a starved run's chars/s is no ceiling.
        ...(status.infraHealth.embedding.producerStarvation !== undefined
          ? { producerStarvation: status.infraHealth.embedding.producerStarvation }
          : {}),
        // A managed llama-server pool provisioning, retrying or failed (bd tea-rags-mcp-lfs8e.8).
        ...(status.infraHealth.embedding.llamaServerPool !== undefined
          ? { llamaServerPool: status.infraHealth.embedding.llamaServerPool }
          : {}),
      },
      ...(status.infraHealth.embeddingStamp !== undefined ? { embeddingStamp: status.infraHealth.embeddingStamp } : {}),
    };
  }

  if (status.enrichment) {
    base.enrichmentHealth = Object.fromEntries(
      Object.entries(status.enrichment).map(([k, v]) => [k, { file: v.file.status, chunk: v.chunk.status }]),
    );
  }

  if (status.enrichmentMetrics) {
    const m: EnrichmentMetrics = status.enrichmentMetrics;
    base.enrichmentMetrics = {
      matchedFiles: m.matchedFiles,
      missedFiles: m.missedFiles,
      totalDurationMs: m.totalDurationMs,
      prefetchDurationMs: m.prefetchDurationMs,
      chunkChurnDurationMs: m.chunkChurnDurationMs,
      ...(m.stepDurationsMs ? { stepDurationsMs: m.stepDurationsMs } : {}),
    };
  }

  if (status.worktreeSeed) {
    base.worktreeSeed = status.worktreeSeed;
  }

  if (status.rustcDriver) {
    base.rustcDriver = status.rustcDriver;
    base.rustcDriverLine = formatRustcDriverLine(status.rustcDriver);
  }

  if (status.scopedRechunk) {
    base.scopedRechunk = status.scopedRechunk;
  }

  if (status.residualResolution) {
    base.residualResolution = status.residualResolution;
  }

  return base;
}

/**
 * One line per language: `thresholds ruby: block1 0.50 (calibrated) · full 0.80 (calibrated) · none 0.50 (default)`,
 * then why a stratum kept its default; a language on defaults only: `thresholds typescript: defaults (<reason>)`.
 */
export function formatResidualThresholds(thresholds: ResidualThresholdsByLanguage): string[] {
  return Object.entries(thresholds).map(([language, t]) => `thresholds ${language}: ${languageThresholds(t)}`);
}

function languageThresholds(t: ResidualThresholdReport): string {
  const strata = [t.block1, t.fullMenu, t.none];
  if (t.reason !== undefined && strata.every((s) => s.source === "default")) return `defaults (${t.reason})`;
  const one = (name: string, s: ResidualThresholdReport["block1"]) => `${name} ${s.threshold.toFixed(2)} (${s.source})`;
  const line = [one("block1", t.block1), one("full", t.fullMenu), one("none", t.none)].join(" · ");
  return `${line}${t.reason === undefined ? "" : ` — ${t.reason}`}`;
}
