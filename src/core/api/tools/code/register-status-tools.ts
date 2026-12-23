/**
 * Index inspection tools: get_index_status, get_index_metrics.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import {
  formatEmbeddingStampHealthLine,
  formatIndexHolesLine,
  formatLlamaServerPoolHealthLine,
  formatRustcDriverLine,
  isOptimizerFailure,
  renderOptimizerRecoveryCommand,
  type App,
  type IndexStatus,
  type OptimizerRecoveryTarget,
  type ProjectCollectionsStatus,
} from "../../public/index.js";
import {
  formatCollectionIdentityDriftLines,
  formatOrphanCollectionLine,
  formatRejectedRecipeFileLines,
  formatRoutingChangedLine,
} from "../../public/project-format.js";
import { formatMcpResponse, formatMcpText, formatWorkingTreeMarker } from "../format.js";
import type { RegisterToolFn } from "../middleware/error-handler.js";
import * as schemas from "../schemas.js";
import { resolvePathFromProject } from "./shared.js";

export function registerStatusTools(server: McpServer, deps: { app: App; register: RegisterToolFn }): void {
  const { app, register: registerToolSafe } = deps;

  // get_index_status
  registerToolSafe(
    server,
    "get_index_status",
    {
      title: "Get Index Status",
      description:
        "Indexing status, statistics, git enrichment progress for codebase.\n\n" +
        "Indexing workflow: tea-rags://guide/indexing",
      inputSchema: schemas.GetIndexStatusSchema,
      annotations: { readOnlyHint: true },
    },
    async ({ path: pathArg, project, collection }) => {
      const path = await resolvePathFromProject({ path: pathArg, project }, app);
      // Qdrant connectivity errors (unavailable / starting / recovering) are
      // thrown as typed errors by QdrantManager and handled by the MCP error
      // middleware — we don't mask them here by returning a text response.
      const status = await (collection === undefined
        ? app.getIndexStatus(path)
        : app.getIndexStatus(path, { collection }));
      // Addresses the recover command a failed optimizer prints: the alias the
      // caller named, else the path.
      const recoveryTarget: OptimizerRecoveryTarget = project ? { project } : { path };

      if (status.status === "not_indexed") {
        let text = `Codebase at "${path}" is not indexed. Use index_codebase to index it first.`;
        if (status.infraHealth) text += `\n\n${formatInfraHealth(status.infraHealth, recoveryTarget)}`;
        return formatMcpText(text);
      }

      if (status.status === "stale_indexing") {
        let text =
          `Codebase at "${path}" has a stale indexing marker (started but never completed — likely crashed). ` +
          `Use index_codebase to re-index. The stale collection will be cleaned up automatically.`;
        if (status.infraHealth) text += `\n\n${formatInfraHealth(status.infraHealth, recoveryTarget)}`;
        return formatMcpText(text);
      }

      if (status.status === "indexing") {
        let text = `Codebase at "${path}" is currently being indexed. ${status.chunksCount || 0} chunks processed so far.`;
        if (status.enrichment) {
          for (const [provider, health] of Object.entries(status.enrichment)) {
            text += `\n${provider} enrichment: file=${health.file.status}, chunk=${health.chunk.status}`;
          }
        }
        if (status.infraHealth) text += `\n\n${formatInfraHealth(status.infraHealth, recoveryTarget)}`;
        return formatMcpText(text);
      }

      const {
        enrichment,
        infraHealth,
        skippedFiles,
        rejectedRecipeFiles,
        indexHoles,
        subCollections,
        envDrift,
        ...rest
      } = status;
      const response: Record<string, unknown> = { ...rest };
      if (enrichment) {
        response.enrichment = enrichment;
      }

      let text = JSON.stringify(response, null, 2);

      // Add visible enrichment status line for any in-progress providers
      if (enrichment) {
        for (const [provider, health] of Object.entries(enrichment)) {
          if (health.file.status === "in_progress" || health.chunk.status === "in_progress") {
            text += `\n\n[${provider} enrichment is still running. Git-based filters and rerank presets may not work until enrichment completes.]`;
          }
        }
      }

      // Deliberate no-points files ride as one line, never a JSON block.
      if (skippedFiles && skippedFiles.count > 0) text += `\n\n${formatSkippedFilesLine(skippedFiles)}`;
      // The recipe files behind that count, each with what to fix (bd tea-rags-mcp-hyp8y).
      if (rejectedRecipeFiles) {
        const name = typeof collection === "string" ? collection : (status.collectionName ?? path);
        text += `\n\n${formatRejectedRecipeFileLines(name, rejectedRecipeFiles).join("\n")}`;
      }
      // Snapshot files without points (bd tea-rags-mcp-muj77): one line, no paths.
      if (indexHoles && indexHoles.count > 0) text += `\n\n${formatIndexHolesLine(indexHoles.count)}`;

      if (subCollections) text += `\n\n${formatSubCollections(subCollections)}`;

      const details = formatCollectionDetails(infraHealth?.qdrant);
      if (details) text += `\n\n${details}`;

      if (infraHealth) text += `\n\n${formatInfraHealth(infraHealth, recoveryTarget)}`;

      // A working tree has no index of its own (live D10): the status above is
      // the base index's, and the reader is told which tree reads against it.
      if (status.indexPath !== undefined) {
        const tree = status.workingTree?.tree ?? path;
        text += `\n\nWorking tree ${tree} is read against the index of ${status.indexPath}.`;
        if (status.workingTree) text += `\n${formatWorkingTreeMarker(status.workingTree, { showDistance: true })}`;
      }

      // One report over every axis the build can see, under one heading
      // (bd tea-rags-mcp-p0phi). Appended only when something moved, so the
      // clean-index output is byte-for-byte what it always was.
      //
      // NON-consuming: status is an inspection a reader runs on purpose, so it
      // must answer the same way every time — and the once-per-session warning
      // belongs to the next SEARCH, which would otherwise find it already spent.
      // Drift is a property of the INDEX — a working tree is checked at its base.
      const drift = await app.checkIndexDrift({ path: status.indexPath ?? path, consume: false });
      // A named child's own identity drift, with its scoped remedy (bd tea-rags-mcp-bp46g.2).
      const childDrift =
        typeof collection === "string"
          ? formatCollectionIdentityDriftLines(collection, envDrift, { project, path })
          : [];
      const driftBlock = [...(drift ? [drift] : []), ...childDrift];
      if (driftBlock.length > 0) text += `\n\n## Drift\n${driftBlock.join("\n")}`;

      if (status.rustcDriver) text += `\n\n${formatRustcDriverLine(status.rustcDriver)}`;
      return formatMcpText(text);
    },
  );

  // get_index_metrics
  registerToolSafe(
    server,
    "get_index_metrics",
    {
      title: "Get Index Metrics",
      description:
        "Collection statistics, signal distributions. Returns percentile-based thresholds for git signals " +
        "scoped by source/test: signals[lang][signal][scope].labelMap. " +
        "Discover filter values for codebase. " +
        "Signal label definitions: tea-rags://guide/signal-labels.",
      inputSchema: schemas.GetIndexMetricsSchema,
      annotations: { readOnlyHint: true },
    },
    async ({ path: pathArg, project, collection }) => {
      const path = await resolvePathFromProject({ path: pathArg, project }, app);
      // A sub-collection selector reads that collection's stats (bd tea-rags-mcp-0unfu).
      const metrics = await (collection === undefined
        ? app.getIndexMetrics(path)
        : app.getIndexMetrics(path, { collection }));
      return formatMcpResponse(metrics);
    },
  );
}

/**
 * `## Collections`: one line per child (files, indexedAt, routing flag), one
 * line per orphan, and the reindex line when any routing stamp is stale.
 */
function formatSubCollections(report: ProjectCollectionsStatus): string {
  const lines = ["## Collections"];
  for (const child of report.children) {
    const parts = [child.name];
    if (child.filesCount !== undefined) parts.push(`${child.filesCount} files`);
    parts.push(`indexed ${child.indexedAt}`);
    if (child.disabled) parts.push("disabled (enabled: false) — not indexed, not searched");
    if (child.routingChanged) parts.push("routing changed");
    lines.push(parts.join(" · "));
    lines.push(...formatCollectionIdentityDriftLines(child.name, child.envDrift, { project: report.alias, path: "" }));
    lines.push(...formatRejectedRecipeFileLines(child.name, child.rejectedRecipeFiles));
  }
  for (const orphan of report.orphans) {
    lines.push(formatOrphanCollectionLine(orphan, report.alias));
  }
  if (report.routingChanged) lines.push(formatRoutingChangedLine(report.alias));
  return lines.join("\n");
}

/** `skipped files: 7 (secretsGate 4, runtimeError 3)` — the whole-index skip count (deterministic + runtime), reasons by size. */
export function formatSkippedFilesLine(skippedFiles: NonNullable<IndexStatus["skippedFiles"]>): string {
  const reasons = Object.entries(skippedFiles.byReason)
    .filter(([, n]) => (n ?? 0) > 0)
    .sort(([, a], [, b]) => (b ?? 0) - (a ?? 0))
    .map(([reason, n]) => `${reason} ${n}`);
  return `skipped files: ${skippedFiles.count} (${reasons.join(", ")})`;
}

/**
 * Human-readable Qdrant collection details rendered below the status JSON.
 * Returns an empty string when no detail field is set (caller skips the block).
 */
export function formatCollectionDetails(
  qdrant: Pick<NonNullable<IndexStatus["infraHealth"]>["qdrant"], "indexSizeBytes" | "quantization"> | undefined,
): string {
  const lines: string[] = [];
  if (qdrant?.indexSizeBytes !== undefined) lines.push(`Index size: ${formatBytes(qdrant.indexSizeBytes)}`);
  if (qdrant?.quantization !== undefined) lines.push(`Quantization: ${formatQuantization(qdrant.quantization)}`);
  return lines.join("\n");
}

/** Render a quantization mode for display — turbo carries its 8x compression hint. */
function formatQuantization(
  quantization: NonNullable<NonNullable<IndexStatus["infraHealth"]>["qdrant"]["quantization"]>,
): string {
  return quantization === "turbo" ? "turbo (8x)" : quantization;
}

/** Format a byte count as B/KB/MB/GB — MB under 1 GB, GB at/above, one decimal. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/**
 * `target` addresses the recover command printed for a failed optimizer
 * (bd tea-rags-mcp-ye5o): status only REPORTS it — the recovery is the
 * explicit `tea-rags qdrant recover`, never run from this read path.
 */
export function formatInfraHealth(
  h: NonNullable<IndexStatus["infraHealth"]>,
  target: OptimizerRecoveryTarget = {},
): string {
  const qdrantStatus = h.qdrant.available ? "available" : "unavailable";
  const versionSuffix = h.qdrant.version ? ` · v${h.qdrant.version}` : "";
  // A failed optimizer is shown whatever the collection status reads: it is the
  // one state an operator must act on, and the command below is its remedy.
  const optimizerFailed = isOptimizerFailure(h.qdrant.optimizerStatus);
  const collectionHealth =
    (h.qdrant.status && h.qdrant.status !== "green") || optimizerFailed
      ? ` [collection status: ${h.qdrant.status ?? "unknown"}${
          h.qdrant.optimizerStatus && h.qdrant.optimizerStatus !== "ok"
            ? `, optimizer: ${h.qdrant.optimizerStatus}`
            : ""
        }]`
      : "";
  const remedy = optimizerFailed ? `  ${renderOptimizerRecoveryCommand(target)}\n` : "";
  const pool = h.embedding.llamaServerPool ? `\n  ${formatLlamaServerPoolHealthLine(h.embedding.llamaServerPool)}` : "";
  const stamp = h.embeddingStamp ? `\n  ${formatEmbeddingStampHealthLine(h.embeddingStamp)}` : "";
  return (
    `Infrastructure:\n` +
    `  Qdrant: ${qdrantStatus}${versionSuffix} (${h.qdrant.url})${collectionHealth}\n` +
    `${remedy}  Embedding (${h.embedding.provider}): ${formatEmbeddingEndpoints(h.embedding)}${pool}${stamp}`
  );
}

/**
 * Per-endpoint embedding health for the MCP status tool — symmetric with the
 * prime CLI digest: each ollama endpoint reports its OWN status badge. Falls
 * back to the bare overall availability for providers without a url (onnx).
 */
function formatEmbeddingEndpoints(e: NonNullable<IndexStatus["infraHealth"]>["embedding"]): string {
  const badge = (ok: boolean, reason?: string) =>
    ok ? "available" : reason ? `unavailable: ${reason}` : "unavailable";
  if (!e.url) return badge(e.available);
  const primary = `primary ${e.url} (${badge(e.primaryAvailable ?? e.available, e.primaryUnavailableReason)})`;
  if (!e.fallbackUrl) return primary;
  const fallbackBadge =
    e.fallbackAvailable === undefined ? "unknown" : badge(e.fallbackAvailable, e.fallbackUnavailableReason);
  return `${primary}, fallback ${e.fallbackUrl} (${fallbackBadge})`;
}
